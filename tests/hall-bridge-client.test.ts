import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SystemDb } from "spacepress/server";
import { encryptEnvelope } from "../sp/lib/crypto";
import {
  HALL_BRIDGE_QUERY_CHUNK_SIZE,
  HALL_BRIDGE_WRITE_CHUNK_SIZE,
  applyBridgeBatchToDb,
  buildSignedBridgeHeaders,
  extractBridgePath,
  parseHallRotaLink,
  parsePairingPayload,
  pullChangesFromHost,
  slugifyPeerId,
} from "../sp/lib/hall-bridge-client";
import { BRIDGE_SECRET_PURPOSE, verifyBridgeSignature } from "../sp/lib/hall-bridge";
import { setOutboundDnsResolver } from "../sp/lib/outbound-http";
import { hallBridgeSyncCron } from "../sp/hall-bridge-sync";
import { resolveNodeDnsRecords } from "./setup-outbound-dns";

interface MockTableRow {
  id: number;
  [key: string]: unknown;
}

type BridgeTableName = "hall_bridge_duties" | "hall_bridge_cards" | "hall_bridge_assignments";

interface MockListCall {
  table: BridgeTableName;
  where: Record<string, unknown> | undefined;
  limit: number | undefined;
  inLength: number | null;
}

interface MockWriteEvent {
  table: BridgeTableName;
  op: "create" | "update";
  wave: number;
  key: string;
}

function matchesMockWhere(row: MockTableRow, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  for (const [field, condition] of Object.entries(where)) {
    const val = row[field];
    if (condition !== null && typeof condition === "object" && !Array.isArray(condition)) {
      const ops = condition as Record<string, unknown>;
      if (Array.isArray(ops.in)) {
        if (!ops.in.includes(val)) return false;
      } else if ("eq" in ops) {
        if (val !== ops.eq) return false;
      }
    } else if (val !== condition) {
      return false;
    }
  }
  return true;
}

function createBridgeMockDb(initial?: Partial<Record<BridgeTableName, MockTableRow[]>>) {
  const tables: Record<BridgeTableName, MockTableRow[]> = {
    hall_bridge_duties: (initial?.hall_bridge_duties ?? []).map((r) => ({ ...r })),
    hall_bridge_cards: (initial?.hall_bridge_cards ?? []).map((r) => ({ ...r })),
    hall_bridge_assignments: (initial?.hall_bridge_assignments ?? []).map((r) => ({ ...r })),
  };

  let nextId = 1000;
  let inFlight = 0;
  let inFlightWrites = 0;

  const metrics = {
    totalWaves: 0,
    readWaves: 0,
    writeWaves: 0,
    maxInFlightWrites: 0,
    listCalls: [] as MockListCall[],
    writeEvents: [] as MockWriteEvent[],
  };

  async function runOp<T>(
    kind: "read" | "write",
    table: BridgeTableName,
    op: "list" | "create" | "update",
    key: string,
    fn: () => T,
  ): Promise<T> {
    if (inFlight === 0) {
      metrics.totalWaves += 1;
      if (kind === "read") {
        metrics.readWaves += 1;
      } else {
        metrics.writeWaves += 1;
      }
    }
    const currentWave = metrics.totalWaves;
    inFlight += 1;
    if (kind === "write") {
      inFlightWrites += 1;
      if (inFlightWrites > metrics.maxInFlightWrites) {
        metrics.maxInFlightWrites = inFlightWrites;
      }
      metrics.writeEvents.push({ table, op: op as "create" | "update", wave: currentWave, key });
    }

    await new Promise<void>((resolve) => setImmediate(resolve));

    try {
      return fn();
    } finally {
      if (kind === "write") {
        inFlightWrites -= 1;
      }
      inFlight -= 1;
    }
  }

  function makeTableApi(table: BridgeTableName, uniqueField: string) {
    return {
      list: async (opts?: { where?: Record<string, unknown>; limit?: number }) => {
        let inLength: number | null = null;
        if (opts?.where) {
          for (const cond of Object.values(opts.where)) {
            if (
              cond !== null &&
              typeof cond === "object" &&
              !Array.isArray(cond) &&
              Array.isArray((cond as Record<string, unknown>).in)
            ) {
              inLength = ((cond as Record<string, unknown>).in as unknown[]).length;
            }
          }
        }
        metrics.listCalls.push({
          table,
          where: opts?.where,
          limit: opts?.limit,
          inLength,
        });
        return runOp("read", table, "list", "", () => {
          let rows = tables[table].filter((r) => matchesMockWhere(r, opts?.where));
          if (typeof opts?.limit === "number") {
            rows = rows.slice(0, opts.limit);
          }
          return rows.map((r) => ({ ...r }));
        });
      },
      create: async (data: Record<string, unknown>) =>
        runOp("write", table, "create", String(data[uniqueField] ?? ""), () => {
          const row: MockTableRow = { id: ++nextId, ...data };
          tables[table].push(row);
          return { ...row };
        }),
      update: async (id: number, patch: Record<string, unknown>) =>
        runOp("write", table, "update", `id:${id}`, () => {
          const idx = tables[table].findIndex((r) => r.id === id);
          if (idx === -1) throw new Error(`Row ${id} not found in ${table}`);
          const updated: MockTableRow = { ...tables[table][idx], ...patch, id };
          tables[table][idx] = updated;
          return { ...updated };
        }),
    };
  }

  const db = {
    hall_bridge_duties: makeTableApi("hall_bridge_duties", "dutyKey"),
    hall_bridge_cards: makeTableApi("hall_bridge_cards", "bridgeCardId"),
    hall_bridge_assignments: makeTableApi("hall_bridge_assignments", "bridgeAssignmentId"),
  } as unknown as SystemDb;

  return {
    db,
    tables,
    metrics,
    resetMetrics() {
      metrics.totalWaves = 0;
      metrics.readWaves = 0;
      metrics.writeWaves = 0;
      metrics.maxInFlightWrites = 0;
      metrics.listCalls = [];
      metrics.writeEvents = [];
    },
  };
}

function buildSnapshotPayload(counts: { duties: number; cards: number; assignments: number }) {
  const hallDuties: Record<string, unknown>[] = [];
  const startDate = new Date("2025-01-06T00:00:00.000Z");
  for (let i = 0; i < counts.duties; i += 1) {
    const dayOffset = Math.floor(i / 2) * 7;
    const d = new Date(startDate.getTime() + dayOffset * 86_400_000);
    const weekStart = d.toISOString().slice(0, 10);
    hallDuties.push({
      weekStart,
      duty: i % 2 === 0 ? "cleaning" : "gardening",
      holderPeerId: i % 2 === 0 ? "peer-north" : "peer-south",
      rowVersion: 1,
      updatedAt: "2026-12-28T10:00:00.000Z",
    });
  }

  const maintenanceCards: Record<string, unknown>[] = [];
  for (let i = 0; i < counts.cards; i += 1) {
    const id = `card_${String(i).padStart(4, "0")}`;
    maintenanceCards.push({
      bridgeCardId: id,
      code: `C-${String(i).padStart(3, "0")}`,
      title: `Maintenance Card ${i}`,
      category: "hvac",
      frequencyMonths: 6,
      scheduledMonths: [1, 7],
      isHighRisk: i % 10 === 0,
      defaultHolderPeerId: "peer-north",
      reminders: ["Bring ladder"],
      checklist: [{ id: "step1", label: "Inspect" }],
      active: true,
      sortOrder: i,
      rowVersion: 1,
      updatedAt: "2026-12-28T10:00:00.000Z",
    });
  }

  const maintenanceAssignments: Record<string, unknown>[] = [];
  for (let i = 0; i < counts.assignments; i += 1) {
    const id = `asgn_${String(i).padStart(4, "0")}`;
    const cardIdx = i % Math.max(1, counts.cards);
    const month = String((i % 12) + 1).padStart(2, "0");
    maintenanceAssignments.push({
      bridgeAssignmentId: id,
      bridgeCardId: `card_${String(cardIdx).padStart(4, "0")}`,
      code: `C-${String(cardIdx).padStart(3, "0")}`,
      scheduledMonth: `2026-${month}`,
      dueDate: `2026-${month}-15`,
      holderPeerId: "peer-south",
      previousHolderPeerId: null,
      status: "assigned",
      checklistState: {
        step1: { status: "done", updatedAt: "2026-12-28T10:00:00.000Z" },
      },
      completedDate: null,
      durationMinutes: null,
      volunteerCount: null,
      repairNotes: "",
      completedAt: null,
      recordedAt: null,
      rowVersion: 1,
      updatedAt: "2026-12-28T10:00:00.000Z",
    });
  }

  return { hallDuties, maintenanceCards, maintenanceAssignments };
}

describe("sp/lib/hall-bridge-client", () => {
  const originalDataKey = process.env.CLM_DATA_KEY;
  const originalTokenKey = process.env.CLM_TOKEN_KEY;

  afterEach(() => {
    vi.unstubAllGlobals();
    setOutboundDnsResolver(resolveNodeDnsRecords);
    if (originalDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = originalDataKey;
    if (originalTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = originalTokenKey;
  });

  it("slugifies congregation display names safely", () => {
    expect(slugifyPeerId("Lakeside South")).toBe("lakeside-south");
    expect(slugifyPeerId("  Riverside (Main Hall)! ")).toBe("riverside-main-hall");
    expect(slugifyPeerId("A")).toBe("congregation");
  });

  it("validates pairing JSON strictly and requires https://", () => {
    const valid = parsePairingPayload(
      JSON.stringify({
        hostBaseUrl: "https://riverside.example.org/wp-json/clm-hall-bridge/v1/",
        hostPeerId: "Riverside",
        hallUid: "hall_riverside_001",
        hallName: "Riverside Kingdom Hall",
        token: "abcdefghijklmnopqrstuvwxyz012345",
      }),
    );
    expect(valid).toEqual({
      hostBaseUrl: "https://riverside.example.org/wp-json/clm-hall-bridge/v1",
      hostPeerId: "riverside",
      hallUid: "hall_riverside_001",
      hallName: "Riverside Kingdom Hall",
      token: "abcdefghijklmnopqrstuvwxyz012345",
    });

    expect(
      parsePairingPayload(
        JSON.stringify({
          hostBaseUrl: "http://insecure.example.org/clm-hall-bridge/v1",
          hostPeerId: "riverside",
          hallUid: "hall_riverside_001",
          token: "abcdefghijklmnopqrstuvwxyz012345",
        }),
      ),
    ).toBeNull();
    expect(parsePairingPayload("not-json")).toBeNull();
  });

  it("parses legacy WordPress Hall_Rota_Link URLs with #k= fragment", () => {
    const key = "A".repeat(43);
    const parsed = parseHallRotaLink(`https://riverside.example.org/clm/hall-rota/#k=${key}`);
    expect(parsed).toEqual({
      origin: "https://riverside.example.org",
      endpointUrl: "https://riverside.example.org/wp-json/clm-mobile/v1/hall-rota",
      key,
    });

    expect(parseHallRotaLink(`http://riverside.example.org/clm/hall-rota/#k=${key}`)).toBeNull();
    expect(
      parseHallRotaLink("https://riverside.example.org/clm/hall-rota/#k=too-short"),
    ).toBeNull();
  });

  it("extracts bridge paths and builds verifiable CLM-HALL-BRIDGE-V1 headers", () => {
    const path = extractBridgePath(
      "https://riverside.example.org/wp-json/clm-hall-bridge/v1/",
      "/changes",
    );
    expect(path).toBe("/wp-json/clm-hall-bridge/v1/changes");

    const headers = buildSignedBridgeHeaders({
      secret: "shared-secret-value",
      peerId: "lakeside-south",
      method: "GET",
      pathAndQuery: `${path}?since=2026-12-28T00%3A00%3A00Z`,
      rawBody: "",
      timestampSec: 1766935800,
      nonce: "nonce-1234567890abcdef",
    });

    expect(headers["x-clm-bridge-version"]).toBe("1");
    expect(headers["x-clm-bridge-peer"]).toBe("lakeside-south");
    expect(
      verifyBridgeSignature(
        "shared-secret-value",
        "GET",
        `${path}?since=2026-12-28T00%3A00%3A00Z`,
        headers["x-clm-bridge-timestamp"] ?? "",
        headers["x-clm-bridge-nonce"] ?? "",
        "",
        headers["x-clm-bridge-signature"] ?? "",
      ),
    ).toBe(true);
  });

  it("passes AbortSignal to pullChangesFromHost fetch and propagates timeout errors", async () => {
    setOutboundDnsResolver(async () => ["93.184.216.34"]);
    const updatedPeers: { id: number; patch: Record<string, unknown> }[] = [];
    const mockDb = {
      hall_bridge_duties: {
        list: async () => [],
        create: async () => ({ id: 1 }),
        update: async () => ({ id: 1 }),
      },
      hall_bridge_cards: {
        list: async () => [],
        create: async () => ({ id: 1 }),
        update: async () => ({ id: 1 }),
      },
      hall_bridge_assignments: {
        list: async () => [],
        create: async () => ({ id: 1 }),
        update: async () => ({ id: 1 }),
      },
      hall_bridge_peers: {
        update: async (id: number, patch: Record<string, unknown>) => {
          updatedPeers.push({ id, patch });
          return { id, ...patch };
        },
      },
    } as unknown as SystemDb;

    const hostPeer = {
      id: 7,
      peerId: "riverside",
      hallUid: "hall_riverside_001",
      baseUrl: "https://riverside.example.org/wp-json/clm-hall-bridge/v1",
      secretEncrypted: "enc",
      lastWatermark: null,
    };

    let receivedSignal: unknown;
    vi.stubGlobal("fetch", async (_url: string, init?: { signal?: AbortSignal }) => {
      receivedSignal = init?.signal;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          hallDuties: [],
          maintenanceCards: [],
          maintenanceAssignments: [],
          watermark: "2026-12-30T12:00:00.000Z",
        }),
      };
    });

    const result = await pullChangesFromHost(
      mockDb,
      hostPeer,
      randomBytes(32),
      "lakeside-south",
      () => "shared-secret",
    );
    expect(receivedSignal).toBeInstanceOf(AbortSignal);
    expect(result).toEqual({
      applied: 0,
      skipped: 0,
      watermark: "2026-12-30T12:00:00.000Z",
    });
    expect(updatedPeers).toHaveLength(1);
    expect(updatedPeers[0]?.patch.lastWatermark).toBe("2026-12-30T12:00:00.000Z");

    // Timeout / abort error propagates
    vi.stubGlobal("fetch", async (_url: string, init?: { signal?: AbortSignal }) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });

    await expect(
      pullChangesFromHost(
        mockDb,
        hostPeer,
        randomBytes(32),
        "lakeside-south",
        () => "shared-secret",
      ),
    ).rejects.toThrow(/timed out/);
  });

  it("batches hallBridgeSyncCron host pulls concurrently (max 5) and isolates failed hosts", async () => {
    setOutboundDnsResolver(async () => ["93.184.216.34"]);
    const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const dataKeyHex = randomBytes(32).toString("hex");
    const tokenKeyHex = randomBytes(32).toString("hex");
    const dataKeyBuf = Buffer.from(dataKeyHex, "hex");
    process.env.CLM_DATA_KEY = dataKeyHex;
    process.env.CLM_TOKEN_KEY = tokenKeyHex;

    const hostPeers = Array.from({ length: 10 }, (_, idx) => ({
      id: idx + 1,
      peerId: `host-${idx + 1}`,
      hallUid: `hall_${idx + 1}`,
      role: "host",
      baseUrl: `https://host-${idx + 1}.example.org/wp-json/clm-hall-bridge/v1`,
      secretEncrypted: encryptEnvelope(
        `secret-${idx + 1}`,
        { purpose: BRIDGE_SECRET_PURPOSE, recordId: `host-${idx + 1}` },
        dataKeyBuf,
      ),
      lastWatermark: null as string | null,
      revokedAt: null as string | null,
    }));

    const allPeers = [
      ...hostPeers,
      {
        id: 101,
        peerId: "host-revoked",
        hallUid: "hall_revoked",
        role: "host",
        baseUrl: "https://revoked.example.org/wp-json/clm-hall-bridge/v1",
        secretEncrypted: "unused",
        lastWatermark: null,
        revokedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: 102,
        peerId: "partner-1",
        hallUid: "hall_partner",
        role: "partner",
        baseUrl: "https://partner.example.org/wp-json/clm-hall-bridge/v1",
        secretEncrypted: "unused",
        lastWatermark: null,
        revokedAt: null,
      },
      {
        id: 103,
        peerId: "host-http",
        hallUid: "hall_http",
        role: "host",
        baseUrl: "http://insecure.example.org/wp-json/clm-hall-bridge/v1",
        secretEncrypted: "unused",
        lastWatermark: null,
        revokedAt: null,
      },
    ];

    const updatedPeerIds: number[] = [];
    const mockDb = {
      hall_bridge_peers: {
        list: async () => allPeers,
        update: async (id: number, patch: Record<string, unknown>) => {
          updatedPeerIds.push(id);
          return { id, ...patch };
        },
      },
      workspace_settings: {
        list: async () => [{ id: 1, singletonKey: "default", congregationName: "Lakeside South" }],
      },
      hall_bridge_duties: {
        list: async () => [],
        create: async () => ({ id: 1 }),
        update: async () => ({ id: 1 }),
      },
      hall_bridge_cards: {
        list: async () => [],
        create: async () => ({ id: 1 }),
        update: async () => ({ id: 1 }),
      },
      hall_bridge_assignments: {
        list: async () => [],
        create: async () => ({ id: 1 }),
        update: async () => ({ id: 1 }),
      },
    };

    let inFlight = 0;
    let maxInFlight = 0;
    const requestedUrls: string[] = [];

    vi.stubGlobal("fetch", async (url: string, init?: { signal?: AbortSignal }) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      requestedUrls.push(url);
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await delay(40);
      inFlight -= 1;

      if (url.includes("host-2.example.org")) {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }
      if (url.includes("host-7.example.org")) {
        return { ok: false, status: 500 };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          hallDuties: [],
          maintenanceCards: [],
          maintenanceAssignments: [],
          watermark: "2026-12-30T12:30:00.000Z",
        }),
      };
    });

    const runCron = (
      hallBridgeSyncCron as unknown as {
        handler: (ctx: { db: unknown }) => Promise<void>;
      }
    ).handler;

    const startedAt = Date.now();
    await runCron({ db: mockDb });
    const elapsedMs = Date.now() - startedAt;

    expect(requestedUrls).toHaveLength(10);
    expect(
      requestedUrls.some(
        (u) =>
          u.includes("revoked.example.org") ||
          u.includes("partner.example.org") ||
          u.includes("insecure.example.org"),
      ),
    ).toBe(false);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(5);
    // 10 hosts x 40ms in 2 batches of 5 should finish well under sequential 400ms
    expect(elapsedMs).toBeLessThan(280);
    // All 8 healthy hosts updated despite host-2 timeout and host-7 HTTP 500
    expect(updatedPeerIds.sort((a, b) => a - b)).toEqual([1, 3, 4, 5, 6, 8, 9, 10]);
  });

  it("validates invalid items before querying DB and issues 0 queries when no valid rows exist", async () => {
    const mock = createBridgeMockDb();
    const res = await applyBridgeBatchToDb(mock.db, "hall_main_001", {
      hallDuties: [
        null,
        "bad",
        { weekStart: "not-a-date", duty: "cleaning", holderPeerId: "peer-a" },
      ],
      maintenanceCards: [
        123,
        { bridgeCardId: "x", code: "", title: "", defaultHolderPeerId: "peer-a" },
      ],
      maintenanceAssignments: [
        [],
        { bridgeAssignmentId: "bad", bridgeCardId: "card_1", code: "A1" },
      ],
    });

    expect(res).toEqual({ applied: 0, skipped: 7, conflicts: [] });
    expect(mock.metrics.readWaves).toBe(0);
    expect(mock.metrics.writeWaves).toBe(0);
    expect(mock.metrics.listCalls).toHaveLength(0);
    expect(mock.metrics.writeEvents).toHaveLength(0);
  });

  it("preserves exact applied, skipped, and conflicts parity for trackConflicts: true and false", async () => {
    const mock = createBridgeMockDb({
      hall_bridge_duties: [
        {
          id: 1,
          dutyKey: "2026-01-05:cleaning",
          hallUid: "hall_001",
          weekStart: "2026-01-05",
          duty: "cleaning",
          holderPeerId: "peer-north",
          rowVersion: 3,
          updatedAtIso: "2026-01-05T10:00:00.000Z",
        },
        {
          id: 2,
          dutyKey: "2026-01-05:gardening",
          hallUid: "hall_001",
          weekStart: "2026-01-05",
          duty: "gardening",
          holderPeerId: "peer-north",
          rowVersion: 2,
          updatedAtIso: "2026-01-05T10:00:00.000Z",
        },
      ],
      hall_bridge_cards: [
        {
          id: 10,
          bridgeCardId: "card_001",
          hallUid: "hall_001",
          code: "M-01",
          title: "Boiler",
          category: "hvac",
          frequencyMonths: 12,
          scheduledMonthsJson: "[1]",
          isHighRisk: true,
          defaultHolderPeerId: "peer-north",
          remindersJson: "[]",
          checklistJson: "[]",
          active: true,
          sortOrder: 1,
          rowVersion: 4,
          updatedAtIso: "2026-01-05T10:00:00.000Z",
        },
      ],
      hall_bridge_assignments: [
        {
          id: 20,
          bridgeAssignmentId: "asgn_001",
          hallUid: "hall_001",
          bridgeCardId: "card_001",
          code: "M-01",
          scheduledMonth: "2026-01",
          dueDate: "2026-01-15",
          holderPeerId: "peer-north",
          previousHolderPeerId: null,
          status: "assigned",
          checklistStateJson: JSON.stringify({
            itemA: { status: "done", updatedAt: "2026-01-04T00:00:00.000Z" },
          }),
          completedDate: null,
          durationMinutes: null,
          volunteerCount: null,
          repairNotes: "",
          completedAtIso: null,
          recordedAtIso: null,
          rowVersion: 5,
          updatedAtIso: "2026-01-05T10:00:00.000Z",
        },
      ],
    });

    // trackConflicts: true
    const conflictRun = await applyBridgeBatchToDb(
      mock.db,
      "hall_001",
      {
        hallDuties: [
          // stale -> conflict
          {
            weekStart: "2026-01-05",
            duty: "cleaning",
            holderPeerId: "peer-south",
            rowVersion: 2,
            updatedAt: "2026-01-05T11:00:00.000Z",
          },
          // equal version -> skipped
          {
            weekStart: "2026-01-05",
            duty: "gardening",
            holderPeerId: "peer-south",
            rowVersion: 2,
            updatedAt: "2026-01-05T11:00:00.000Z",
          },
          // new -> applied
          {
            weekStart: "2026-01-12",
            duty: "cleaning",
            holderPeerId: "peer-south",
            rowVersion: 1,
            updatedAt: "2026-01-05T11:00:00.000Z",
          },
        ],
        maintenanceCards: [
          // stale -> conflict
          {
            bridgeCardId: "card_001",
            code: "M-01",
            title: "Old Boiler",
            defaultHolderPeerId: "peer-north",
            rowVersion: 3,
            updatedAt: "2026-01-05T11:00:00.000Z",
          },
        ],
        maintenanceAssignments: [
          // stale -> conflict
          {
            bridgeAssignmentId: "asgn_001",
            bridgeCardId: "card_001",
            code: "M-01",
            scheduledMonth: "2026-01",
            holderPeerId: "peer-south",
            status: "in_progress",
            rowVersion: 4,
            updatedAt: "2026-01-05T11:00:00.000Z",
          },
        ],
      },
      { trackConflicts: true },
    );

    expect(conflictRun.applied).toBe(1);
    expect(conflictRun.skipped).toBe(1);
    expect(conflictRun.conflicts).toHaveLength(3);
    expect(conflictRun.conflicts[0]).toEqual({
      resource: "hallDuties",
      key: "2026-01-05:cleaning",
      current: {
        weekStart: "2026-01-05",
        duty: "cleaning",
        holderPeerId: "peer-north",
        rowVersion: 3,
        updatedAt: "2026-01-05T10:00:00.000Z",
      },
    });
    expect(conflictRun.conflicts[1]?.resource).toBe("maintenanceCards");
    expect(conflictRun.conflicts[1]?.key).toBe("card_001");
    expect(conflictRun.conflicts[2]?.resource).toBe("maintenanceAssignments");
    expect(conflictRun.conflicts[2]?.key).toBe("asgn_001");

    // trackConflicts: false
    const pullRun = await applyBridgeBatchToDb(mock.db, "hall_001", {
      hallDuties: [
        // lower version -> skipped (no conflict)
        {
          weekStart: "2026-01-05",
          duty: "cleaning",
          holderPeerId: "peer-south",
          rowVersion: 2,
          updatedAt: "2026-01-05T12:00:00.000Z",
        },
        // equal version, same holder, older/equal updatedAt -> skipped
        {
          weekStart: "2026-01-05",
          duty: "gardening",
          holderPeerId: "peer-north",
          rowVersion: 2,
          updatedAt: "2026-01-05T09:00:00.000Z",
        },
        // equal version, different holder -> applied
        {
          weekStart: "2026-01-05",
          duty: "gardening",
          holderPeerId: "peer-south",
          rowVersion: 2,
          updatedAt: "2026-01-05T10:00:00.000Z",
        },
      ],
      maintenanceCards: [
        // equal version -> skipped
        {
          bridgeCardId: "card_001",
          code: "M-01",
          title: "Same Version",
          defaultHolderPeerId: "peer-north",
          rowVersion: 4,
          updatedAt: "2026-01-05T12:00:00.000Z",
        },
      ],
      maintenanceAssignments: [
        // higher version -> applied with merged checklistState & previousHolderPeerId transition
        {
          bridgeAssignmentId: "asgn_001",
          bridgeCardId: "card_001",
          code: "M-01",
          scheduledMonth: "2026-01",
          holderPeerId: "peer-south",
          previousHolderPeerId: null,
          status: "in_progress",
          checklistState: {
            itemA: { status: "na", updatedAt: "2026-01-03T00:00:00.000Z" },
            itemB: { status: "done", updatedAt: "2026-01-06T00:00:00.000Z" },
          },
          rowVersion: 6,
          updatedAt: "2026-01-06T00:00:00.000Z",
        },
      ],
    });

    expect(pullRun).toEqual({ applied: 2, skipped: 3, conflicts: [] });

    const updatedDuty = mock.tables.hall_bridge_duties.find(
      (r) => r.dutyKey === "2026-01-05:gardening",
    );
    expect(updatedDuty?.holderPeerId).toBe("peer-south");

    const updatedAsgn = mock.tables.hall_bridge_assignments.find(
      (r) => r.bridgeAssignmentId === "asgn_001",
    );
    expect(updatedAsgn?.holderPeerId).toBe("peer-south");
    expect(updatedAsgn?.previousHolderPeerId).toBe("peer-north");
    expect(JSON.parse(String(updatedAsgn?.checklistStateJson))).toEqual({
      itemA: { status: "done", updatedAt: "2026-01-04T00:00:00.000Z" },
      itemB: { status: "done", updatedAt: "2026-01-06T00:00:00.000Z" },
    });
  });

  it("coalesces duplicate keys in a single batch into at most one write while preserving mergeChecklistStates, previousHolderPeerId, and conflicts", async () => {
    const mock = createBridgeMockDb({
      hall_bridge_assignments: [
        {
          id: 50,
          bridgeAssignmentId: "asgn_existing",
          hallUid: "hall_001",
          bridgeCardId: "card_001",
          code: "M-01",
          scheduledMonth: "2026-02",
          dueDate: null,
          holderPeerId: "peer-alpha",
          previousHolderPeerId: null,
          status: "assigned",
          checklistStateJson: JSON.stringify({
            c1: { status: "done", updatedAt: "2026-02-01T00:00:00.000Z" },
          }),
          completedDate: null,
          durationMinutes: null,
          volunteerCount: null,
          repairNotes: "",
          completedAtIso: null,
          recordedAtIso: null,
          rowVersion: 1,
          updatedAtIso: "2026-02-01T00:00:00.000Z",
        },
      ],
    });

    const result = await applyBridgeBatchToDb(
      mock.db,
      "hall_001",
      {
        hallDuties: [
          // New key appearing twice (v1 then v2) + stale v1 -> 1 create write, applied=2, conflicts=1
          {
            weekStart: "2026-02-02",
            duty: "cleaning",
            holderPeerId: "peer-alpha",
            rowVersion: 1,
            updatedAt: "2026-02-02T08:00:00.000Z",
          },
          {
            weekStart: "2026-02-02",
            duty: "cleaning",
            holderPeerId: "peer-beta",
            rowVersion: 2,
            updatedAt: "2026-02-02T09:00:00.000Z",
          },
          {
            weekStart: "2026-02-02",
            duty: "cleaning",
            holderPeerId: "peer-gamma",
            rowVersion: 1,
            updatedAt: "2026-02-02T10:00:00.000Z",
          },
        ],
        maintenanceAssignments: [
          // Existing assignment updated twice in one batch:
          // v2 transitions holder peer-alpha -> peer-beta (previousHolderPeerId becomes peer-alpha) and adds c2
          {
            bridgeAssignmentId: "asgn_existing",
            bridgeCardId: "card_001",
            code: "M-01",
            scheduledMonth: "2026-02",
            holderPeerId: "peer-beta",
            previousHolderPeerId: null,
            status: "in_progress",
            checklistState: {
              c2: { status: "done", updatedAt: "2026-02-02T00:00:00.000Z" },
            },
            rowVersion: 2,
            updatedAt: "2026-02-02T00:00:00.000Z",
          },
          // v3 keeps holder peer-beta (must preserve previousHolderPeerId = peer-alpha) and adds c3
          {
            bridgeAssignmentId: "asgn_existing",
            bridgeCardId: "card_001",
            code: "M-01",
            scheduledMonth: "2026-02",
            holderPeerId: "peer-beta",
            previousHolderPeerId: null,
            status: "completed",
            checklistState: {
              c3: { status: "na", updatedAt: "2026-02-03T00:00:00.000Z" },
            },
            rowVersion: 3,
            updatedAt: "2026-02-03T00:00:00.000Z",
          },
        ],
      },
      { trackConflicts: true },
    );

    expect(result.applied).toBe(4);
    expect(result.skipped).toBe(0);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]).toEqual({
      resource: "hallDuties",
      key: "2026-02-02:cleaning",
      current: {
        weekStart: "2026-02-02",
        duty: "cleaning",
        holderPeerId: "peer-beta",
        rowVersion: 2,
        updatedAt: "2026-02-02T09:00:00.000Z",
      },
    });

    // Exactly 1 create for the duty and 1 update for the assignment (never duplicate concurrent writes)
    expect(mock.metrics.writeEvents).toHaveLength(2);
    expect(mock.tables.hall_bridge_duties).toHaveLength(1);
    expect(mock.tables.hall_bridge_duties[0]?.holderPeerId).toBe("peer-beta");
    expect(mock.tables.hall_bridge_duties[0]?.rowVersion).toBe(2);

    const asgn = mock.tables.hall_bridge_assignments[0];
    expect(asgn?.holderPeerId).toBe("peer-beta");
    expect(asgn?.previousHolderPeerId).toBe("peer-alpha");
    expect(asgn?.status).toBe("completed");
    expect(asgn?.rowVersion).toBe(3);
    expect(JSON.parse(String(asgn?.checklistStateJson))).toEqual({
      c1: { status: "done", updatedAt: "2026-02-01T00:00:00.000Z" },
      c2: { status: "done", updatedAt: "2026-02-02T00:00:00.000Z" },
      c3: { status: "na", updatedAt: "2026-02-03T00:00:00.000Z" },
    });
  });

  it("processes a full 1,200-row snapshot in 1 read wave (5 in-chunk queries) and 48 bounded write waves", async () => {
    const payload = buildSnapshotPayload({ duties: 500, cards: 200, assignments: 500 });
    const mock = createBridgeMockDb();

    const result = await applyBridgeBatchToDb(mock.db, "hall_snapshot_001", payload);

    expect(result).toEqual({ applied: 1200, skipped: 0, conflicts: [] });
    expect(mock.tables.hall_bridge_duties).toHaveLength(500);
    expect(mock.tables.hall_bridge_cards).toHaveLength(200);
    expect(mock.tables.hall_bridge_assignments).toHaveLength(500);

    // 1 parallel read wave with 5 chunked `in` queries (250+250 duties, 200 cards, 250+250 assignments)
    expect(mock.metrics.readWaves).toBe(1);
    expect(mock.metrics.listCalls).toHaveLength(5);
    for (const call of mock.metrics.listCalls) {
      expect(call.inLength).not.toBeNull();
      expect(call.inLength!).toBeLessThanOrEqual(HALL_BRIDGE_QUERY_CHUNK_SIZE);
    }

    // 1,200 / 25 = 48 bounded write waves, maxInFlightWrites <= 25
    expect(mock.metrics.writeWaves).toBe(48);
    expect(mock.metrics.maxInFlightWrites).toBeLessThanOrEqual(HALL_BRIDGE_WRITE_CHUNK_SIZE);
    expect(mock.metrics.maxInFlightWrites).toBe(HALL_BRIDGE_WRITE_CHUNK_SIZE);

    // Regression check: re-applying the exact same 1,200 unchanged rows runs in 1 read wave and 0 write waves
    mock.resetMetrics();
    const unchangedResult = await applyBridgeBatchToDb(mock.db, "hall_snapshot_001", payload);

    expect(unchangedResult).toEqual({ applied: 0, skipped: 1200, conflicts: [] });
    expect(mock.metrics.readWaves).toBe(1);
    expect(mock.metrics.listCalls).toHaveLength(5);
    expect(mock.metrics.writeWaves).toBe(0);
    expect(mock.metrics.maxInFlightWrites).toBe(0);
    expect(mock.metrics.writeEvents).toHaveLength(0);
  });
});

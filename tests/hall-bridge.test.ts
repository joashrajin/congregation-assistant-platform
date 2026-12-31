import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { POST as syncPushPost } from "../sp/app/clm-hall-bridge/v1/sync/push/route";
import { encryptEnvelope } from "../sp/lib/crypto";
import {
  BRIDGE_SECRET_PURPOSE,
  BRIDGE_VERSION,
  buildBridgePathAndQuery,
  buildDutyKey,
  hashBridgeNonce,
  hashBridgePairingToken,
  isBridgeTimestampFresh,
  isValidPeerId,
  mergeChecklistItem,
  mergeChecklistStates,
  sanitizeChecklistState,
  signBridgeRequest,
  verifyBridgeSignature,
} from "../sp/lib/hall-bridge";
import { applyBridgeBatchToDb } from "../sp/lib/hall-bridge-client";

describe("sp/lib/hall-bridge", () => {
  it("validates peer IDs strictly", () => {
    expect(isValidPeerId("mhill")).toBe(true);
    expect(isValidPeerId("ptn-south")).toBe(true);
    expect(isValidPeerId("hall_01")).toBe(true);
    expect(isValidPeerId("A")).toBe(false);
    expect(isValidPeerId("UpperCase")).toBe(false);
    expect(isValidPeerId("../escape")).toBe(false);
  });

  it("sorts query entries deterministically when building signed paths", () => {
    expect(
      buildBridgePathAndQuery("/clm-hall-bridge/v1/changes", [
        ["since", "2026-12-28T00:00:00Z"],
        ["limit", "50"],
      ]),
    ).toBe("/clm-hall-bridge/v1/changes?limit=50&since=2026-12-28T00%3A00%3A00Z");

    expect(buildBridgePathAndQuery("/clm-hall-bridge/v1/snapshot", [])).toBe(
      "/clm-hall-bridge/v1/snapshot",
    );
  });

  it("signs and verifies canonical HMAC-SHA256 requests and rejects tampering", () => {
    const secret = "bridge-secret-value-for-test";
    const path = "/clm-hall-bridge/v1/sync/push";
    const ts = "1766935800";
    const nonce = "nonce-1234567890abcdef";
    const body = JSON.stringify({ hallUid: "hall_mhill_001", hallDuties: [] });

    const sig = signBridgeRequest(secret, "POST", path, ts, nonce, body);
    expect(verifyBridgeSignature(secret, "post", path, ts, nonce, body, sig)).toBe(true);
    expect(verifyBridgeSignature(secret, "POST", path, ts, nonce, body + " ", sig)).toBe(false);
    expect(verifyBridgeSignature("wrong-secret", "POST", path, ts, nonce, body, sig)).toBe(false);
    expect(verifyBridgeSignature(secret, "GET", path, ts, nonce, body, sig)).toBe(false);
    expect(verifyBridgeSignature(secret, "POST", path, ts, nonce, body, "not-hex")).toBe(false);
  });

  it("enforces ±300s timestamp freshness window", () => {
    const nowMs = 1_766_935_800_000;
    expect(isBridgeTimestampFresh("1766935800", nowMs)).toBe(true);
    expect(isBridgeTimestampFresh("1766936100", nowMs)).toBe(true);
    expect(isBridgeTimestampFresh("1766935500", nowMs)).toBe(true);
    expect(isBridgeTimestampFresh("1766936101", nowMs)).toBe(false);
    expect(isBridgeTimestampFresh("1766935499", nowMs)).toBe(false);
    expect(isBridgeTimestampFresh("abc", nowMs)).toBe(false);
  });

  it("hashes nonces and pairing tokens deterministically with purpose separation", () => {
    const tokenKey = randomBytes(32);
    const n1 = hashBridgeNonce("mhill", "nonce-abc", tokenKey);
    const n2 = hashBridgeNonce("mhill", "nonce-abc", tokenKey);
    const n3 = hashBridgeNonce("ptn-south", "nonce-abc", tokenKey);
    expect(n1).toBe(n2);
    expect(n1).not.toBe(n3);

    const p1 = hashBridgePairingToken("pair-token-xyz", tokenKey);
    const p2 = hashBridgePairingToken("pair-token-xyz", tokenKey);
    expect(p1).toBe(p2);
    expect(p1).not.toBe(n1);
  });

  it("strips participantId and any extra fields when sanitizing checklistState", () => {
    const sanitized = sanitizeChecklistState({
      "s1-i1": {
        status: "done",
        updatedAt: "2026-12-28T11:20:00Z",
        participantId: "p-secret-123",
        displayName: "Should Be Dropped",
      },
      "s1-i2": {
        status: "invalid",
        updatedAt: "2026-12-28T11:20:00Z",
      },
    });
    expect(sanitized).toEqual({
      "s1-i1": {
        status: "done",
        updatedAt: "2026-12-28T11:20:00Z",
      },
    });
  });

  it("merges checklist items deterministically by updatedAt and status rank", () => {
    const base = {
      "s1-i1": { status: "na" as const, updatedAt: "2026-12-28T10:00:00Z" },
    };

    // Older update is ignored
    const older = mergeChecklistItem(base, "s1-i1", "done", "2026-12-28T09:59:59Z");
    expect(older.changed).toBe(false);
    expect(older.state["s1-i1"]?.status).toBe("na");

    // Same timestamp tie breaks done > na > ""
    const tie = mergeChecklistItem(base, "s1-i1", "done", "2026-12-28T10:00:00Z");
    expect(tie.changed).toBe(true);
    expect(tie.state["s1-i1"]?.status).toBe("done");

    // Newer update wins even if clearing
    const newer = mergeChecklistItem(tie.state, "s1-i1", "", "2026-12-28T12:00:00Z");
    expect(newer.changed).toBe(true);
    expect(newer.state["s1-i1"]?.status).toBe("");

    // Batch merge preserves untouched items
    const batch = mergeChecklistStates(base, {
      "s1-i2": { status: "done", updatedAt: "2026-12-28T11:00:00Z" },
    });
    expect(batch["s1-i1"]?.status).toBe("na");
    expect(batch["s1-i2"]?.status).toBe("done");
    expect(buildDutyKey("2026-12-28", "cleaning")).toBe("2026-12-28:cleaning");
  });
});

type MockRow = Record<string, unknown> & { id: number };

function createBridgeMockDb(seed: {
  hall_bridge_peers?: MockRow[];
  hall_bridge_nonces?: MockRow[];
  hall_bridge_duties?: MockRow[];
  hall_bridge_cards?: MockRow[];
  hall_bridge_assignments?: MockRow[];
}) {
  const tables: Record<string, MockRow[]> = {
    hall_bridge_peers: [...(seed.hall_bridge_peers ?? [])],
    hall_bridge_nonces: [...(seed.hall_bridge_nonces ?? [])],
    hall_bridge_duties: [...(seed.hall_bridge_duties ?? [])],
    hall_bridge_cards: [...(seed.hall_bridge_cards ?? [])],
    hall_bridge_assignments: [...(seed.hall_bridge_assignments ?? [])],
  };
  let nextId = 1000;

  const makeTable = (name: string) => ({
    list: async (opts?: { where?: Record<string, unknown>; limit?: number }) => {
      const rows = tables[name] ?? [];
      const where = opts?.where;
      const filtered = where
        ? rows.filter((row) =>
            Object.entries(where).every(([key, val]) => row[key] === val),
          )
        : [...rows];
      return typeof opts?.limit === "number" ? filtered.slice(0, opts.limit) : filtered;
    },
    create: async (data: Record<string, unknown>) => {
      const row: MockRow = { id: nextId++, ...data };
      tables[name]?.push(row);
      return row;
    },
    update: async (id: number, patch: Record<string, unknown>) => {
      const rows = tables[name] ?? [];
      const idx = rows.findIndex((r) => r.id === id);
      if (idx < 0) throw new Error(`Row ${id} not found in ${name}`);
      rows[idx] = { ...rows[idx]!, ...patch };
      return rows[idx]!;
    },
  });

  const system = {
    hall_bridge_peers: makeTable("hall_bridge_peers"),
    hall_bridge_nonces: makeTable("hall_bridge_nonces"),
    hall_bridge_duties: makeTable("hall_bridge_duties"),
    hall_bridge_cards: makeTable("hall_bridge_cards"),
    hall_bridge_assignments: makeTable("hall_bridge_assignments"),
  };

  return { tables, system, db: { system } };
}

describe("POST /clm-hall-bridge/v1/sync/push cross-hall isolation", () => {
  const prevDataKey = process.env.CLM_DATA_KEY;
  const prevTokenKey = process.env.CLM_TOKEN_KEY;

  afterEach(() => {
    if (prevDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = prevDataKey;
    if (prevTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = prevTokenKey;
  });

  function responseBody(res: unknown): string {
    return String((res as { body?: string }).body ?? "");
  }

  function setupKeysAndSignedPush(peerId: string, secret: string, bodyObj: unknown) {
    const body = JSON.stringify(bodyObj);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = `nonce-${randomBytes(12).toString("hex")}`;
    const routePath = "/clm-hall-bridge/v1/sync/push";
    const signature = signBridgeRequest(secret, "POST", routePath, timestamp, nonce, body);
    return {
      headers: {
        "x-clm-bridge-version": String(BRIDGE_VERSION),
        "x-clm-bridge-peer": peerId,
        "x-clm-bridge-timestamp": timestamp,
        "x-clm-bridge-nonce": nonce,
        "x-clm-bridge-signature": signature,
      },
      query: {
        get: () => null,
        entries: () => [] as [string, string][],
      },
      body,
      params: {},
    };
  }

  it("prevents hall-beta from disclosing or overwriting hall-alpha duties, cards, and assignments", async () => {
    const dataKey = randomBytes(32);
    const tokenKey = randomBytes(32);
    process.env.CLM_DATA_KEY = dataKey.toString("hex");
    process.env.CLM_TOKEN_KEY = tokenKey.toString("hex");

    const betaSecret = "beta-shared-secret-value-for-test";
    const mock = createBridgeMockDb({
      hall_bridge_peers: [
        {
          id: 1,
          peerId: "peer-beta",
          hallUid: "hall-beta",
          hallName: "Beta Hall",
          displayName: "Beta Congregation",
          role: "partner",
          platform: "spacefast",
          secretEncrypted: encryptEnvelope(
            betaSecret,
            { purpose: BRIDGE_SECRET_PURPOSE, recordId: "peer-beta" },
            dataKey,
          ),
          revokedAt: null,
        },
      ],
      hall_bridge_duties: [
        {
          id: 10,
          dutyKey: buildDutyKey("2026-12-28", "cleaning"),
          hallUid: "hall-alpha",
          weekStart: "2026-12-28",
          duty: "cleaning",
          holderPeerId: "alpha-cong",
          localGroupLabel: "Alpha Group 1",
          rowVersion: 2,
          updatedAtIso: "2026-12-20T10:00:00.000Z",
        },
      ],
      hall_bridge_cards: [
        {
          id: 20,
          bridgeCardId: "card_shared_01",
          hallUid: "hall-alpha",
          code: "A-01",
          title: "Alpha Secret HVAC Card",
          category: "hvac",
          frequencyMonths: 6,
          scheduledMonthsJson: "[1,7]",
          isHighRisk: true,
          defaultHolderPeerId: "alpha-cong",
          remindersJson: "[]",
          checklistJson: "[]",
          active: true,
          sortOrder: 1,
          rowVersion: 2,
          updatedAtIso: "2026-12-20T10:00:00.000Z",
        },
      ],
      hall_bridge_assignments: [
        {
          id: 30,
          bridgeAssignmentId: "asg_shared_01",
          hallUid: "hall-alpha",
          bridgeCardId: "card_shared_01",
          code: "A-01",
          scheduledMonth: "2026-12",
          dueDate: "2026-12-31",
          holderPeerId: "alpha-cong",
          previousHolderPeerId: null,
          status: "in_progress",
          checklistStateJson: "{}",
          completedDate: null,
          durationMinutes: null,
          volunteerCount: null,
          repairNotes: "Alpha confidential notes",
          completedAtIso: null,
          recordedAtIso: null,
          rowVersion: 2,
          updatedAtIso: "2026-12-20T10:00:00.000Z",
        },
      ],
    });

    const buildBatch = (rowVersion: number, label: string) => ({
      hallUid: "hall-beta",
      hallDuties: [
        {
          weekStart: "2026-12-28",
          duty: "cleaning",
          holderPeerId: "peer-beta",
          rowVersion,
          updatedAt: "2026-12-28T12:00:00.000Z",
        },
      ],
      maintenanceCards: [
        {
          bridgeCardId: "card_shared_01",
          code: "B-01",
          title: `Beta Card ${label}`,
          defaultHolderPeerId: "peer-beta",
          rowVersion,
          updatedAt: "2026-12-28T12:00:00.000Z",
        },
      ],
      maintenanceAssignments: [
        {
          bridgeAssignmentId: "asg_shared_01",
          bridgeCardId: "card_shared_01",
          code: "B-01",
          scheduledMonth: "2026-12",
          holderPeerId: "peer-beta",
          status: "assigned",
          repairNotes: `Beta notes ${label}`,
          rowVersion,
          updatedAt: "2026-12-28T12:00:00.000Z",
        },
      ],
    });

    // 1. rowVersion 1 push from peer-beta must NOT disclose hall-alpha rows in conflicts.
    const readRes = await syncPushPost(
      setupKeysAndSignedPush("peer-beta", betaSecret, buildBatch(1, "v1")) as never,
      { db: mock.db } as never,
    );
    const readBodyRaw = responseBody(readRes);
    const readBody = JSON.parse(readBodyRaw) as {
      applied: number;
      skipped: number;
      conflicts: { resource: string; key: string; current: unknown }[];
    };
    expect(readRes.status).toBe(200);
    expect(readBody.conflicts).toEqual([]);
    expect(readBody.applied).toBe(3);
    expect(readBodyRaw).not.toContain("alpha-cong");
    expect(readBodyRaw).not.toContain("Alpha Secret HVAC Card");
    expect(readBodyRaw).not.toContain("Alpha confidential notes");

    // 2. rowVersion 99 push from peer-beta must NOT overwrite hall-alpha rows.
    const writeRes = await syncPushPost(
      setupKeysAndSignedPush("peer-beta", betaSecret, buildBatch(99, "v99")) as never,
      { db: mock.db } as never,
    );
    expect(writeRes.status).toBe(200);

    const alphaDuty = mock.tables.hall_bridge_duties?.find((r) => r.hallUid === "hall-alpha");
    const alphaCard = mock.tables.hall_bridge_cards?.find((r) => r.hallUid === "hall-alpha");
    const alphaAsg = mock.tables.hall_bridge_assignments?.find((r) => r.hallUid === "hall-alpha");
    expect(alphaDuty?.holderPeerId).toBe("alpha-cong");
    expect(alphaDuty?.rowVersion).toBe(2);
    expect(alphaCard?.title).toBe("Alpha Secret HVAC Card");
    expect(alphaCard?.rowVersion).toBe(2);
    expect(alphaAsg?.repairNotes).toBe("Alpha confidential notes");
    expect(alphaAsg?.rowVersion).toBe(2);

    // hall-beta's own rows were updated to rowVersion 99 independently.
    const betaDuty = mock.tables.hall_bridge_duties?.find((r) => r.hallUid === "hall-beta");
    const betaCard = mock.tables.hall_bridge_cards?.find((r) => r.hallUid === "hall-beta");
    const betaAsg = mock.tables.hall_bridge_assignments?.find((r) => r.hallUid === "hall-beta");
    expect(betaDuty?.rowVersion).toBe(99);
    expect(betaCard?.title).toBe("Beta Card v99");
    expect(betaCard?.rowVersion).toBe(99);
    expect(betaAsg?.repairNotes).toBe("Beta notes v99");
    expect(betaAsg?.rowVersion).toBe(99);

    // 3. Subsequent stale push from peer-beta conflicts ONLY against hall-beta's rows.
    const staleRes = await syncPushPost(
      setupKeysAndSignedPush("peer-beta", betaSecret, buildBatch(50, "stale")) as never,
      { db: mock.db } as never,
    );
    expect(staleRes.status).toBe(409);
    const staleBodyRaw = responseBody(staleRes);
    const staleBody = JSON.parse(staleBodyRaw) as { conflicts: { current: Record<string, unknown> }[] };
    expect(staleBody.conflicts).toHaveLength(3);
    expect(staleBodyRaw).not.toContain("alpha-cong");
    expect(staleBodyRaw).not.toContain("Alpha Secret HVAC Card");
    expect(staleBodyRaw).not.toContain("Alpha confidential notes");
  });

  it("allows two halls to independently store duties for the same weekStart and duty without colliding", async () => {
    const mock = createBridgeMockDb({});

    const alphaRes = await applyBridgeBatchToDb(
      mock.system as never,
      "hall-alpha",
      {
        hallDuties: [
          {
            weekStart: "2026-12-28",
            duty: "cleaning",
            holderPeerId: "alpha-cong",
            rowVersion: 1,
            updatedAt: "2026-12-28T10:00:00.000Z",
          },
        ],
      },
      { trackConflicts: true },
    );

    const betaRes = await applyBridgeBatchToDb(
      mock.system as never,
      "hall-beta",
      {
        hallDuties: [
          {
            weekStart: "2026-12-28",
            duty: "cleaning",
            holderPeerId: "beta-cong",
            rowVersion: 1,
            updatedAt: "2026-12-28T10:05:00.000Z",
          },
        ],
      },
      { trackConflicts: true },
    );

    expect(alphaRes).toEqual({ applied: 1, skipped: 0, conflicts: [] });
    expect(betaRes).toEqual({ applied: 1, skipped: 0, conflicts: [] });
    expect(mock.tables.hall_bridge_duties).toHaveLength(2);
    expect(mock.tables.hall_bridge_duties?.map((r) => ({ hallUid: r.hallUid, holderPeerId: r.holderPeerId }))).toEqual([
      { hallUid: "hall-alpha", holderPeerId: "alpha-cong" },
      { hallUid: "hall-beta", holderPeerId: "beta-cong" },
    ]);
  });

  it("defensively skips cross-hall rows in applyBridgeBatchToDb without disclosing or updating them", async () => {
    let updateCalls = 0;
    const crossHallDb = {
      hall_bridge_duties: {
        list: async () => [
          {
            id: 1,
            dutyKey: "2026-12-28:cleaning",
            hallUid: "hall-alpha",
            weekStart: "2026-12-28",
            duty: "cleaning",
            holderPeerId: "alpha-cong",
            rowVersion: 5,
            updatedAtIso: "2026-12-28T10:00:00.000Z",
          },
        ],
        update: async () => {
          updateCalls += 1;
        },
        create: async () => {
          updateCalls += 1;
        },
      },
      hall_bridge_cards: {
        list: async () => [
          {
            id: 2,
            bridgeCardId: "card_01",
            hallUid: "hall-alpha",
            code: "A-01",
            title: "Alpha Card",
            category: "general",
            frequencyMonths: 12,
            scheduledMonthsJson: "[]",
            isHighRisk: false,
            defaultHolderPeerId: "alpha-cong",
            remindersJson: "[]",
            checklistJson: "[]",
            active: true,
            sortOrder: 0,
            rowVersion: 5,
            updatedAtIso: "2026-12-28T10:00:00.000Z",
          },
        ],
        update: async () => {
          updateCalls += 1;
        },
        create: async () => {
          updateCalls += 1;
        },
      },
      hall_bridge_assignments: {
        list: async () => [
          {
            id: 3,
            bridgeAssignmentId: "asg_01",
            hallUid: "hall-alpha",
            bridgeCardId: "card_01",
            code: "A-01",
            scheduledMonth: "2026-12",
            dueDate: null,
            holderPeerId: "alpha-cong",
            previousHolderPeerId: null,
            status: "assigned",
            checklistStateJson: "{}",
            completedDate: null,
            durationMinutes: null,
            volunteerCount: null,
            repairNotes: "Alpha secret",
            completedAtIso: null,
            recordedAtIso: null,
            rowVersion: 5,
            updatedAtIso: "2026-12-28T10:00:00.000Z",
          },
        ],
        update: async () => {
          updateCalls += 1;
        },
        create: async () => {
          updateCalls += 1;
        },
      },
    };

    const result = await applyBridgeBatchToDb(
      crossHallDb as never,
      "hall-beta",
      {
        hallDuties: [
          {
            weekStart: "2026-12-28",
            duty: "cleaning",
            holderPeerId: "peer-beta",
            rowVersion: 1,
            updatedAt: "2026-12-28T12:00:00.000Z",
          },
        ],
        maintenanceCards: [
          {
            bridgeCardId: "card_01",
            code: "B-01",
            title: "Beta Card",
            defaultHolderPeerId: "peer-beta",
            rowVersion: 99,
            updatedAt: "2026-12-28T12:00:00.000Z",
          },
        ],
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asg_01",
            bridgeCardId: "card_01",
            code: "B-01",
            scheduledMonth: "2026-12",
            holderPeerId: "peer-beta",
            status: "completed",
            rowVersion: 99,
            updatedAt: "2026-12-28T12:00:00.000Z",
          },
        ],
      },
      { trackConflicts: true },
    );

    expect(result).toEqual({ applied: 0, skipped: 3, conflicts: [] });
    expect(updateCalls).toBe(0);
  });
});

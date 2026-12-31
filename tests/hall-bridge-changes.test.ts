import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getBridgeChanges } from "../sp/app/clm-hall-bridge/v1/changes/route";
import { encryptEnvelope } from "../sp/lib/crypto";
import {
  BRIDGE_PROTOCOL,
  BRIDGE_SECRET_PURPOSE,
  BRIDGE_VERSION,
  buildBridgePathAndQuery,
} from "../sp/lib/hall-bridge";
import { buildSignedBridgeHeaders } from "../sp/lib/hall-bridge-client";
import type { RouteResponse } from "spacepress/server";

type Row = Record<string, unknown> & { id: number };

interface RecordedBridgeQuery {
  table: string;
  where?: Record<string, unknown>;
  orderBy?: Record<string, "asc" | "desc">;
  limit?: number;
  returnedCount: number;
}

const BRIDGE_DATA_TABLES = new Set([
  "hall_bridge_duties",
  "hall_bridge_cards",
  "hall_bridge_assignments",
]);

function matchesFieldCondition(value: unknown, condition: unknown): boolean {
  if (condition === null || typeof condition !== "object" || Array.isArray(condition)) {
    return value === condition;
  }
  const ops = condition as Record<string, unknown>;
  if ("eq" in ops && value !== ops.eq) return false;
  if ("gt" in ops && !(typeof value === typeof ops.gt && (value as string) > (ops.gt as string))) {
    return false;
  }
  if (
    "gte" in ops &&
    !(typeof value === typeof ops.gte && (value as string) >= (ops.gte as string))
  ) {
    return false;
  }
  if ("lt" in ops && !(typeof value === typeof ops.lt && (value as string) < (ops.lt as string))) {
    return false;
  }
  if (
    "lte" in ops &&
    !(typeof value === typeof ops.lte && (value as string) <= (ops.lte as string))
  ) {
    return false;
  }
  return true;
}

function matchesWhere(row: Row, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
    if (!matchesFieldCondition(row[key], cond)) return false;
  }
  return true;
}

function createInstrumentedBridgeDb(seed: Partial<Record<string, Row[]>>) {
  const tables: Record<string, Row[]> = {
    hall_bridge_peers: [...(seed.hall_bridge_peers ?? [])],
    hall_bridge_nonces: [...(seed.hall_bridge_nonces ?? [])],
    hall_bridge_duties: [...(seed.hall_bridge_duties ?? [])],
    hall_bridge_cards: [...(seed.hall_bridge_cards ?? [])],
    hall_bridge_assignments: [...(seed.hall_bridge_assignments ?? [])],
  };
  let nextId = 10000;
  const bridgeQueries: RecordedBridgeQuery[] = [];
  let totalBridgeRowsFetched = 0;

  function makeTable(name: string) {
    return {
      list: async (opts?: {
        where?: Record<string, unknown>;
        orderBy?: Record<string, "asc" | "desc">;
        limit?: number;
      }) => {
        let rows = (tables[name] ?? []).filter((r) => matchesWhere(r, opts?.where));
        if (opts?.orderBy) {
          const entries = Object.entries(opts.orderBy);
          rows = [...rows].sort((a, b) => {
            for (const [field, dir] of entries) {
              const av = a[field] ?? "";
              const bv = b[field] ?? "";
              if (av === bv) continue;
              const cmp = av < bv ? -1 : 1;
              return dir === "desc" ? -cmp : cmp;
            }
            return 0;
          });
        }
        if (typeof opts?.limit === "number") {
          rows = rows.slice(0, opts.limit);
        }
        if (BRIDGE_DATA_TABLES.has(name)) {
          totalBridgeRowsFetched += rows.length;
          bridgeQueries.push({
            table: name,
            where: opts?.where,
            orderBy: opts?.orderBy,
            limit: opts?.limit,
            returnedCount: rows.length,
          });
        }
        return rows.map((r) => ({ ...r }));
      },
      create: async (data: Record<string, unknown>) => {
        const row: Row = { id: ++nextId, ...data };
        if (!tables[name]) tables[name] = [];
        tables[name].push(row);
        return { ...row };
      },
    };
  }

  const system = {
    hall_bridge_peers: makeTable("hall_bridge_peers"),
    hall_bridge_nonces: makeTable("hall_bridge_nonces"),
    hall_bridge_duties: makeTable("hall_bridge_duties"),
    hall_bridge_cards: makeTable("hall_bridge_cards"),
    hall_bridge_assignments: makeTable("hall_bridge_assignments"),
  };

  return {
    db: { system } as never,
    bridgeQueries,
    getTotalBridgeRowsFetched: () => totalBridgeRowsFetched,
    resetMetrics: () => {
      bridgeQueries.length = 0;
      totalBridgeRowsFetched = 0;
    },
  };
}

function isoAtSecond(baseMs: number, offsetSeconds: number): string {
  return new Date(baseMs + offsetSeconds * 1000).toISOString();
}

function makeDutyRow(id: number, hallUid: string, updatedAtIso: string): Row {
  const dayOffset = id % 28;
  const weekStart = `2026-01-${String(dayOffset + 1).padStart(2, "0")}`;
  return {
    id,
    dutyKey: `${weekStart}:cleaning:${id}`,
    hallUid,
    weekStart,
    duty: id % 2 === 0 ? "cleaning" : "gardening",
    holderPeerId: "riverside",
    localGroupLabel: null,
    rowVersion: 1,
    updatedAtIso,
  };
}

function makeCardRow(id: number, hallUid: string, updatedAtIso: string): Row {
  return {
    id,
    bridgeCardId: `card_${id}`,
    hallUid,
    code: `TIC-${String(id).padStart(3, "0")}`,
    title: `Maintenance Card ${id}`,
    category: "general",
    frequencyMonths: 12,
    scheduledMonthsJson: "[1]",
    isHighRisk: false,
    defaultHolderPeerId: "riverside",
    remindersJson: "[]",
    checklistJson: "[]",
    active: true,
    sortOrder: id,
    rowVersion: 1,
    updatedAtIso,
  };
}

function makeAssignmentRow(id: number, hallUid: string, updatedAtIso: string): Row {
  return {
    id,
    bridgeAssignmentId: `asgn_${id}`,
    hallUid,
    bridgeCardId: `card_${(id % 200) + 1}`,
    code: `TIC-${String((id % 200) + 1).padStart(3, "0")}`,
    scheduledMonth: "2026-12",
    dueDate: "2026-12-15",
    holderPeerId: "riverside",
    previousHolderPeerId: null,
    status: "assigned",
    checklistStateJson: "{}",
    completedDate: null,
    durationMinutes: null,
    volunteerCount: null,
    repairNotes: "",
    completedAtIso: null,
    recordedAtIso: null,
    rowVersion: 1,
    updatedAtIso,
  };
}

function parseJsonResponse<T = Record<string, unknown>>(res: RouteResponse): T {
  if ("body" in res && typeof res.body === "string") {
    return JSON.parse(res.body) as T;
  }
  throw new Error("Expected RouteResponse with string body");
}

interface ChangesResponse {
  version: number;
  protocol: string;
  hallUid: string;
  since: string | null;
  watermark: string;
  hallDuties: Array<{ updatedAt: string; weekStart: string; duty: string }>;
  maintenanceCards: Array<{ bridgeCardId: string; updatedAt: string }>;
  maintenanceAssignments: Array<{ bridgeAssignmentId: string; updatedAt: string }>;
}

describe("GET /clm-hall-bridge/v1/changes indexed delta queries & watermark clamping", () => {
  const prevDataKey = process.env.CLM_DATA_KEY;
  const prevTokenKey = process.env.CLM_TOKEN_KEY;
  let dataKey: Buffer;
  const sharedSecret = "bridge-shared-secret-test-value-0123456789";
  const hallUid = "hall_riverside_001";
  const peerId = "lakeside-south";
  let nonceCounter = 0;

  beforeEach(() => {
    dataKey = randomBytes(32);
    const tokenKey = randomBytes(32);
    process.env.CLM_DATA_KEY = dataKey.toString("base64");
    process.env.CLM_TOKEN_KEY = tokenKey.toString("base64");
    nonceCounter = 0;
  });

  afterEach(() => {
    if (prevDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = prevDataKey;
    if (prevTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = prevTokenKey;
  });

  function makePeerRow(): Row {
    return {
      id: 1,
      peerId,
      hallUid,
      hallName: "Riverside Kingdom Hall",
      displayName: "Lakeside South",
      role: "partner",
      platform: "spacefast",
      baseUrl: "https://ptn.example.org/clm-hall-bridge/v1",
      secretEncrypted: encryptEnvelope(
        sharedSecret,
        { purpose: BRIDGE_SECRET_PURPOSE, recordId: peerId },
        dataKey,
      ),
      lastWatermark: null,
      lastSyncAt: null,
      revokedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
  }

  async function invokeChanges(
    db: never,
    since?: string,
  ): Promise<{ status: number; body: ChangesResponse }> {
    const entries: [string, string][] = since !== undefined ? [["since", since]] : [];
    const pathAndQuery = buildBridgePathAndQuery("/clm-hall-bridge/v1/changes", entries);
    nonceCounter += 1;
    const headers = buildSignedBridgeHeaders({
      secret: sharedSecret,
      peerId,
      method: "GET",
      pathAndQuery,
      rawBody: "",
      nonce: `test-nonce-${String(nonceCounter).padStart(12, "0")}`,
    });

    const res = await getBridgeChanges(
      {
        headers,
        query: {
          get: (key: string) => entries.find(([k]) => k === key)?.[1] ?? null,
          entries: () => entries,
        },
        body: "",
      } as never,
      { db } as never,
    );
    return {
      status: "status" in res ? (res.status as number) : 200,
      body: parseJsonResponse<ChangesResponse>(res),
    };
  }

  it("reads zero rows on an idle poll when no rows have updatedAtIso > since", async () => {
    const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
    const duties = Array.from({ length: 600 }, (_, i) =>
      makeDutyRow(i + 1, hallUid, isoAtSecond(baseMs, i)),
    );
    const cards = Array.from({ length: 250 }, (_, i) =>
      makeCardRow(i + 1, hallUid, isoAtSecond(baseMs, i)),
    );
    const assignments = Array.from({ length: 600 }, (_, i) =>
      makeAssignmentRow(i + 1, hallUid, isoAtSecond(baseMs, i)),
    );
    const since = isoAtSecond(baseMs, 1000);

    const mock = createInstrumentedBridgeDb({
      hall_bridge_peers: [makePeerRow()],
      hall_bridge_duties: duties,
      hall_bridge_cards: cards,
      hall_bridge_assignments: assignments,
    });

    const { status, body } = await invokeChanges(mock.db, since);

    expect(status).toBe(200);
    expect(body).toEqual({
      version: BRIDGE_VERSION,
      protocol: BRIDGE_PROTOCOL,
      hallUid,
      since,
      watermark: since,
      hallDuties: [],
      maintenanceCards: [],
      maintenanceAssignments: [],
    });
    expect(mock.getTotalBridgeRowsFetched()).toBe(0);
    expect(mock.bridgeQueries).toHaveLength(3);
    for (const q of mock.bridgeQueries) {
      expect(q.returnedCount).toBe(0);
      expect(q.where).toEqual({ hallUid, updatedAtIso: { gt: since } });
      expect(q.orderBy).toEqual({ updatedAtIso: "asc" });
    }
  });

  it("passes updatedAtIso > since, ascending orderBy, and limit + 1 on all three tables (regression guard)", async () => {
    const baseMs = Date.parse("2026-12-10T00:00:00.000Z");
    const since = isoAtSecond(baseMs, 100);

    // Insert in reverse/mixed order and include another hall to verify DB-level filtering & ordering
    const mock = createInstrumentedBridgeDb({
      hall_bridge_peers: [makePeerRow()],
      hall_bridge_duties: [
        makeDutyRow(3, hallUid, isoAtSecond(baseMs, 300)),
        makeDutyRow(1, hallUid, isoAtSecond(baseMs, 100)), // equal to since -> excluded
        makeDutyRow(2, hallUid, isoAtSecond(baseMs, 200)),
        makeDutyRow(4, "other_hall", isoAtSecond(baseMs, 400)), // other hall -> excluded
      ],
      hall_bridge_cards: [
        makeCardRow(2, hallUid, isoAtSecond(baseMs, 250)),
        makeCardRow(1, hallUid, isoAtSecond(baseMs, 50)), // older -> excluded
        makeCardRow(3, hallUid, isoAtSecond(baseMs, 150)),
      ],
      hall_bridge_assignments: [
        makeAssignmentRow(2, hallUid, isoAtSecond(baseMs, 350)),
        makeAssignmentRow(1, hallUid, isoAtSecond(baseMs, 120)),
      ],
    });

    const { status, body } = await invokeChanges(mock.db, since);

    expect(status).toBe(200);
    expect(body.hallDuties.map((d) => d.updatedAt)).toEqual([
      isoAtSecond(baseMs, 200),
      isoAtSecond(baseMs, 300),
    ]);
    expect(body.maintenanceCards.map((c) => c.updatedAt)).toEqual([
      isoAtSecond(baseMs, 150),
      isoAtSecond(baseMs, 250),
    ]);
    expect(body.maintenanceAssignments.map((a) => a.updatedAt)).toEqual([
      isoAtSecond(baseMs, 120),
      isoAtSecond(baseMs, 350),
    ]);
    expect(body.watermark).toBe(isoAtSecond(baseMs, 350));

    const byTable = Object.fromEntries(mock.bridgeQueries.map((q) => [q.table, q]));
    expect(byTable.hall_bridge_duties).toMatchObject({
      where: { hallUid, updatedAtIso: { gt: since } },
      orderBy: { updatedAtIso: "asc" },
      limit: 501,
      returnedCount: 2,
    });
    expect(byTable.hall_bridge_cards).toMatchObject({
      where: { hallUid, updatedAtIso: { gt: since } },
      orderBy: { updatedAtIso: "asc" },
      limit: 201,
      returnedCount: 2,
    });
    expect(byTable.hall_bridge_assignments).toMatchObject({
      where: { hallUid, updatedAtIso: { gt: since } },
      orderBy: { updatedAtIso: "asc" },
      limit: 501,
      returnedCount: 2,
    });
  });

  it("reads only changed rows on a large hall (>200 cards, >500 duties/assignments) without silent truncation", async () => {
    const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
    const historicalDuties = Array.from({ length: 550 }, (_, i) =>
      makeDutyRow(i + 1, hallUid, isoAtSecond(baseMs, i)),
    );
    const historicalCards = Array.from({ length: 240 }, (_, i) =>
      makeCardRow(i + 1, hallUid, isoAtSecond(baseMs, i)),
    );
    const historicalAssignments = Array.from({ length: 550 }, (_, i) =>
      makeAssignmentRow(i + 1, hallUid, isoAtSecond(baseMs, i)),
    );
    const since = isoAtSecond(baseMs, 1000);

    // Recent updates sit past the legacy 500/200/500 row caps
    const recentDuties = [
      makeDutyRow(551, hallUid, isoAtSecond(baseMs, 1010)),
      makeDutyRow(552, hallUid, isoAtSecond(baseMs, 1020)),
    ];
    const recentCards = [
      makeCardRow(241, hallUid, isoAtSecond(baseMs, 1015)),
      makeCardRow(242, hallUid, isoAtSecond(baseMs, 1025)),
    ];
    const recentAssignments = [
      makeAssignmentRow(551, hallUid, isoAtSecond(baseMs, 1018)),
      makeAssignmentRow(552, hallUid, isoAtSecond(baseMs, 1030)),
    ];

    const mock = createInstrumentedBridgeDb({
      hall_bridge_peers: [makePeerRow()],
      hall_bridge_duties: [...historicalDuties, ...recentDuties],
      hall_bridge_cards: [...historicalCards, ...recentCards],
      hall_bridge_assignments: [...historicalAssignments, ...recentAssignments],
    });

    // Legacy unfiltered full-hall scan would fetch 500 + 200 + 500 = 1,200 rows and miss recent rows
    const legacyScanRowCount =
      Math.min(historicalDuties.length + recentDuties.length, 500) +
      Math.min(historicalCards.length + recentCards.length, 200) +
      Math.min(historicalAssignments.length + recentAssignments.length, 500);
    expect(legacyScanRowCount).toBe(1200);

    const { status, body } = await invokeChanges(mock.db, since);

    expect(status).toBe(200);
    expect(mock.getTotalBridgeRowsFetched()).toBe(6);
    expect(body.hallDuties).toHaveLength(2);
    expect(body.maintenanceCards.map((c) => c.bridgeCardId)).toEqual(["card_241", "card_242"]);
    expect(body.maintenanceAssignments.map((a) => a.bridgeAssignmentId)).toEqual([
      "asgn_551",
      "asgn_552",
    ]);
    expect(body.watermark).toBe(isoAtSecond(baseMs, 1030));
  });

  it("clamps watermark when one table exceeds its cap while another has newer updates, enabling lossless follow-up sync", async () => {
    const baseMs = Date.parse("2026-12-15T00:00:00.000Z");
    const since = isoAtSecond(baseMs, 0);

    // 230 changed cards (exceeds 200-card cap)
    const cards = Array.from({ length: 230 }, (_, i) =>
      makeCardRow(i + 1, hallUid, isoAtSecond(baseMs, i + 1)),
    );
    // 1 duty updated AFTER all 230 cards
    const newerDutyTime = isoAtSecond(baseMs, 500);
    const duties = [makeDutyRow(1, hallUid, newerDutyTime)];

    const mock = createInstrumentedBridgeDb({
      hall_bridge_peers: [makePeerRow()],
      hall_bridge_duties: duties,
      hall_bridge_cards: cards,
      hall_bridge_assignments: [],
    });

    // Poll 1: cards are truncated at 200 -> watermark must clamp to card #200's updatedAtIso
    const poll1 = await invokeChanges(mock.db, since);
    expect(poll1.status).toBe(200);
    expect(poll1.body.maintenanceCards).toHaveLength(200);
    expect(poll1.body.hallDuties).toHaveLength(1);
    const expectedClamp = isoAtSecond(baseMs, 200);
    expect(poll1.body.watermark).toBe(expectedClamp);
    expect(poll1.body.watermark < newerDutyTime).toBe(true);

    // Poll 2 using clamped watermark: delivers remaining 30 cards and advances watermark to newerDutyTime
    mock.resetMetrics();
    const poll2 = await invokeChanges(mock.db, poll1.body.watermark);
    expect(poll2.status).toBe(200);
    expect(poll2.body.maintenanceCards).toHaveLength(30);
    expect(poll2.body.watermark).toBe(newerDutyTime);

    const allCardIds = new Set([
      ...poll1.body.maintenanceCards.map((c) => c.bridgeCardId),
      ...poll2.body.maintenanceCards.map((c) => c.bridgeCardId),
    ]);
    expect(allCardIds.size).toBe(230);
  });

  it("clamps watermark to the earliest truncated boundary when multiple tables exceed their caps", async () => {
    const baseMs = Date.parse("2026-12-20T00:00:00.000Z");
    const since = isoAtSecond(baseMs, 0);

    // 210 cards: 200th card is at +200s
    const cards = Array.from({ length: 210 }, (_, i) =>
      makeCardRow(i + 1, hallUid, isoAtSecond(baseMs, i + 1)),
    );
    // 510 duties: 500th duty is at +500s (later than 200th card)
    const duties = Array.from({ length: 510 }, (_, i) =>
      makeDutyRow(i + 1, hallUid, isoAtSecond(baseMs, i + 1)),
    );
    // 1 assignment at +900s
    const assignments = [makeAssignmentRow(1, hallUid, isoAtSecond(baseMs, 900))];

    const mock = createInstrumentedBridgeDb({
      hall_bridge_peers: [makePeerRow()],
      hall_bridge_duties: duties,
      hall_bridge_cards: cards,
      hall_bridge_assignments: assignments,
    });

    const { status, body } = await invokeChanges(mock.db, since);
    expect(status).toBe(200);
    expect(body.maintenanceCards).toHaveLength(200);
    expect(body.hallDuties).toHaveLength(500);
    expect(body.maintenanceAssignments).toHaveLength(1);
    // Earliest truncated boundary is card #200 (+200s), not duty #500 (+500s) or assignment (+900s)
    expect(body.watermark).toBe(isoAtSecond(baseMs, 200));
  });

  it("does not clamp watermark when a table returns exactly its cap without additional rows", async () => {
    const baseMs = Date.parse("2026-12-21T00:00:00.000Z");
    const since = isoAtSecond(baseMs, 0);

    // Exactly 200 cards (at cap, NOT truncated)
    const cards = Array.from({ length: 200 }, (_, i) =>
      makeCardRow(i + 1, hallUid, isoAtSecond(baseMs, i + 1)),
    );
    const newerDutyTime = isoAtSecond(baseMs, 400);
    const duties = [makeDutyRow(1, hallUid, newerDutyTime)];

    const mock = createInstrumentedBridgeDb({
      hall_bridge_peers: [makePeerRow()],
      hall_bridge_duties: duties,
      hall_bridge_cards: cards,
      hall_bridge_assignments: [],
    });

    const { status, body } = await invokeChanges(mock.db, since);
    expect(status).toBe(200);
    expect(body.maintenanceCards).toHaveLength(200);
    expect(body.watermark).toBe(newerDutyTime);
  });

  it("preserves empty-since fallback behavior without updatedAtIso predicate", async () => {
    const mock = createInstrumentedBridgeDb({
      hall_bridge_peers: [makePeerRow()],
      hall_bridge_duties: [],
      hall_bridge_cards: [],
      hall_bridge_assignments: [],
    });

    const { status, body } = await invokeChanges(mock.db);

    expect(status).toBe(200);
    expect(body.since).toBeNull();
    expect(body.watermark).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    expect(body.hallDuties).toEqual([]);
    expect(body.maintenanceCards).toEqual([]);
    expect(body.maintenanceAssignments).toEqual([]);
    for (const q of mock.bridgeQueries) {
      expect(q.where).toEqual({ hallUid });
      expect(q.orderBy).toEqual({ updatedAtIso: "asc" });
    }
  });

  it("declares (hallUid, updatedAtIso) composite indexes in sp/schema.ts and generated migration DDL", () => {
    const repoRoot = join(import.meta.dirname, "..");
    const schemaSrc = readFileSync(join(repoRoot, "sp", "schema.ts"), "utf8");
    const indexMatches = schemaSrc.match(/\.index\(\["hallUid",\s*"updatedAtIso"\]\)/g) ?? [];
    expect(indexMatches.length).toBeGreaterThanOrEqual(3);

    const migrationsDir = join(repoRoot, "sp", "_generated", "migrations");
    const allSql = readdirSync(migrationsDir)
      .sort()
      .map((dir) => {
        try {
          return readFileSync(join(migrationsDir, dir, "migration.sql"), "utf8");
        } catch {
          return "";
        }
      })
      .join("\n");

    expect(allSql).toMatch(
      /ALTER TABLE `\{prefix\}sp_hall_bridge_duties` ADD INDEX `[^`]+` \(`hallUid`, `updatedAtIso`\)/,
    );
    expect(allSql).toMatch(
      /ALTER TABLE `\{prefix\}sp_hall_bridge_cards` ADD INDEX `[^`]+` \(`hallUid`, `updatedAtIso`\)/,
    );
    expect(allSql).toMatch(
      /ALTER TABLE `\{prefix\}sp_hall_bridge_assignments` ADD INDEX `[^`]+` \(`hallUid`, `updatedAtIso`\)/,
    );
  });
});

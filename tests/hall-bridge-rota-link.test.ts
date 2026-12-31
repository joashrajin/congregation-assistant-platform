import { afterEach, describe, expect, it, vi } from "vitest";

const { MockHttpError } = vi.hoisted(() => {
  class MockHttpError extends Error {
    status: number;
    code: string;
    pointer?: string;

    constructor(status: number, code: string, message: string, pointer?: string) {
      super(message);
      this.status = status;
      this.code = code;
      this.pointer = pointer;
    }
  }
  return { MockHttpError };
});

vi.mock("spacepress", () => ({
  mutation: (_opts: unknown, handler: unknown) => handler,
  cron: (_schedule: string, handler: unknown) => ({
    handler,
    enqueue: async () => ({ id: "stub" }),
  }),
  job: (_optsOrHandler: unknown, maybeHandler?: unknown) => {
    const handler = typeof _optsOrHandler === "function" ? _optsOrHandler : maybeHandler;
    return { handler, enqueue: async () => ({ id: "stub" }) };
  },
}));

vi.mock("spacepress/server", () => ({
  HttpError: MockHttpError,
}));

vi.mock("spacepress/server/wp", () => ({
  home_url: (path = "/") => `https://example.test${path}`,
}));

import { HALL_BRIDGE_WRITE_CHUNK_SIZE } from "../sp/lib/hall-bridge-client";
import { setOutboundDnsResolver } from "../sp/lib/outbound-http";
import { syncHallRotaLink, type SyncHallRotaLinkInput } from "../sp/workspace-actions";
import { resolveNodeDnsRecords } from "./setup-outbound-dns";

interface TableRow {
  id: number;
  [key: string]: unknown;
}

type SyncHallRotaLinkHandler = (
  ctx: { db: { system: Record<string, unknown> }; user: { id: number } | null },
  input: SyncHallRotaLinkInput,
) => Promise<{
  ok: boolean;
  congregation: string;
  applied: number;
  skipped: number;
  removed: number;
}>;

const runSyncHallRotaLink = syncHallRotaLink as unknown as SyncHallRotaLinkHandler;

function matchesWhere(row: TableRow, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  for (const [field, condition] of Object.entries(where)) {
    const val = row[field];
    if (condition !== null && typeof condition === "object" && !Array.isArray(condition)) {
      const ops = condition as Record<string, unknown>;
      if (Array.isArray(ops.in)) {
        if (!ops.in.includes(val)) return false;
      }
    } else if (val !== condition) {
      return false;
    }
  }
  return true;
}

function createRotaLinkMockDb(initialDuties: TableRow[]) {
  const tables: Record<string, TableRow[]> = {
    hall_bridge_duties: initialDuties.map((r) => ({ ...r })),
    hall_bridge_cards: [],
    hall_bridge_assignments: [],
    audit_events: [],
  };

  let nextId = 10_000;
  let inFlight = 0;
  let inFlightPurges = 0;

  const metrics = {
    totalWaves: 0,
    purgeWaves: 0,
    maxInFlightPurges: 0,
    purgedIds: [] as number[],
  };

  async function runOp<T>(
    table: string,
    op: "list" | "create" | "update" | "purge",
    fn: () => T,
  ): Promise<T> {
    if (inFlight === 0) {
      metrics.totalWaves += 1;
      if (op === "purge") {
        metrics.purgeWaves += 1;
      }
    }
    inFlight += 1;
    if (op === "purge") {
      inFlightPurges += 1;
      if (inFlightPurges > metrics.maxInFlightPurges) {
        metrics.maxInFlightPurges = inFlightPurges;
      }
    }

    await new Promise<void>((resolve) => setImmediate(resolve));

    try {
      return fn();
    } finally {
      if (op === "purge") {
        inFlightPurges -= 1;
      }
      inFlight -= 1;
    }
  }

  function makeTableApi(table: string) {
    return {
      list: async (opts?: { where?: Record<string, unknown>; limit?: number }) =>
        runOp(table, "list", () => {
          let rows = (tables[table] ?? []).filter((r) => matchesWhere(r, opts?.where));
          if (typeof opts?.limit === "number") {
            rows = rows.slice(0, opts.limit);
          }
          return rows.map((r) => ({ ...r }));
        }),
      create: async (data: Record<string, unknown>) =>
        runOp(table, "create", () => {
          const row: TableRow = { id: ++nextId, ...data };
          tables[table]?.push(row);
          return { ...row };
        }),
      update: async (id: number, patch: Record<string, unknown>) =>
        runOp(table, "update", () => {
          const list = tables[table] ?? [];
          const idx = list.findIndex((r) => r.id === id);
          if (idx === -1) throw new Error(`Row ${id} not found in ${table}`);
          const updated: TableRow = { ...list[idx], ...patch, id };
          list[idx] = updated;
          return { ...updated };
        }),
      purge: async (id: number) =>
        runOp(table, "purge", () => {
          const list = tables[table] ?? [];
          const idx = list.findIndex((r) => r.id === id);
          if (idx !== -1) {
            list.splice(idx, 1);
          }
          metrics.purgedIds.push(id);
          return { ok: true };
        }),
    };
  }

  return {
    db: {
      system: {
        hall_bridge_duties: makeTableApi("hall_bridge_duties"),
        hall_bridge_cards: makeTableApi("hall_bridge_cards"),
        hall_bridge_assignments: makeTableApi("hall_bridge_assignments"),
        audit_events: makeTableApi("audit_events"),
      },
    },
    tables,
    metrics,
  };
}

describe("syncHallRotaLink bounded purge waves", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setOutboundDnsResolver(resolveNodeDnsRecords);
    vi.restoreAllMocks();
  });

  it("purges 60 cleared duties in at most 3 bounded waves (maxInFlightWrites <= 25) and returns exact removed count", async () => {
    setOutboundDnsResolver(async () => ["93.184.216.34"]);
    const hallUid = "hall_host-hall";
    const startDate = new Date("2026-01-05T00:00:00.000Z");
    const initialDuties: TableRow[] = [];
    const weeksPayload: { weekStart: string; cleaning: string; gardening: string }[] = [];

    // 30 weeks where both cleaning & gardening were previously assigned (60 cleared duties)
    for (let w = 0; w < 30; w += 1) {
      const weekStart = new Date(startDate.getTime() + w * 7 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      initialDuties.push({
        id: 100 + w * 2,
        dutyKey: `${weekStart}:cleaning`,
        hallUid,
        weekStart,
        duty: "cleaning",
        holderPeerId: "peer-north",
        rowVersion: 1,
        updatedAtIso: "2026-01-01T00:00:00.000Z",
      });
      initialDuties.push({
        id: 101 + w * 2,
        dutyKey: `${weekStart}:gardening`,
        hallUid,
        weekStart,
        duty: "gardening",
        holderPeerId: "peer-south",
        rowVersion: 1,
        updatedAtIso: "2026-01-01T00:00:00.000Z",
      });
      weeksPayload.push({ weekStart, cleaning: "", gardening: "" });
    }

    // 2 additional weeks that remain active (4 duties retained/updated)
    for (let w = 30; w < 32; w += 1) {
      const weekStart = new Date(startDate.getTime() + w * 7 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      initialDuties.push({
        id: 100 + w * 2,
        dutyKey: `${weekStart}:cleaning`,
        hallUid,
        weekStart,
        duty: "cleaning",
        holderPeerId: "peer-north",
        rowVersion: 1,
        updatedAtIso: "2026-01-01T00:00:00.000Z",
      });
      weeksPayload.push({
        weekStart,
        cleaning: "Peer North",
        gardening: "Peer South",
      });
    }

    const mock = createRotaLinkMockDb(initialDuties);
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          congregation: "Host Hall",
          weeks: weeksPayload,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const key = "B".repeat(43);
    const result = await runSyncHallRotaLink(
      { db: mock.db, user: { id: 42 } },
      { rotaLinkUrl: `https://host.example.org/clm/hall-rota/#k=${key}` },
    );

    expect(result).toEqual({
      ok: true,
      congregation: "Host Hall",
      applied: 4,
      skipped: 0,
      removed: 60,
    });

    expect(mock.metrics.purgedIds).toHaveLength(60);
    expect(mock.metrics.purgeWaves).toBe(3);
    expect(mock.metrics.purgeWaves).toBeLessThanOrEqual(3);
    expect(mock.metrics.maxInFlightPurges).toBeLessThanOrEqual(HALL_BRIDGE_WRITE_CHUNK_SIZE);
    expect(mock.metrics.maxInFlightPurges).toBe(HALL_BRIDGE_WRITE_CHUNK_SIZE);

    // Only the 4 active duties remain in the table
    expect(mock.tables.hall_bridge_duties).toHaveLength(4);
    expect(mock.tables.audit_events).toHaveLength(1);
    expect(mock.tables.audit_events[0]?.action).toBe("hall_bridge.rota_link_synced");
  });
});

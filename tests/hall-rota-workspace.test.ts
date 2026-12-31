import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";

const { MockHttpError, mutationMeta } = vi.hoisted(() => {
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
  const mutationMeta = new WeakMap<object, { access?: string; rateLimit?: string }>();
  return { MockHttpError, mutationMeta };
});

vi.mock("spacepress", () => ({
  mutation: (opts: { access?: string; rateLimit?: string }, handler: unknown) => {
    if (typeof handler === "function" || (typeof handler === "object" && handler !== null)) {
      mutationMeta.set(handler as object, opts);
    }
    return handler;
  },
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

import { POST as postHallRota } from "../sp/app/clm-mobile/v1/hall-rota/route";
import { isValidHallRotaKey } from "../sp/lib/mobile-admin-pairing";
import { hashMobileSecret } from "../sp/lib/mobile-auth";
import { createOrRotateHallRotaLink, disableHallRotaLink } from "../sp/workspace-actions";

interface TableRow {
  id: number;
  [key: string]: unknown;
}

type CreateOrRotateResult = {
  ok: boolean;
  rotated: boolean;
  key: string;
  rotaUrl: string;
  endpointUrl: string;
  updatedAt: string;
};

type DisableResult = {
  ok: boolean;
  disabled: boolean;
};

const runCreateOrRotate = createOrRotateHallRotaLink as unknown as (
  ctx: { db: { system: Record<string, unknown> }; user: { id: number } | null },
  input: Record<string, unknown>,
) => Promise<CreateOrRotateResult>;

const runDisable = disableHallRotaLink as unknown as (
  ctx: { db: { system: Record<string, unknown> }; user: { id: number } | null },
  input: Record<string, unknown>,
) => Promise<DisableResult>;

function parseJsonBody(res: RouteResponse): Record<string, unknown> {
  if ("body" in res && typeof res.body === "string") {
    return JSON.parse(res.body) as Record<string, unknown>;
  }
  throw new Error("Expected RouteResponse with string body");
}

function matchesWhere(row: TableRow, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  for (const [field, condition] of Object.entries(where)) {
    const val = row[field];
    if (condition !== null && typeof condition === "object" && !Array.isArray(condition)) {
      const ops = condition as Record<string, unknown>;
      if (typeof ops.gte === "string" && (typeof val !== "string" || val < ops.gte)) return false;
      if (typeof ops.lte === "string" && (typeof val !== "string" || val > ops.lte)) return false;
    } else if (val !== condition) {
      return false;
    }
  }
  return true;
}

function createMockDb() {
  const tables: Record<string, TableRow[]> = {
    hall_rota_links: [],
    audit_events: [],
    workspace_settings: [
      {
        id: 1,
        singletonKey: "default",
        congregationName: "Riverside Congregation",
      },
    ],
    hall_bridge_peers: [],
    hall_bridge_duties: [],
  };
  let nextId = 100;

  function makeTable(name: string) {
    return {
      list: async (opts?: { where?: Record<string, unknown>; limit?: number }) => {
        let rows = (tables[name] ?? []).filter((r) => matchesWhere(r, opts?.where));
        if (opts?.limit !== undefined) {
          rows = rows.slice(0, opts.limit);
        }
        return rows.map((r) => ({ ...r }));
      },
      create: async (data: Record<string, unknown>) => {
        const row: TableRow = { id: ++nextId, ...data };
        if (!tables[name]) tables[name] = [];
        tables[name].push(row);
        return { ...row };
      },
      update: async (id: number, patch: Record<string, unknown>) => {
        const list = tables[name] ?? [];
        const idx = list.findIndex((r) => r.id === id);
        if (idx === -1) throw new Error(`Missing row ${id} in ${name}`);
        const next: TableRow = { ...list[idx], ...patch, id };
        list[idx] = next;
        return { ...next };
      },
      purge: async (id: number) => {
        const list = tables[name] ?? [];
        const idx = list.findIndex((r) => r.id === id);
        if (idx !== -1) list.splice(idx, 1);
      },
    };
  }

  const db = {
    system: {
      hall_rota_links: makeTable("hall_rota_links"),
      audit_events: makeTable("audit_events"),
      workspace_settings: makeTable("workspace_settings"),
      hall_bridge_peers: makeTable("hall_bridge_peers"),
      hall_bridge_duties: makeTable("hall_bridge_duties"),
    },
  };

  return { db, tables };
}

function makeHallRotaRequest(key: string): RouteRequest {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    query: new URLSearchParams(),
    body: JSON.stringify({ key }),
  } as unknown as RouteRequest;
}

describe("hall_rota_links workspace mutations", () => {
  const prevTokenKey = process.env.CLM_TOKEN_KEY;
  const prevDataKey = process.env.CLM_DATA_KEY;
  let tokenKeyBuf: Buffer;

  beforeEach(() => {
    tokenKeyBuf = randomBytes(32);
    process.env.CLM_TOKEN_KEY = tokenKeyBuf.toString("base64");
    process.env.CLM_DATA_KEY = randomBytes(32).toString("base64");
  });

  afterEach(() => {
    if (prevTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = prevTokenKey;
    if (prevDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = prevDataKey;
  });

  it("declares admin access and rate limits on both mutations", () => {
    const createOpts = mutationMeta.get(createOrRotateHallRotaLink as unknown as object);
    const disableOpts = mutationMeta.get(disableHallRotaLink as unknown as object);
    expect(createOpts?.access).toBe("admin");
    expect(createOpts?.rateLimit).toBeTruthy();
    expect(disableOpts?.access).toBe("admin");
    expect(disableOpts?.rateLimit).toBeTruthy();
  });

  it("refuses unauthenticated / non-admin calls", async () => {
    const { db, tables } = createMockDb();
    await expect(runCreateOrRotate({ db, user: null }, {})).rejects.toMatchObject({
      status: 401,
      code: "unauthorized",
    });
    await expect(runDisable({ db, user: null }, {})).rejects.toMatchObject({
      status: 401,
      code: "unauthorized",
    });
    expect(tables.hall_rota_links).toHaveLength(0);
    expect(tables.audit_events).toHaveLength(0);
  });

  it("fails closed when CLM_TOKEN_KEY or CLM_DATA_KEY is unset", async () => {
    delete process.env.CLM_TOKEN_KEY;
    const { db, tables } = createMockDb();
    await expect(runCreateOrRotate({ db, user: { id: 7 } }, {})).rejects.toMatchObject({
      status: 503,
      code: "keys_unavailable",
    });
    expect(tables.hall_rota_links).toHaveLength(0);

    process.env.CLM_TOKEN_KEY = tokenKeyBuf.toString("base64");
    delete process.env.CLM_DATA_KEY;
    await expect(runCreateOrRotate({ db, user: { id: 7 } }, {})).rejects.toMatchObject({
      status: 503,
      code: "keys_unavailable",
    });
    expect(tables.hall_rota_links).toHaveLength(0);
  });

  it("creates a valid 43-char key, stores only its HMAC digest, and verifies via POST /clm-mobile/v1/hall-rota", async () => {
    const { db, tables } = createMockDb();
    const res = await runCreateOrRotate({ db, user: { id: 12 } }, {});

    expect(res.ok).toBe(true);
    expect(res.rotated).toBe(false);
    expect(res.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(isValidHallRotaKey(res.key)).toBe(true);
    expect(res.rotaUrl).toBe(`https://example.test/clm/hall-rota/#k=${res.key}`);
    expect(res.endpointUrl).toBe("https://example.test/clm-mobile/v1/hall-rota");

    expect(tables.hall_rota_links).toHaveLength(1);
    const stored = tables.hall_rota_links[0]!;
    expect(stored.singletonKey).toBe("default");
    expect(stored.tokenHash).toBe(hashMobileSecret("hall_rota.link", res.key, tokenKeyBuf));
    expect(JSON.stringify(stored)).not.toContain(res.key);

    expect(tables.audit_events).toHaveLength(1);
    expect(tables.audit_events[0]?.action).toBe("hall_rota_link.created");
    expect(JSON.stringify(tables.audit_events[0])).not.toContain(res.key);

    const routeRes = await postHallRota(makeHallRotaRequest(res.key), {
      db: db as unknown as RouteCtx["db"],
    } as RouteCtx);
    expect(routeRes.status).toBe(200);
    const body = parseJsonBody(routeRes);
    expect(body.congregation).toBe("Riverside Congregation");
    expect(Array.isArray(body.weeks)).toBe(true);
    expect((body.weeks as unknown[]).length).toBe(26);
  });

  it("rotates the key in place and immediately invalidates the old key", async () => {
    const { db, tables } = createMockDb();
    const first = await runCreateOrRotate({ db, user: { id: 12 } }, {});
    const second = await runCreateOrRotate({ db, user: { id: 12 } }, {});

    expect(second.ok).toBe(true);
    expect(second.rotated).toBe(true);
    expect(second.key).not.toBe(first.key);
    expect(isValidHallRotaKey(second.key)).toBe(true);
    expect(tables.hall_rota_links).toHaveLength(1);

    const oldRes = await postHallRota(makeHallRotaRequest(first.key), {
      db: db as unknown as RouteCtx["db"],
    } as RouteCtx);
    expect(oldRes.status).toBe(404);

    const newRes = await postHallRota(makeHallRotaRequest(second.key), {
      db: db as unknown as RouteCtx["db"],
    } as RouteCtx);
    expect(newRes.status).toBe(200);

    expect(tables.audit_events).toHaveLength(2);
    expect(tables.audit_events[1]?.action).toBe("hall_rota_link.rotated");
    expect(JSON.stringify(tables.audit_events)).not.toContain(first.key);
    expect(JSON.stringify(tables.audit_events)).not.toContain(second.key);
  });

  it("disables the link, removes access, and is idempotent when already off", async () => {
    const { db, tables } = createMockDb();
    const created = await runCreateOrRotate({ db, user: { id: 12 } }, {});

    const disabled = await runDisable({ db, user: { id: 12 } }, {});
    expect(disabled).toEqual({ ok: true, disabled: true });
    expect(tables.hall_rota_links).toHaveLength(0);
    expect(tables.audit_events.at(-1)?.action).toBe("hall_rota_link.disabled");

    const routeRes = await postHallRota(makeHallRotaRequest(created.key), {
      db: db as unknown as RouteCtx["db"],
    } as RouteCtx);
    expect(routeRes.status).toBe(404);

    const disabledAgain = await runDisable({ db, user: { id: 12 } }, {});
    expect(disabledAgain).toEqual({ ok: true, disabled: false });
  });
});

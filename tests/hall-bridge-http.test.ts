import { randomBytes as realRandomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db, RouteResponse } from "spacepress/server";

const mockState = vi.hoisted(() => ({
  nextPruneRoll: 200 as number | null,
}));

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    randomBytes: (size: number) => {
      if (size === 1 && mockState.nextPruneRoll !== null) {
        return Buffer.from([mockState.nextPruneRoll]);
      }
      return actual.randomBytes(size);
    },
  };
});

import { encryptEnvelope } from "../sp/lib/crypto";
import {
  BRIDGE_SECRET_PURPOSE,
  BRIDGE_VERSION,
  buildBridgePathAndQuery,
  signBridgeRequest,
} from "../sp/lib/hall-bridge";
import {
  BRIDGE_NONCE_PRUNE_BATCH_SIZE,
  BRIDGE_NONCE_PRUNE_THRESHOLD,
  authenticateBridgeRequest,
  pruneExpiredBridgeNonces,
} from "../sp/lib/hall-bridge-http";

interface BridgePeerRow {
  id: number;
  peerId: string;
  hallUid: string;
  hallName: string;
  displayName: string;
  role: "host" | "partner";
  platform: "wordpress" | "spacefast";
  secretEncrypted: string;
  revokedAt: string | null;
}

interface BridgeNonceRow {
  id: number;
  peerId: string;
  nonceHash: string;
  expiresAt: string;
}

class MockHttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function makeQuery(entries: [string, string][] = []) {
  return {
    entries(): [string, string][] {
      return entries;
    },
  };
}

function parseResponseBody(res: RouteResponse | null | undefined): Record<string, unknown> {
  if (!res || !("body" in res) || typeof res.body !== "string") {
    return {};
  }
  return JSON.parse(res.body) as Record<string, unknown>;
}

function makeMockDb(initial: {
  peers?: BridgePeerRow[];
  nonces?: BridgeNonceRow[];
  onNonceCreate?: (data: { peerId: string; nonceHash: string; expiresAt: string }) => void;
  onNonceList?: () => void;
  onNoncePurge?: (id: number) => void;
}) {
  const peers = (initial.peers ?? []).map((p) => ({ ...p }));
  const nonces = (initial.nonces ?? []).map((n) => ({ ...n }));
  let nextNonceId = nonces.reduce((max, n) => Math.max(max, n.id), 0) + 1;

  const ops: string[] = [];
  let nonceListCalls = 0;
  let nonceCreateCalls = 0;
  let nonceDeleteCalls = 0;
  let noncePurgeCalls = 0;

  const db = {
    system: {
      hall_bridge_peers: {
        list: async (opts?: { where?: { peerId?: string }; limit?: number }) => {
          ops.push("hall_bridge_peers.list");
          let rows = peers.slice();
          if (opts?.where?.peerId !== undefined) {
            rows = rows.filter((p) => p.peerId === opts.where?.peerId);
          }
          if (typeof opts?.limit === "number") {
            rows = rows.slice(0, opts.limit);
          }
          return rows.map((p) => ({ ...p }));
        },
      },
      hall_bridge_nonces: {
        list: async (opts?: {
          where?: { peerId?: string; nonceHash?: string; expiresAt?: { lt?: string } };
          limit?: number;
        }) => {
          ops.push("hall_bridge_nonces.list");
          nonceListCalls += 1;
          if (initial.onNonceList) {
            initial.onNonceList();
          }
          let rows = nonces.slice();
          if (opts?.where?.peerId !== undefined) {
            rows = rows.filter((n) => n.peerId === opts.where?.peerId);
          }
          if (opts?.where?.nonceHash !== undefined) {
            rows = rows.filter((n) => n.nonceHash === opts.where?.nonceHash);
          }
          if (opts?.where?.expiresAt?.lt !== undefined) {
            const cutoff = opts.where.expiresAt.lt;
            rows = rows.filter((n) => n.expiresAt < cutoff);
          }
          if (typeof opts?.limit === "number") {
            rows = rows.slice(0, opts.limit);
          }
          return rows.map((n) => ({ ...n }));
        },
        create: async (data: { peerId: string; nonceHash: string; expiresAt: string }) => {
          ops.push("hall_bridge_nonces.create");
          nonceCreateCalls += 1;
          if (initial.onNonceCreate) {
            initial.onNonceCreate(data);
          }
          const duplicate = nonces.find(
            (n) => n.peerId === data.peerId && n.nonceHash === data.nonceHash,
          );
          if (duplicate) {
            throw new MockHttpError(
              409,
              "unique_violation",
              "A row with this peerId/nonceHash already exists",
            );
          }
          const row: BridgeNonceRow = {
            id: nextNonceId++,
            peerId: data.peerId,
            nonceHash: data.nonceHash,
            expiresAt: data.expiresAt,
          };
          nonces.push(row);
          return { ...row };
        },
        delete: async (id: number) => {
          ops.push("hall_bridge_nonces.delete");
          nonceDeleteCalls += 1;
          const row = nonces.find((n) => n.id === id);
          if (!row) {
            throw new MockHttpError(404, "not_found", "Nonce not found");
          }
          return { ...row };
        },
        purge: async (id: number) => {
          ops.push("hall_bridge_nonces.purge");
          noncePurgeCalls += 1;
          if (initial.onNoncePurge) {
            initial.onNoncePurge(id);
          }
          const idx = nonces.findIndex((n) => n.id === id);
          if (idx === -1) {
            throw new MockHttpError(404, "not_found", "Nonce not found");
          }
          const [removed] = nonces.splice(idx, 1);
          return removed;
        },
      },
    },
  } as unknown as Db;

  return {
    db,
    peers,
    nonces,
    ops,
    getNonceListCalls: () => nonceListCalls,
    getNonceCreateCalls: () => nonceCreateCalls,
    getNonceDeleteCalls: () => nonceDeleteCalls,
    getNoncePurgeCalls: () => noncePurgeCalls,
  };
}

function makeSignedBridgeFixture(opts: {
  dataKey: Buffer;
  method?: string;
  routePath?: string;
  peerId?: string;
  nonce?: string;
  queryEntries?: [string, string][];
  body?: string;
}) {
  const peerId = opts.peerId ?? "lakeside-south";
  const sharedSecret = `bridge_secret_${realRandomBytes(16).toString("hex")}`;
  const method = opts.method ?? "POST";
  const routePath = opts.routePath ?? "/clm-hall-bridge/v1/sync/push";
  const queryEntries = opts.queryEntries ?? [];
  const body = opts.body ?? JSON.stringify({ hallUid: "hall_riverside_001" });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = opts.nonce ?? `bridge_nonce_${realRandomBytes(12).toString("hex")}`;

  const pathAndQuery = buildBridgePathAndQuery(routePath, queryEntries);
  const signature = signBridgeRequest(sharedSecret, method, pathAndQuery, timestamp, nonce, body);

  const peer: BridgePeerRow = {
    id: 7,
    peerId,
    hallUid: "hall_riverside_001",
    hallName: "Maple Hill Kingdom Hall",
    displayName: "South Congregation",
    role: "partner",
    platform: "wordpress",
    secretEncrypted: encryptEnvelope(
      sharedSecret,
      { purpose: BRIDGE_SECRET_PURPOSE, recordId: peerId },
      opts.dataKey,
    ),
    revokedAt: null,
  };

  const headers: Record<string, string> = {
    "x-clm-bridge-version": String(BRIDGE_VERSION),
    "x-clm-bridge-peer": peerId,
    "x-clm-bridge-timestamp": timestamp,
    "x-clm-bridge-nonce": nonce,
    "x-clm-bridge-signature": signature,
  };

  return {
    peer,
    headers,
    query: makeQuery(queryEntries),
    body,
    method,
    routePath,
  };
}

describe("authenticateBridgeRequest single-query nonce insert and lazy pruning", () => {
  const originalDataKey = process.env.CLM_DATA_KEY;
  const originalTokenKey = process.env.CLM_TOKEN_KEY;
  const dataKey = realRandomBytes(32);
  const tokenKey = realRandomBytes(32);

  beforeEach(() => {
    process.env.CLM_DATA_KEY = dataKey.toString("base64");
    process.env.CLM_TOKEN_KEY = tokenKey.toString("base64");
    mockState.nextPruneRoll = 200; // disable random prune unless explicitly enabled by test
  });

  afterEach(() => {
    mockState.nextPruneRoll = null;
    if (originalDataKey === undefined) {
      delete process.env.CLM_DATA_KEY;
    } else {
      process.env.CLM_DATA_KEY = originalDataKey;
    }
    if (originalTokenKey === undefined) {
      delete process.env.CLM_TOKEN_KEY;
    } else {
      process.env.CLM_TOKEN_KEY = originalTokenKey;
    }
  });

  it("records a nonce in a single DB query with zero hall_bridge_nonces.list calls when not pruning", async () => {
    const fixture = makeSignedBridgeFixture({ dataKey });
    const mock = makeMockDb({ peers: [fixture.peer] });

    const result = await authenticateBridgeRequest({
      method: fixture.method,
      routePath: fixture.routePath,
      headers: fixture.headers,
      query: fixture.query,
      body: fixture.body,
      db: mock.db,
    });

    expect(result.ok).toBe(true);
    expect(result.peer).toEqual({
      peerRowId: fixture.peer.id,
      peerId: fixture.peer.peerId,
      hallUid: fixture.peer.hallUid,
      hallName: fixture.peer.hallName,
      displayName: fixture.peer.displayName,
      role: fixture.peer.role,
      platform: fixture.peer.platform,
    });
    expect(mock.ops).toEqual(["hall_bridge_peers.list", "hall_bridge_nonces.create"]);
    expect(mock.getNonceListCalls()).toBe(0);
    expect(mock.getNonceCreateCalls()).toBe(1);
    expect(mock.getNoncePurgeCalls()).toBe(0);
    expect(mock.getNonceDeleteCalls()).toBe(0);
    expect(mock.nonces).toHaveLength(1);
  });

  it("rejects concurrent and sequential replayed nonces with 401 clm_bridge_auth_failed without duplicate rows", async () => {
    const fixture = makeSignedBridgeFixture({ dataKey });
    const mock = makeMockDb({ peers: [fixture.peer] });

    const [first, second] = await Promise.all([
      authenticateBridgeRequest({
        method: fixture.method,
        routePath: fixture.routePath,
        headers: fixture.headers,
        query: fixture.query,
        body: fixture.body,
        db: mock.db,
      }),
      authenticateBridgeRequest({
        method: fixture.method,
        routePath: fixture.routePath,
        headers: fixture.headers,
        query: fixture.query,
        body: fixture.body,
        db: mock.db,
      }),
    ]);

    const outcomes = [first, second];
    expect(outcomes.filter((r) => r.ok)).toHaveLength(1);
    const rejected = outcomes.find((r) => !r.ok);
    expect(rejected?.error?.status).toBe(401);
    expect(parseResponseBody(rejected?.error)).toMatchObject({
      error: "clm_bridge_auth_failed",
    });
    expect(mock.nonces).toHaveLength(1);
    expect(mock.getNonceListCalls()).toBe(0);

    // Sequential replay also returns 401 clm_bridge_auth_failed without querying hall_bridge_nonces.list
    const third = await authenticateBridgeRequest({
      method: fixture.method,
      routePath: fixture.routePath,
      headers: fixture.headers,
      query: fixture.query,
      body: fixture.body,
      db: mock.db,
    });
    expect(third.ok).toBe(false);
    expect(third.error?.status).toBe(401);
    expect(parseResponseBody(third.error)).toMatchObject({
      error: "clm_bridge_auth_failed",
    });
    expect(mock.nonces).toHaveLength(1);
    expect(mock.getNonceListCalls()).toBe(0);
  });

  it("rethrows non-unique_violation errors from hall_bridge_nonces.create", async () => {
    const fixture = makeSignedBridgeFixture({ dataKey });
    const mock = makeMockDb({
      peers: [fixture.peer],
      onNonceCreate: () => {
        throw new MockHttpError(500, "db_unavailable", "Database connection lost");
      },
    });

    await expect(
      authenticateBridgeRequest({
        method: fixture.method,
        routePath: fixture.routePath,
        headers: fixture.headers,
        query: fixture.query,
        body: fixture.body,
        db: mock.db,
      }),
    ).rejects.toThrow("Database connection lost");
    expect(mock.getNonceListCalls()).toBe(0);
  });

  it("permanently purges expired nonces in bounded batches of 20 and leaves unexpired nonces untouched", async () => {
    const nowIso = "2026-12-30T18:00:00.000Z";
    const seedNonces: BridgeNonceRow[] = [];
    for (let i = 1; i <= 25; i += 1) {
      seedNonces.push({
        id: i,
        peerId: "lakeside-south",
        nonceHash: `expired_${i}`.padEnd(64, "0"),
        expiresAt: "2026-12-30T17:00:00.000Z",
      });
    }
    for (let i = 26; i <= 30; i += 1) {
      seedNonces.push({
        id: i,
        peerId: "lakeside-south",
        nonceHash: `fresh_${i}`.padEnd(64, "0"),
        expiresAt: "2026-12-30T19:00:00.000Z",
      });
    }

    const mock = makeMockDb({ nonces: seedNonces });
    const purgedCount = await pruneExpiredBridgeNonces(mock.db, nowIso);

    expect(purgedCount).toBe(BRIDGE_NONCE_PRUNE_BATCH_SIZE);
    expect(mock.getNoncePurgeCalls()).toBe(20);
    expect(mock.getNonceDeleteCalls()).toBe(0);
    // 5 expired + 5 fresh remain
    expect(mock.nonces).toHaveLength(10);
    expect(mock.nonces.filter((n) => n.expiresAt >= nowIso)).toHaveLength(5);

    // Second pass purges remaining 5 expired rows and leaves all 5 unexpired rows
    const secondPurged = await pruneExpiredBridgeNonces(mock.db, nowIso);
    expect(secondPurged).toBe(5);
    expect(mock.nonces).toHaveLength(5);
    expect(mock.nonces.every((n) => n.expiresAt >= nowIso)).toBe(true);
  });

  it("ignores individual purge errors during concurrent cleanup and continues purging remaining rows", async () => {
    const nowIso = "2026-12-30T18:00:00.000Z";
    const mock = makeMockDb({
      nonces: [
        {
          id: 1,
          peerId: "lakeside-south",
          nonceHash: "a".repeat(64),
          expiresAt: "2026-12-30T17:00:00.000Z",
        },
        {
          id: 2,
          peerId: "lakeside-south",
          nonceHash: "b".repeat(64),
          expiresAt: "2026-12-30T17:00:00.000Z",
        },
        {
          id: 3,
          peerId: "lakeside-south",
          nonceHash: "c".repeat(64),
          expiresAt: "2026-12-30T17:00:00.000Z",
        },
      ],
      onNoncePurge: (id) => {
        if (id === 2) {
          throw new MockHttpError(404, "not_found", "Already purged by another worker");
        }
      },
    });

    const purgedCount = await pruneExpiredBridgeNonces(mock.db, nowIso);
    expect(purgedCount).toBe(2);
    expect(mock.getNoncePurgeCalls()).toBe(3);
    expect(mock.nonces.map((n) => n.id)).toEqual([2]);
  });

  it("runs lazy pruning when roll < threshold, skips at >= threshold, and never fails auth on prune errors", async () => {
    // Roll at exact threshold skips pruning
    mockState.nextPruneRoll = BRIDGE_NONCE_PRUNE_THRESHOLD;
    const skipFixture = makeSignedBridgeFixture({ dataKey });
    const skipMock = makeMockDb({
      peers: [skipFixture.peer],
      nonces: [
        {
          id: 1,
          peerId: "ptn-old",
          nonceHash: "a".repeat(64),
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        },
      ],
    });
    const skipRes = await authenticateBridgeRequest({
      method: skipFixture.method,
      routePath: skipFixture.routePath,
      headers: skipFixture.headers,
      query: skipFixture.query,
      body: skipFixture.body,
      db: skipMock.db,
    });
    expect(skipRes.ok).toBe(true);
    expect(skipMock.getNonceListCalls()).toBe(0);
    expect(skipMock.getNoncePurgeCalls()).toBe(0);

    // Roll < threshold triggers lazy pruning
    mockState.nextPruneRoll = BRIDGE_NONCE_PRUNE_THRESHOLD - 1;
    const pruneFixture = makeSignedBridgeFixture({ dataKey });
    const pruneMock = makeMockDb({
      peers: [pruneFixture.peer],
      nonces: [
        {
          id: 1,
          peerId: "ptn-old",
          nonceHash: "b".repeat(64),
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        },
      ],
    });
    const pruneRes = await authenticateBridgeRequest({
      method: pruneFixture.method,
      routePath: pruneFixture.routePath,
      headers: pruneFixture.headers,
      query: pruneFixture.query,
      body: pruneFixture.body,
      db: pruneMock.db,
    });
    expect(pruneRes.ok).toBe(true);
    expect(pruneMock.getNonceListCalls()).toBe(1);
    expect(pruneMock.getNoncePurgeCalls()).toBe(1);
    expect(pruneMock.getNonceDeleteCalls()).toBe(0);
    // Only the newly recorded nonce remains
    expect(pruneMock.nonces).toHaveLength(1);

    // Prune list failure must never fail authentication
    const failingFixture = makeSignedBridgeFixture({ dataKey });
    const failingMock = makeMockDb({
      peers: [failingFixture.peer],
      onNonceList: () => {
        throw new Error("Simulated prune failure");
      },
    });
    const resilientRes = await authenticateBridgeRequest({
      method: failingFixture.method,
      routePath: failingFixture.routePath,
      headers: failingFixture.headers,
      query: failingFixture.query,
      body: failingFixture.body,
      db: failingMock.db,
    });
    expect(resilientRes.ok).toBe(true);
    expect(failingMock.getNonceListCalls()).toBe(1);
  });
});

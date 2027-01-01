import { randomBytes as realRandomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db, RouteRequest, RouteResponse } from "spacepress/server";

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
  BRIDGE_PROTOCOL,
  BRIDGE_SECRET_PURPOSE,
  BRIDGE_VERSION,
  buildBridgePathAndQuery,
  signBridgeRequest,
} from "../sp/lib/hall-bridge";
import {
  BRIDGE_NONCE_PRUNE_BATCH_SIZE,
  BRIDGE_NONCE_PRUNE_THRESHOLD,
  authenticateBridgeRequest,
  authenticateBridgeRoute,
  loadAssignmentForMutation,
  loadBridgeCollections,
  parseAssignmentMutationRequest,
  pruneExpiredBridgeNonces,
  type AuthenticatedBridgePeer,
  type BridgeAssignmentRow,
} from "../sp/lib/hall-bridge-http";
import { GET as changesGet } from "../sp/app/clm-hall-bridge/v1/changes/route";
import { POST as checklistPost } from "../sp/app/clm-hall-bridge/v1/maintenance/assignments/[id]/checklist/route";
import { POST as completePost } from "../sp/app/clm-hall-bridge/v1/maintenance/assignments/[id]/complete/route";
import { GET as snapshotGet } from "../sp/app/clm-hall-bridge/v1/snapshot/route";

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
    get(name: string): string | null {
      for (const [k, v] of entries) {
        if (k === name) return v;
      }
      return null;
    },
  };
}

function parseResponseBody(res: RouteResponse | null | undefined): Record<string, unknown> {
  if (!res || !("body" in res) || typeof res.body !== "string") {
    return {};
  }
  return JSON.parse(res.body) as Record<string, unknown>;
}

function parseBody(res: RouteResponse): { status: number; json: Record<string, unknown> } {
  if (!("body" in res) || typeof res.body !== "string") {
    throw new Error("Expected JSON RouteResponse");
  }
  return {
    status: res.status ?? 200,
    json: JSON.parse(res.body) as Record<string, unknown>,
  };
}

function makeNonceMockDb(initial: {
  peers?: BridgePeerRow[];
  nonces?: BridgeNonceRow[];
  onNonceCreate?: (data: { peerId: string; nonceHash: string; expiresAt: string }) => void;
  onNonceList?: () => void;
  onNoncePurge?: (id: number) => void | Promise<void>;
}) {
  const peers = (initial.peers ?? []).map((p) => ({ ...p }));
  const nonces = (initial.nonces ?? []).map((n) => ({ ...n }));
  let nextNonceId = nonces.reduce((max, n) => Math.max(max, n.id), 0) + 1;

  const ops: string[] = [];
  const nonceListOpts: Array<Record<string, unknown> | undefined> = [];
  let nonceListCalls = 0;
  let nonceCreateCalls = 0;
  let nonceDeleteCalls = 0;
  let noncePurgeCalls = 0;
  let inFlightNoncePurges = 0;
  let maxInFlightNoncePurges = 0;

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
          columns?: { id?: boolean };
        }) => {
          ops.push("hall_bridge_nonces.list");
          nonceListCalls += 1;
          nonceListOpts.push(opts);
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
          return opts?.columns?.id ? rows.map((n) => ({ id: n.id })) : rows.map((n) => ({ ...n }));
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
          inFlightNoncePurges += 1;
          if (inFlightNoncePurges > maxInFlightNoncePurges) {
            maxInFlightNoncePurges = inFlightNoncePurges;
          }
          try {
            if (initial.onNoncePurge) {
              await initial.onNoncePurge(id);
            }
            const idx = nonces.findIndex((n) => n.id === id);
            if (idx === -1) {
              throw new MockHttpError(404, "not_found", "Nonce not found");
            }
            const [removed] = nonces.splice(idx, 1);
            return removed;
          } finally {
            inFlightNoncePurges -= 1;
          }
        },
      },
    },
  } as unknown as Db;

  return {
    db,
    peers,
    nonces,
    ops,
    nonceListOpts,
    getNonceListCalls: () => nonceListCalls,
    getNonceCreateCalls: () => nonceCreateCalls,
    getNonceDeleteCalls: () => nonceDeleteCalls,
    getNoncePurgeCalls: () => noncePurgeCalls,
    getMaxInFlightNoncePurges: () => maxInFlightNoncePurges,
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
    const mock = makeNonceMockDb({ peers: [fixture.peer] });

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
    const mock = makeNonceMockDb({ peers: [fixture.peer] });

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
    const mock = makeNonceMockDb({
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

    const mock = makeNonceMockDb({ nonces: seedNonces });
    const purgedCount = await pruneExpiredBridgeNonces(mock.db, nowIso);

    expect(purgedCount).toBe(BRIDGE_NONCE_PRUNE_BATCH_SIZE);
    expect(mock.nonceListOpts[0]).toEqual({
      where: { expiresAt: { lt: nowIso } },
      limit: BRIDGE_NONCE_PRUNE_BATCH_SIZE,
      columns: { id: true },
    });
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

  it("skips purge waves and returns 0 when no bridge nonces are expired", async () => {
    const nowIso = "2026-12-30T18:00:00.000Z";
    const mock = makeNonceMockDb({
      nonces: [
        {
          id: 1,
          peerId: "lakeside-south",
          nonceHash: "a".repeat(64),
          expiresAt: "2026-12-30T19:00:00.000Z",
        },
      ],
    });

    const purgedCount = await pruneExpiredBridgeNonces(mock.db, nowIso);
    expect(purgedCount).toBe(0);
    expect(mock.nonceListOpts).toEqual([
      {
        where: { expiresAt: { lt: nowIso } },
        limit: BRIDGE_NONCE_PRUNE_BATCH_SIZE,
        columns: { id: true },
      },
    ]);
    expect(mock.getNonceListCalls()).toBe(1);
    expect(mock.getNoncePurgeCalls()).toBe(0);
  });

  it("runs a 20-row bridge nonce prune batch with concurrent in-flight purges capped at 5", async () => {
    const nowIso = "2026-12-30T18:00:00.000Z";
    const seedNonces: BridgeNonceRow[] = [];
    for (let i = 1; i <= 20; i += 1) {
      seedNonces.push({
        id: i,
        peerId: "lakeside-south",
        nonceHash: `expired_${i}`.padEnd(64, "0"),
        expiresAt: "2026-12-30T17:00:00.000Z",
      });
    }

    const waveStarts: number[] = [];
    let currentInFlight = 0;
    const mock = makeNonceMockDb({
      nonces: seedNonces,
      onNoncePurge: async () => {
        if (currentInFlight === 0) {
          waveStarts.push(1);
        } else {
          waveStarts[waveStarts.length - 1] = (waveStarts[waveStarts.length - 1] ?? 0) + 1;
        }
        currentInFlight += 1;
        await Promise.resolve();
        currentInFlight -= 1;
      },
    });

    const purgedCount = await pruneExpiredBridgeNonces(mock.db, nowIso);
    expect(purgedCount).toBe(20);
    expect(mock.getNonceListCalls()).toBe(1);
    expect(mock.getNoncePurgeCalls()).toBe(20);
    expect(mock.getMaxInFlightNoncePurges()).toBe(5);
    expect(waveStarts).toEqual([5, 5, 5, 5]);
  });

  it("ignores individual purge errors during concurrent cleanup and continues purging remaining rows", async () => {
    const nowIso = "2026-12-30T18:00:00.000Z";
    const mock = makeNonceMockDb({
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
    const skipMock = makeNonceMockDb({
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
    const pruneMock = makeNonceMockDb({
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
    const failingMock = makeNonceMockDb({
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

const TEST_DATA_KEY = realRandomBytes(32);
const TEST_TOKEN_KEY = realRandomBytes(32);
const TEST_SHARED_SECRET = "shared-bridge-secret-for-unit-tests";
const TEST_HALL_UID = "hall_test_001";
const TEST_PEER_ID = "peer-north";

const TEST_PEER: AuthenticatedBridgePeer = {
  peerRowId: 7,
  peerId: TEST_PEER_ID,
  hallUid: TEST_HALL_UID,
  hallName: "North Kingdom Hall",
  displayName: "North Congregation",
  role: "partner",
  platform: "spacefast",
};

function makeSignedRequest(options: {
  method: string;
  routePath: string;
  body?: string;
  queryEntries?: [string, string][];
  params?: Record<string, string>;
  signed?: boolean;
}): RouteRequest {
  const body = options.body ?? "";
  const queryEntries = options.queryEntries ?? [];
  const headers: Record<string, string> = {};

  if (options.signed !== false) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = `nonce-${realRandomBytes(12).toString("hex")}`;
    const pathAndQuery = buildBridgePathAndQuery(options.routePath, queryEntries);
    const signature = signBridgeRequest(
      TEST_SHARED_SECRET,
      options.method,
      pathAndQuery,
      timestamp,
      nonce,
      body,
    );
    headers["x-clm-bridge-version"] = String(BRIDGE_VERSION);
    headers["x-clm-bridge-peer"] = TEST_PEER_ID;
    headers["x-clm-bridge-timestamp"] = timestamp;
    headers["x-clm-bridge-nonce"] = nonce;
    headers["x-clm-bridge-signature"] = signature;
  }

  return {
    headers,
    query: makeQuery(queryEntries),
    body,
    params: options.params ?? {},
  } as unknown as RouteRequest;
}

function makePeerRow() {
  return {
    id: 7,
    peerId: TEST_PEER_ID,
    hallUid: TEST_HALL_UID,
    hallName: "North Kingdom Hall",
    displayName: "North Congregation",
    role: "partner" as const,
    platform: "spacefast" as const,
    secretEncrypted: encryptEnvelope(
      TEST_SHARED_SECRET,
      { purpose: BRIDGE_SECRET_PURPOSE, recordId: TEST_PEER_ID },
      TEST_DATA_KEY,
    ),
    revokedAt: null,
  };
}

function makeAssignmentRow(overrides: Partial<BridgeAssignmentRow> = {}): BridgeAssignmentRow {
  return {
    id: 42,
    hallUid: TEST_HALL_UID,
    bridgeAssignmentId: "asg_2026_12_01",
    bridgeCardId: "card_hvac_01",
    code: "M-01",
    scheduledMonth: "2026-12",
    dueDate: "2026-12-31",
    holderPeerId: TEST_PEER_ID,
    previousHolderPeerId: null,
    status: "assigned",
    checklistStateJson: "{}",
    completedDate: null,
    durationMinutes: null,
    volunteerCount: null,
    repairNotes: "",
    completedAtIso: null,
    recordedAtIso: null,
    rowVersion: 2,
    updatedAtIso: "2026-12-20T10:00:00Z",
    ...overrides,
  };
}

function makeHelperMockDb(overrides?: {
  peers?: unknown[];
  duties?: unknown[];
  cards?: unknown[];
  assignments?: unknown[];
}) {
  const peerList = vi.fn(async () => overrides?.peers ?? [makePeerRow()]);
  const nonceList = vi.fn(async () => []);
  const nonceCreate = vi.fn(async () => ({ id: 1 }));
  const dutyList = vi.fn(async () => overrides?.duties ?? []);
  const cardList = vi.fn(async () => overrides?.cards ?? []);
  const assignmentList = vi.fn(async () => overrides?.assignments ?? []);
  const assignmentUpdate = vi.fn(async () => undefined);

  const db = {
    system: {
      hall_bridge_peers: { list: peerList },
      hall_bridge_nonces: { list: nonceList, create: nonceCreate },
      hall_bridge_duties: { list: dutyList },
      hall_bridge_cards: { list: cardList },
      hall_bridge_assignments: { list: assignmentList, update: assignmentUpdate },
    },
  } as unknown as Db;

  return {
    db,
    spies: {
      peerList,
      nonceList,
      nonceCreate,
      dutyList,
      cardList,
      assignmentList,
      assignmentUpdate,
    },
  };
}

describe("sp/lib/hall-bridge-http helpers", () => {
  const origDataKey = process.env.CLM_DATA_KEY;
  const origTokenKey = process.env.CLM_TOKEN_KEY;

  beforeEach(() => {
    process.env.CLM_DATA_KEY = `hex:${TEST_DATA_KEY.toString("hex")}`;
    process.env.CLM_TOKEN_KEY = `hex:${TEST_TOKEN_KEY.toString("hex")}`;
    mockState.nextPruneRoll = 200;
  });

  afterEach(() => {
    mockState.nextPruneRoll = null;
    if (origDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = origDataKey;
    if (origTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = origTokenKey;
  });

  describe("authenticateBridgeRoute", () => {
    it("forwards 503 when bridge keys are unconfigured", async () => {
      delete process.env.CLM_DATA_KEY;
      const { db } = makeHelperMockDb();
      const req = makeSignedRequest({
        method: "GET",
        routePath: "/clm-hall-bridge/v1/snapshot",
        signed: false,
      });

      const auth = await authenticateBridgeRoute(req, db, "GET", "/clm-hall-bridge/v1/snapshot");
      expect(auth.ok).toBe(false);
      if (!auth.ok) {
        const res = parseBody(auth.error);
        expect(res.status).toBe(503);
        expect(res.json.error).toBe("clm_bridge_unavailable");
      }
    });

    it("forwards 401 when request is unsigned", async () => {
      const { db } = makeHelperMockDb();
      const req = makeSignedRequest({
        method: "GET",
        routePath: "/clm-hall-bridge/v1/snapshot",
        signed: false,
      });

      const auth = await authenticateBridgeRoute(req, db, "GET", "/clm-hall-bridge/v1/snapshot");
      expect(auth.ok).toBe(false);
      if (!auth.ok) {
        const res = parseBody(auth.error);
        expect(res.status).toBe(401);
        expect(res.json.error).toBe("clm_bridge_auth_failed");
      }
    });

    it("authenticates a valid signed request and records nonce", async () => {
      const { db, spies } = makeHelperMockDb();
      const req = makeSignedRequest({
        method: "GET",
        routePath: "/clm-hall-bridge/v1/changes",
        queryEntries: [["since", "2026-12-01T00:00:00Z"]],
      });

      const auth = await authenticateBridgeRoute(req, db, "GET", "/clm-hall-bridge/v1/changes");
      expect(auth.ok).toBe(true);
      if (auth.ok) {
        expect(auth.peer.peerId).toBe(TEST_PEER_ID);
        expect(auth.peer.hallUid).toBe(TEST_HALL_UID);
      }
      expect(spies.nonceCreate).toHaveBeenCalledTimes(1);
    });
  });

  describe("parseAssignmentMutationRequest", () => {
    it("returns 401 before 400 when an unsigned request has an invalid assignment ID", async () => {
      const { db } = makeHelperMockDb();
      const req = makeSignedRequest({
        method: "POST",
        routePath: "/clm-hall-bridge/v1/maintenance/assignments/!!/checklist",
        params: { id: "!!" },
        body: "not-json",
        signed: false,
      });

      const parsed = await parseAssignmentMutationRequest(req, db, "checklist");
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        const res = parseBody(parsed.error);
        expect(res.status).toBe(401);
        expect(res.json.error).toBe("clm_bridge_auth_failed");
      }
    });

    it("returns 400 for invalid assignment ID after valid auth", async () => {
      const { db } = makeHelperMockDb();
      const req = makeSignedRequest({
        method: "POST",
        routePath: "/clm-hall-bridge/v1/maintenance/assignments/!!/checklist",
        params: { id: " !! " },
        body: JSON.stringify({ itemId: "s1", status: "done" }),
      });

      const parsed = await parseAssignmentMutationRequest(req, db, "checklist");
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        const res = parseBody(parsed.error);
        expect(res.status).toBe(400);
        expect(res.json).toEqual({
          error: "invalid_request",
          message: "Valid assignment ID is required.",
        });
      }
    });

    it("returns 400 for non-object JSON body", async () => {
      const { db } = makeHelperMockDb();
      const req = makeSignedRequest({
        method: "POST",
        routePath: "/clm-hall-bridge/v1/maintenance/assignments/asg_2026_12_01/complete",
        params: { id: "asg_2026_12_01" },
        body: "[1,2,3]",
      });

      const parsed = await parseAssignmentMutationRequest(req, db, "complete");
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        const res = parseBody(parsed.error);
        expect(res.status).toBe(400);
        expect(res.json).toEqual({
          error: "invalid_request",
          message: "Request body must be a JSON object.",
        });
      }
    });

    it("parses trimmed ID, body, and floored expectedVersion", async () => {
      const { db } = makeHelperMockDb();
      const req = makeSignedRequest({
        method: "POST",
        routePath: "/clm-hall-bridge/v1/maintenance/assignments/asg_2026_12_01/checklist",
        params: { id: "  asg_2026_12_01  " },
        body: JSON.stringify({ itemId: "s1", status: "done", expectedVersion: 3.9 }),
      });

      const parsed = await parseAssignmentMutationRequest(req, db, "checklist");
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.bridgeAssignmentId).toBe("asg_2026_12_01");
        expect(parsed.expectedVersion).toBe(3);
        expect(parsed.body.itemId).toBe("s1");
      }
    });
  });

  describe("loadAssignmentForMutation", () => {
    it("returns 404 when assignment is missing", async () => {
      const { db } = makeHelperMockDb({ assignments: [] });
      const loaded = await loadAssignmentForMutation(db, TEST_PEER, "asg_missing", 0);
      expect(loaded.ok).toBe(false);
      if (!loaded.ok) {
        const res = parseBody(loaded.error);
        expect(res.status).toBe(404);
        expect(res.json).toEqual({
          error: "not_found",
          message: "Bridge assignment not found.",
        });
      }
    });

    it("returns 404 when assignment belongs to another hall", async () => {
      const { db } = makeHelperMockDb({
        assignments: [makeAssignmentRow({ hallUid: "hall_other_999" })],
      });
      const loaded = await loadAssignmentForMutation(db, TEST_PEER, "asg_2026_12_01", 0);
      expect(loaded.ok).toBe(false);
      if (!loaded.ok) {
        const res = parseBody(loaded.error);
        expect(res.status).toBe(404);
        expect(res.json.error).toBe("not_found");
      }
    });

    it("returns 403 when a partner peer does not hold the assignment", async () => {
      const { db } = makeHelperMockDb({
        assignments: [makeAssignmentRow({ holderPeerId: "peer-other" })],
      });
      const loaded = await loadAssignmentForMutation(db, TEST_PEER, "asg_2026_12_01", 0);
      expect(loaded.ok).toBe(false);
      if (!loaded.ok) {
        const res = parseBody(loaded.error);
        expect(res.status).toBe(403);
        expect(res.json.error).toBe("clm_bridge_forbidden");
      }
    });

    it("returns 409 bridge_assignment_closed when assignment is recorded", async () => {
      const { db } = makeHelperMockDb({
        assignments: [makeAssignmentRow({ status: "recorded" })],
      });
      const loaded = await loadAssignmentForMutation(db, TEST_PEER, "asg_2026_12_01", 0);
      expect(loaded.ok).toBe(false);
      if (!loaded.ok) {
        const res = parseBody(loaded.error);
        expect(res.status).toBe(409);
        expect(res.json.error).toBe("bridge_assignment_closed");
      }
    });

    it("returns 409 bridge_version_conflict with expectedVersion, currentVersion, and current", async () => {
      const row = makeAssignmentRow({ rowVersion: 5 });
      const { db } = makeHelperMockDb({ assignments: [row] });
      const loaded = await loadAssignmentForMutation(db, TEST_PEER, row.bridgeAssignmentId, 3);
      expect(loaded.ok).toBe(false);
      if (!loaded.ok) {
        const res = parseBody(loaded.error);
        expect(res.status).toBe(409);
        expect(res.json.error).toBe("bridge_version_conflict");
        expect(res.json.expectedVersion).toBe(3);
        expect(res.json.currentVersion).toBe(5);
        expect((res.json.current as Record<string, unknown>).bridgeAssignmentId).toBe(
          row.bridgeAssignmentId,
        );
      }
    });

    it("returns the assignment row when version matches or expectedVersion is 0", async () => {
      const row = makeAssignmentRow({ rowVersion: 5 });
      const { db } = makeHelperMockDb({ assignments: [row] });
      const loaded = await loadAssignmentForMutation(db, TEST_PEER, row.bridgeAssignmentId, 5);
      expect(loaded.ok).toBe(true);
      if (loaded.ok) {
        expect(loaded.row.id).toBe(row.id);
      }
    });
  });

  describe("loadBridgeCollections", () => {
    const sampleDuties = [
      {
        weekStart: "2026-12-07",
        duty: "cleaning",
        holderPeerId: TEST_PEER_ID,
        rowVersion: 1,
        updatedAtIso: "2026-12-10T08:00:00Z",
      },
      {
        weekStart: "2026-12-14",
        duty: "gardening",
        holderPeerId: TEST_PEER_ID,
        rowVersion: 2,
        updatedAtIso: "2026-12-15T09:00:00Z",
      },
    ];
    const sampleCards = [
      {
        bridgeCardId: "card_01",
        code: "M-01",
        title: "HVAC Filters",
        category: "HVAC",
        frequencyMonths: 3,
        scheduledMonthsJson: "[3,6,9,12]",
        isHighRisk: false,
        defaultHolderPeerId: TEST_PEER_ID,
        remindersJson: "[]",
        checklistJson: "[]",
        active: true,
        sortOrder: 1,
        rowVersion: 1,
        updatedAtIso: "2026-12-12T08:00:00Z",
      },
    ];
    const sampleAssignments = [
      makeAssignmentRow({ updatedAtIso: "2026-12-20T10:00:00Z" }),
    ];

    it("applies orderBy clauses when ordered is true", async () => {
      const { db, spies } = makeHelperMockDb({
        duties: sampleDuties,
        cards: sampleCards,
        assignments: sampleAssignments,
      });

      const result = await loadBridgeCollections(db, TEST_HALL_UID, { ordered: true });
      expect(spies.dutyList).toHaveBeenCalledWith({
        where: { hallUid: TEST_HALL_UID },
        orderBy: { weekStart: "asc" },
        limit: 500,
      });
      expect(spies.cardList).toHaveBeenCalledWith({
        where: { hallUid: TEST_HALL_UID },
        orderBy: { sortOrder: "asc" },
        limit: 200,
      });
      expect(spies.assignmentList).toHaveBeenCalledWith({
        where: { hallUid: TEST_HALL_UID },
        orderBy: { scheduledMonth: "desc" },
        limit: 500,
      });
      expect(result.hallDuties).toHaveLength(2);
      expect(result.maintenanceCards).toHaveLength(1);
      expect(result.maintenanceAssignments).toHaveLength(1);
      expect(result.watermark).toBe("2026-12-20T10:00:00Z");
    });

    it("pushes since filter into DB query and preserves since as watermark when no rows match", async () => {
      const { db, spies } = makeHelperMockDb({
        duties: sampleDuties,
        cards: sampleCards,
        assignments: sampleAssignments,
      });

      const partial = await loadBridgeCollections(db, TEST_HALL_UID, {
        since: "2026-12-15T09:00:00Z",
      });
      expect(spies.dutyList).toHaveBeenCalledWith({
        where: { hallUid: TEST_HALL_UID, updatedAtIso: { gt: "2026-12-15T09:00:00Z" } },
        orderBy: { updatedAtIso: "asc" },
        limit: 501,
      });
      expect(partial.hallDuties).toHaveLength(0);
      expect(partial.maintenanceCards).toHaveLength(0);
      expect(partial.maintenanceAssignments).toHaveLength(1);
      expect(partial.watermark).toBe("2026-12-20T10:00:00Z");

      const empty = await loadBridgeCollections(db, TEST_HALL_UID, {
        since: "2026-12-25T00:00:00Z",
      });
      expect(empty.hallDuties).toHaveLength(0);
      expect(empty.maintenanceCards).toHaveLength(0);
      expect(empty.maintenanceAssignments).toHaveLength(0);
      expect(empty.watermark).toBe("2026-12-25T00:00:00Z");
    });
  });

  describe("route handlers", () => {
    it("checklist/route.ts validates payload before DB lookup and updates once", async () => {
      const { db: emptyDb, spies: emptySpies } = makeHelperMockDb({ assignments: [] });
      const badReq = makeSignedRequest({
        method: "POST",
        routePath: "/clm-hall-bridge/v1/maintenance/assignments/asg_missing/checklist",
        params: { id: "asg_missing" },
        body: JSON.stringify({ itemId: "", status: "done" }),
      });
      const badRes = parseBody(await checklistPost(badReq, { db: emptyDb } as never));
      expect(badRes.status).toBe(400);
      expect(emptySpies.assignmentList).not.toHaveBeenCalled();

      const row = makeAssignmentRow();
      const { db, spies } = makeHelperMockDb({ assignments: [row] });
      const goodReq = makeSignedRequest({
        method: "POST",
        routePath: `/clm-hall-bridge/v1/maintenance/assignments/${row.bridgeAssignmentId}/checklist`,
        params: { id: row.bridgeAssignmentId },
        body: JSON.stringify({
          itemId: "item-1",
          status: "done",
          updatedAt: "2026-12-21T12:00:00Z",
          expectedVersion: 2,
        }),
      });
      const goodRes = parseBody(await checklistPost(goodReq, { db } as never));
      expect(goodRes.status).toBe(200);
      expect(goodRes.json.changed).toBe(true);
      expect(spies.assignmentUpdate).toHaveBeenCalledTimes(1);
    });

    it("complete/route.ts validates completedDate before DB lookup and updates once", async () => {
      const { db: emptyDb, spies: emptySpies } = makeHelperMockDb({ assignments: [] });
      const badReq = makeSignedRequest({
        method: "POST",
        routePath: "/clm-hall-bridge/v1/maintenance/assignments/asg_missing/complete",
        params: { id: "asg_missing" },
        body: JSON.stringify({ completedDate: "not-a-date" }),
      });
      const badRes = parseBody(await completePost(badReq, { db: emptyDb } as never));
      expect(badRes.status).toBe(400);
      expect(emptySpies.assignmentList).not.toHaveBeenCalled();

      const row = makeAssignmentRow();
      const { db, spies } = makeHelperMockDb({ assignments: [row] });
      const goodReq = makeSignedRequest({
        method: "POST",
        routePath: `/clm-hall-bridge/v1/maintenance/assignments/${row.bridgeAssignmentId}/complete`,
        params: { id: row.bridgeAssignmentId },
        body: JSON.stringify({
          completedDate: "2026-12-22",
          durationMinutes: 45,
          volunteerCount: 3,
          repairNotes: "Replaced filters",
          expectedVersion: 2,
        }),
      });
      const goodRes = parseBody(await completePost(goodReq, { db } as never));
      expect(goodRes.status).toBe(200);
      expect((goodRes.json.assignment as Record<string, unknown>).status).toBe("completed");
      expect(spies.assignmentUpdate).toHaveBeenCalledTimes(1);
    });

    it("snapshot/route.ts and changes/route.ts return expected protocol payloads", async () => {
      const row = makeAssignmentRow({ updatedAtIso: "2026-12-20T10:00:00Z" });
      const { db } = makeHelperMockDb({ assignments: [row] });

      const snapReq = makeSignedRequest({
        method: "GET",
        routePath: "/clm-hall-bridge/v1/snapshot",
      });
      const snapRes = parseBody(await snapshotGet(snapReq, { db } as never));
      expect(snapRes.status).toBe(200);
      expect(snapRes.json.protocol).toBe(BRIDGE_PROTOCOL);
      expect((snapRes.json.hall as Record<string, unknown>).watermark).toBe("2026-12-20T10:00:00Z");
      expect(snapRes.json.maintenanceAssignments).toHaveLength(1);

      const changesReq = makeSignedRequest({
        method: "GET",
        routePath: "/clm-hall-bridge/v1/changes",
        queryEntries: [["since", "2026-12-25T00:00:00Z"]],
      });
      const changesRes = parseBody(await changesGet(changesReq, { db } as never));
      expect(changesRes.status).toBe(200);
      expect(changesRes.json.since).toBe("2026-12-25T00:00:00Z");
      expect(changesRes.json.watermark).toBe("2026-12-25T00:00:00Z");
      expect(changesRes.json.maintenanceAssignments).toHaveLength(0);
    });
  });
});

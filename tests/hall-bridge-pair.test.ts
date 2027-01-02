import { randomBytes } from "node:crypto";
import type { Db, RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST } from "../sp/app/clm-hall-bridge/v1/pair/complete/route";
import { encryptEnvelope } from "../sp/lib/crypto";
import { BRIDGE_SECRET_PURPOSE, hashBridgePairingToken } from "../sp/lib/hall-bridge";

class MockHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

interface PairingTokenRow {
  id: number;
  tokenHash: string;
  hallUid: string;
  hallName: string;
  hostPeerId: string;
  createdByUserId: number;
  expiresAt: string;
  consumedAt: string | null;
  revokedAt: string | null;
}

interface PeerRow {
  id: number;
  peerId: string;
  hallUid: string;
  hallName: string;
  displayName: string;
  role: "host" | "partner";
  platform: "wordpress" | "spacefast";
  baseUrl?: string | null;
  secretEncrypted: string;
  pairingTokenId?: number | null;
  revokedAt?: string | null;
}

function parseResponseBody(res: RouteResponse): Record<string, unknown> {
  if ("body" in res && typeof res.body === "string") {
    return JSON.parse(res.body) as Record<string, unknown>;
  }
  return {};
}

function makePairCompleteRequest(params: {
  token: string;
  partnerPeerId: string;
  partnerName: string;
  partnerPlatform?: "wordpress" | "spacefast";
  partnerBaseUrl?: string;
}): RouteRequest {
  return {
    method: "POST",
    url: "https://host.example/clm-hall-bridge/v1/pair/complete",
    path: "/clm-hall-bridge/v1/pair/complete",
    headers: {},
    query: {
      entries: () => [],
      get: () => null,
    },
    params: {},
    body: JSON.stringify({
      token: params.token,
      partnerPeerId: params.partnerPeerId,
      partnerName: params.partnerName,
      partnerPlatform: params.partnerPlatform ?? "wordpress",
      partnerBaseUrl: params.partnerBaseUrl ?? "",
    }),
  } as unknown as RouteRequest;
}

function makeAsyncUniqueBridgeDb(initial: {
  tokens?: PairingTokenRow[];
  peers?: PeerRow[];
  onPeerWrite?: () => void;
}) {
  const tokens: PairingTokenRow[] = (initial.tokens ?? []).map((t) => ({ ...t }));
  const peers: PeerRow[] = (initial.peers ?? []).map((p) => ({ ...p }));
  let nextPeerId = peers.reduce((max, row) => Math.max(max, row.id), 0) + 1;

  function deferOp<T>(fn: () => T): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      queueMicrotask(() => {
        try {
          resolve(fn());
        } catch (err) {
          reject(err);
        }
      });
    });
  }

  const db = {
    system: {
      hall_bridge_pairing_tokens: {
        list: (opts?: { where?: { tokenHash?: string }; limit?: number }) =>
          deferOp(() => {
            let rows = tokens;
            if (opts?.where?.tokenHash !== undefined) {
              rows = rows.filter((t) => t.tokenHash === opts.where?.tokenHash);
            }
            const sliced = opts?.limit !== undefined ? rows.slice(0, opts.limit) : rows;
            return sliced.map((t) => ({ ...t }));
          }),
        update: (id: number, patch: Partial<PairingTokenRow>) =>
          deferOp(() => {
            const row = tokens.find((t) => t.id === id);
            if (!row) {
              throw new MockHttpError(404, "not_found", "Pairing token not found");
            }
            Object.assign(row, patch);
            return { ...row };
          }),
      },
      hall_bridge_peers: {
        list: (opts?: { where?: { peerId?: string; pairingTokenId?: number }; limit?: number }) =>
          deferOp(() => {
            let rows = peers;
            if (opts?.where?.peerId !== undefined) {
              rows = rows.filter((p) => p.peerId === opts.where?.peerId);
            }
            if (opts?.where?.pairingTokenId !== undefined) {
              rows = rows.filter((p) => p.pairingTokenId === opts.where?.pairingTokenId);
            }
            const sliced = opts?.limit !== undefined ? rows.slice(0, opts.limit) : rows;
            return sliced.map((p) => ({ ...p }));
          }),
        create: (data: Omit<PeerRow, "id">) =>
          deferOp(() => {
            if (initial.onPeerWrite) {
              initial.onPeerWrite();
            }
            if (peers.some((p) => p.peerId === data.peerId)) {
              throw new MockHttpError(
                409,
                "unique_violation",
                "A peer with this peerId already exists",
              );
            }
            // Enforce unique constraint on non-null pairingTokenId (MySQL allows multiple NULLs).
            if (
              data.pairingTokenId !== undefined &&
              data.pairingTokenId !== null &&
              peers.some((p) => p.pairingTokenId === data.pairingTokenId)
            ) {
              throw new MockHttpError(
                409,
                "unique_violation",
                "A peer for this pairingTokenId already exists",
              );
            }
            const row: PeerRow = { id: nextPeerId++, ...data };
            peers.push(row);
            return { ...row };
          }),
        update: (id: number, patch: Partial<PeerRow>) =>
          deferOp(() => {
            if (initial.onPeerWrite) {
              initial.onPeerWrite();
            }
            const row = peers.find((p) => p.id === id);
            if (!row) {
              throw new MockHttpError(404, "not_found", "Peer not found");
            }
            const nextPairingTokenId =
              patch.pairingTokenId !== undefined ? patch.pairingTokenId : row.pairingTokenId;
            if (
              nextPairingTokenId !== undefined &&
              nextPairingTokenId !== null &&
              peers.some((p) => p.id !== id && p.pairingTokenId === nextPairingTokenId)
            ) {
              throw new MockHttpError(
                409,
                "unique_violation",
                "A peer for this pairingTokenId already exists",
              );
            }
            Object.assign(row, patch);
            return { ...row };
          }),
      },
    },
  } as unknown as Db;

  return { db, tokens, peers };
}

describe("POST /clm-hall-bridge/v1/pair/complete atomic pairing token enforcement", () => {
  const prevDataKey = process.env.CLM_DATA_KEY;
  const prevTokenKey = process.env.CLM_TOKEN_KEY;
  const dataKey = randomBytes(32);
  const tokenKey = randomBytes(32);

  beforeEach(() => {
    process.env.CLM_DATA_KEY = dataKey.toString("hex");
    process.env.CLM_TOKEN_KEY = tokenKey.toString("hex");
  });

  afterEach(() => {
    if (prevDataKey === undefined) {
      delete process.env.CLM_DATA_KEY;
    } else {
      process.env.CLM_DATA_KEY = prevDataKey;
    }
    if (prevTokenKey === undefined) {
      delete process.env.CLM_TOKEN_KEY;
    } else {
      process.env.CLM_TOKEN_KEY = prevTokenKey;
    }
  });

  function makeTokenRow(id: number, rawToken: string): PairingTokenRow {
    return {
      id,
      tokenHash: hashBridgePairingToken(rawToken, tokenKey),
      hallUid: "hall_alpha",
      hallName: "Alpha Kingdom Hall",
      hostPeerId: "host-alpha",
      createdByUserId: 1,
      expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      consumedAt: null,
      revokedAt: null,
    };
  }

  function makeRevokedPartnerRow(
    id: number,
    peerId: string,
    pairingTokenId: number | null = null,
  ): PeerRow {
    return {
      id,
      peerId,
      hallUid: "hall_alpha",
      hallName: "Alpha Kingdom Hall",
      displayName: `Old ${peerId}`,
      role: "partner",
      platform: "wordpress",
      baseUrl: null,
      secretEncrypted: encryptEnvelope(
        `old-secret-${peerId}`,
        { purpose: BRIDGE_SECRET_PURPOSE, recordId: peerId },
        dataKey,
      ),
      pairingTokenId,
      revokedAt: "2026-12-01T00:00:00.000Z",
    };
  }

  it("creates at most one active peer under concurrent POST requests with the same token and distinct new peer IDs", async () => {
    const rawToken = "bridge-pair-race-new-peers-1234567890";
    const mock = makeAsyncUniqueBridgeDb({
      tokens: [makeTokenRow(42, rawToken)],
      peers: [],
    });

    const [resA, resB] = await Promise.all([
      POST(
        makePairCompleteRequest({
          token: rawToken,
          partnerPeerId: "peer-test-1",
          partnerName: "Partner Test One",
        }),
        { db: mock.db, user: null } as unknown as RouteCtx,
      ),
      POST(
        makePairCompleteRequest({
          token: rawToken,
          partnerPeerId: "peer-test-2",
          partnerName: "Partner Test Two",
        }),
        { db: mock.db, user: null } as unknown as RouteCtx,
      ),
    ]);

    const responses = [resA, resB];
    const successes = responses.filter((r) => r.status === 200);
    const failures = responses.filter((r) => r.status === 401);

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);

    const winnerBody = parseResponseBody(successes[0]!) as {
      peer?: { peerId?: string };
      bridgeSecret?: string;
    };
    const loserBody = parseResponseBody(failures[0]!);

    expect(loserBody).toMatchObject({
      error: "clm_bridge_pairing_invalid",
      message: "Pairing token is invalid or already used.",
    });
    expect(loserBody).not.toHaveProperty("bridgeSecret");

    const activePeers = mock.peers.filter((p) => !p.revokedAt);
    expect(activePeers).toHaveLength(1);
    expect(activePeers[0]?.peerId).toBe(winnerBody.peer?.peerId);
    expect(activePeers[0]?.pairingTokenId).toBe(42);
    expect(mock.tokens[0]?.consumedAt).not.toBeNull();
  });

  it("re-pairs at most one revoked partner peer under concurrent POST requests with the same token", async () => {
    const rawToken = "bridge-pair-race-revoked-peers-123456";
    const mock = makeAsyncUniqueBridgeDb({
      tokens: [makeTokenRow(55, rawToken)],
      peers: [
        makeRevokedPartnerRow(10, "revoked-peer-1", 1),
        makeRevokedPartnerRow(11, "revoked-peer-2", 2),
      ],
    });

    const [resA, resB] = await Promise.all([
      POST(
        makePairCompleteRequest({
          token: rawToken,
          partnerPeerId: "revoked-peer-1",
          partnerName: "Re-paired Partner One",
        }),
        { db: mock.db, user: null } as unknown as RouteCtx,
      ),
      POST(
        makePairCompleteRequest({
          token: rawToken,
          partnerPeerId: "revoked-peer-2",
          partnerName: "Re-paired Partner Two",
        }),
        { db: mock.db, user: null } as unknown as RouteCtx,
      ),
    ]);

    const responses = [resA, resB];
    const successes = responses.filter((r) => r.status === 200);
    const failures = responses.filter((r) => r.status === 401);

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);

    const winnerBody = parseResponseBody(successes[0]!) as {
      peer?: { peerId?: string };
    };
    const loserBody = parseResponseBody(failures[0]!);

    expect(loserBody).toMatchObject({
      error: "clm_bridge_pairing_invalid",
      message: "Pairing token is invalid or already used.",
    });

    const activePeers = mock.peers.filter((p) => !p.revokedAt);
    const stillRevoked = mock.peers.filter((p) => Boolean(p.revokedAt));
    expect(activePeers).toHaveLength(1);
    expect(stillRevoked).toHaveLength(1);
    expect(activePeers[0]?.peerId).toBe(winnerBody.peer?.peerId);
    expect(activePeers[0]?.pairingTokenId).toBe(55);
    expect(mock.tokens[0]?.consumedAt).not.toBeNull();
  });

  it("allows at most one winner when a new peer creation races a revoked peer re-pairing on the same token", async () => {
    const rawToken = "bridge-pair-race-mixed-peers-12345678";
    const mock = makeAsyncUniqueBridgeDb({
      tokens: [makeTokenRow(66, rawToken)],
      peers: [makeRevokedPartnerRow(20, "revoked-partner-mixed", null)],
    });

    const [resNew, resRevoked] = await Promise.all([
      POST(
        makePairCompleteRequest({
          token: rawToken,
          partnerPeerId: "brand-new-partner",
          partnerName: "Brand New Partner",
        }),
        { db: mock.db, user: null } as unknown as RouteCtx,
      ),
      POST(
        makePairCompleteRequest({
          token: rawToken,
          partnerPeerId: "revoked-partner-mixed",
          partnerName: "Revoked Partner Rejoined",
        }),
        { db: mock.db, user: null } as unknown as RouteCtx,
      ),
    ]);

    const responses = [resNew, resRevoked];
    const successes = responses.filter((r) => r.status === 200);
    const failures = responses.filter((r) => r.status === 401);

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(parseResponseBody(failures[0]!)).toMatchObject({
      error: "clm_bridge_pairing_invalid",
      message: "Pairing token is invalid or already used.",
    });

    const activePeers = mock.peers.filter((p) => !p.revokedAt);
    expect(activePeers).toHaveLength(1);
    expect(activePeers[0]?.pairingTokenId).toBe(66);
    expect(mock.tokens[0]?.consumedAt).not.toBeNull();
  });

  it("blocks replay via unique pairingTokenId even if consumedAt was not persisted", async () => {
    const rawToken = "bridge-pair-replay-stale-token-123456";
    const mock = makeAsyncUniqueBridgeDb({
      tokens: [makeTokenRow(77, rawToken)],
      peers: [
        {
          id: 30,
          peerId: "already-paired-peer",
          hallUid: "hall_alpha",
          hallName: "Alpha Kingdom Hall",
          displayName: "Already Paired Peer",
          role: "partner",
          platform: "wordpress",
          baseUrl: null,
          secretEncrypted: encryptEnvelope(
            "existing-secret",
            { purpose: BRIDGE_SECRET_PURPOSE, recordId: "already-paired-peer" },
            dataKey,
          ),
          pairingTokenId: 77,
          revokedAt: null,
        },
      ],
    });

    const res = await POST(
      makePairCompleteRequest({
        token: rawToken,
        partnerPeerId: "replay-peer",
        partnerName: "Replay Peer",
      }),
      { db: mock.db, user: null } as unknown as RouteCtx,
    );

    expect(res.status).toBe(401);
    expect(parseResponseBody(res)).toMatchObject({
      error: "clm_bridge_pairing_invalid",
      message: "Pairing token is invalid or already used.",
    });
    expect(mock.peers).toHaveLength(1);
  });

  it("rethrows unexpected database errors without marking consumedAt", async () => {
    const rawToken = "bridge-pair-unexpected-db-error-12345";
    const mock = makeAsyncUniqueBridgeDb({
      tokens: [makeTokenRow(88, rawToken)],
      peers: [],
      onPeerWrite: () => {
        throw new MockHttpError(500, "db_unavailable", "Database connection lost");
      },
    });

    await expect(
      POST(
        makePairCompleteRequest({
          token: rawToken,
          partnerPeerId: "peer-err-1",
          partnerName: "Peer Err",
        }),
        { db: mock.db, user: null } as unknown as RouteCtx,
      ),
    ).rejects.toThrow("Database connection lost");

    expect(mock.tokens[0]?.consumedAt).toBeNull();
    expect(mock.peers).toHaveLength(0);
  });

  it("allows pairing alongside existing null-pairingTokenId host and legacy partner rows", async () => {
    const rawToken = "bridge-pair-null-legacy-rows-12345678";
    const mock = makeAsyncUniqueBridgeDb({
      tokens: [makeTokenRow(99, rawToken)],
      peers: [
        {
          id: 1,
          peerId: "host-alpha",
          hallUid: "hall_alpha",
          hallName: "Alpha Kingdom Hall",
          displayName: "Host Alpha",
          role: "host",
          platform: "spacefast",
          baseUrl: null,
          secretEncrypted: encryptEnvelope(
            "host-secret",
            { purpose: BRIDGE_SECRET_PURPOSE, recordId: "host-alpha" },
            dataKey,
          ),
          pairingTokenId: null,
          revokedAt: null,
        },
        {
          id: 2,
          peerId: "legacy-partner-1",
          hallUid: "hall_alpha",
          hallName: "Alpha Kingdom Hall",
          displayName: "Legacy Partner",
          role: "partner",
          platform: "wordpress",
          baseUrl: null,
          secretEncrypted: encryptEnvelope(
            "legacy-secret",
            { purpose: BRIDGE_SECRET_PURPOSE, recordId: "legacy-partner-1" },
            dataKey,
          ),
          pairingTokenId: null,
          revokedAt: null,
        },
      ],
    });

    const res = await POST(
      makePairCompleteRequest({
        token: rawToken,
        partnerPeerId: "new-partner-peer",
        partnerName: "New Partner Peer",
      }),
      { db: mock.db, user: null } as unknown as RouteCtx,
    );

    expect(res.status).toBe(200);
    expect(mock.peers).toHaveLength(3);
    expect(mock.peers[2]?.pairingTokenId).toBe(99);
    expect(mock.tokens[0]?.consumedAt).not.toBeNull();
  });

  it("returns 409 clm_bridge_peer_conflict when concurrent requests use different tokens for the same new peer ID", async () => {
    const rawTokenA = "bridge-pair-race-same-peer-token-aaa-123";
    const rawTokenB = "bridge-pair-race-same-peer-token-bbb-456";
    const mock = makeAsyncUniqueBridgeDb({
      tokens: [makeTokenRow(101, rawTokenA), makeTokenRow(102, rawTokenB)],
      peers: [],
    });

    const [resA, resB] = await Promise.all([
      POST(
        makePairCompleteRequest({
          token: rawTokenA,
          partnerPeerId: "contested-peer-id",
          partnerName: "Partner A",
        }),
        { db: mock.db, user: null } as unknown as RouteCtx,
      ),
      POST(
        makePairCompleteRequest({
          token: rawTokenB,
          partnerPeerId: "contested-peer-id",
          partnerName: "Partner B",
        }),
        { db: mock.db, user: null } as unknown as RouteCtx,
      ),
    ]);

    const responses = [resA, resB];
    const successes = responses.filter((r) => r.status === 200);
    const conflicts = responses.filter((r) => r.status === 409);

    expect(successes).toHaveLength(1);
    expect(conflicts).toHaveLength(1);

    const conflictBody = parseResponseBody(conflicts[0]!);
    expect(conflictBody).toMatchObject({
      error: "clm_bridge_peer_conflict",
      message: "Peer ID is already in use.",
    });
    expect(conflictBody).not.toHaveProperty("bridgeSecret");

    expect(mock.peers).toHaveLength(1);
    expect(mock.peers[0]?.peerId).toBe("contested-peer-id");
    const consumedTokens = mock.tokens.filter((t) => t.consumedAt !== null);
    expect(consumedTokens).toHaveLength(1);
  });
});

import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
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
  parseChecklistStateJson,
  safeJsonParseStringArray,
  sanitizeChecklistState,
  signBridgeRequest,
  verifyBridgeSignature,
} from "../sp/lib/hall-bridge";
import { POST as pairCompletePOST } from "../sp/app/clm-hall-bridge/v1/pair/complete/route";
import { GET as snapshotGET } from "../sp/app/clm-hall-bridge/v1/snapshot/route";

describe("sp/lib/hall-bridge", () => {
  it("validates peer IDs strictly", () => {
    expect(isValidPeerId("riverside")).toBe(true);
    expect(isValidPeerId("lakeside-south")).toBe(true);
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
    const body = JSON.stringify({ hallUid: "hall_riverside_001", hallDuties: [] });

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
    const n1 = hashBridgeNonce("riverside", "nonce-abc", tokenKey);
    const n2 = hashBridgeNonce("riverside", "nonce-abc", tokenKey);
    const n3 = hashBridgeNonce("lakeside-south", "nonce-abc", tokenKey);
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

  it("parses and sanitizes checklist state JSON with safe fallback on malformed or non-object inputs", () => {
    const parsed = parseChecklistStateJson(
      JSON.stringify({
        "s1-i1": {
          status: "done",
          updatedAt: "2026-12-28T11:20:00Z",
          participantId: "p-secret-123",
        },
        "s1-i2": {
          status: "bogus",
          updatedAt: "2026-12-28T11:20:00Z",
        },
      }),
    );
    expect(parsed).toEqual({
      "s1-i1": {
        status: "done",
        updatedAt: "2026-12-28T11:20:00Z",
      },
    });
    expect(parseChecklistStateJson("{not-json")).toEqual({});
    expect(parseChecklistStateJson("[]")).toEqual({});
    expect(parseChecklistStateJson("null")).toEqual({});
    expect(parseChecklistStateJson('"text"')).toEqual({});
  });

  it("parses JSON string arrays while preserving empty strings and falling back to [] on invalid inputs", () => {
    expect(safeJsonParseStringArray('["alpha", "", "beta", 42, null, true]')).toEqual([
      "alpha",
      "",
      "beta",
    ]);
    expect(safeJsonParseStringArray("{not-json")).toEqual([]);
    expect(safeJsonParseStringArray('{"a":"b"}')).toEqual([]);
    expect(safeJsonParseStringArray("null")).toEqual([]);
  });
});

type MockRow = Record<string, unknown> & { id: number };

function makeQuery(entries: Array<[string, string]> = []) {
  return {
    get: (key: string) => entries.find(([k]) => k === key)?.[1] ?? null,
    getAll: (key: string) => entries.filter(([k]) => k === key).map(([, v]) => v),
    has: (key: string) => entries.some(([k]) => k === key),
    entries: () => entries,
  };
}

function createBridgeMockDb(seed?: Partial<Record<string, MockRow[]>>) {
  const tables: Record<string, MockRow[]> = {
    hall_bridge_pairing_tokens: [...(seed?.hall_bridge_pairing_tokens ?? [])],
    hall_bridge_peers: [...(seed?.hall_bridge_peers ?? [])],
    hall_bridge_nonces: [...(seed?.hall_bridge_nonces ?? [])],
    hall_bridge_duties: [...(seed?.hall_bridge_duties ?? [])],
    hall_bridge_cards: [...(seed?.hall_bridge_cards ?? [])],
    hall_bridge_assignments: [...(seed?.hall_bridge_assignments ?? [])],
  };
  let nextId = 100;

  function makeTable(name: string) {
    return {
      list: async (opts?: { where?: Record<string, unknown>; limit?: number }) => {
        let rows = (tables[name] ?? []).filter((row) => {
          if (!opts?.where) return true;
          for (const [k, v] of Object.entries(opts.where)) {
            if (row[k] !== v) return false;
          }
          return true;
        });
        if (opts?.limit !== undefined) {
          rows = rows.slice(0, opts.limit);
        }
        return rows.map((r) => ({ ...r }));
      },
      create: async (data: Record<string, unknown>) => {
        const row: MockRow = { id: ++nextId, ...data };
        if (!tables[name]) tables[name] = [];
        tables[name].push(row);
        return { ...row };
      },
      update: async (id: number, patch: Record<string, unknown>) => {
        const list = tables[name] ?? [];
        const idx = list.findIndex((r) => r.id === id);
        if (idx === -1) throw new Error(`Missing row ${id} in ${name}`);
        const next: MockRow = { ...list[idx], ...patch, id };
        list[idx] = next;
        return { ...next };
      },
    };
  }

  const system = {
    hall_bridge_pairing_tokens: makeTable("hall_bridge_pairing_tokens"),
    hall_bridge_peers: makeTable("hall_bridge_peers"),
    hall_bridge_nonces: makeTable("hall_bridge_nonces"),
    hall_bridge_duties: makeTable("hall_bridge_duties"),
    hall_bridge_cards: makeTable("hall_bridge_cards"),
    hall_bridge_assignments: makeTable("hall_bridge_assignments"),
  };

  return {
    tables,
    db: { system } as unknown as RouteCtx["db"],
  };
}

function parseResponseBody(res: RouteResponse): Record<string, unknown> {
  if ("body" in res && typeof res.body === "string") {
    return JSON.parse(res.body) as Record<string, unknown>;
  }
  throw new Error("Expected JSON RouteResponse with string body");
}

function makePairRequest(body: Record<string, unknown>): RouteRequest {
  return {
    method: "POST",
    url: "https://host.example/clm-hall-bridge/v1/pair/complete",
    path: "/clm-hall-bridge/v1/pair/complete",
    headers: {},
    query: makeQuery([]),
    params: {},
    body: JSON.stringify(body),
  };
}

async function callSnapshot(db: RouteCtx["db"], peerId: string, secret: string, nonce: string) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = signBridgeRequest(
    secret,
    "GET",
    "/clm-hall-bridge/v1/snapshot",
    timestamp,
    nonce,
    "",
  );
  return snapshotGET(
    {
      method: "GET",
      url: "https://host.example/clm-hall-bridge/v1/snapshot",
      path: "/clm-hall-bridge/v1/snapshot",
      headers: {
        "x-clm-bridge-version": String(BRIDGE_VERSION),
        "x-clm-bridge-peer": peerId,
        "x-clm-bridge-timestamp": timestamp,
        "x-clm-bridge-nonce": nonce,
        "x-clm-bridge-signature": signature,
      },
      query: makeQuery([]),
      params: {},
      body: "",
    },
    { db, user: null } as unknown as RouteCtx,
  );
}

describe("POST /clm-hall-bridge/v1/pair/complete peer ID collision guards", () => {
  const origDataKey = process.env.CLM_DATA_KEY;
  const origTokenKey = process.env.CLM_TOKEN_KEY;
  const dataKeyBuf = randomBytes(32);
  const tokenKeyBuf = randomBytes(32);

  beforeEach(() => {
    process.env.CLM_DATA_KEY = dataKeyBuf.toString("base64");
    process.env.CLM_TOKEN_KEY = tokenKeyBuf.toString("base64");
  });

  afterEach(() => {
    if (origDataKey === undefined) {
      delete process.env.CLM_DATA_KEY;
    } else {
      process.env.CLM_DATA_KEY = origDataKey;
    }
    if (origTokenKey === undefined) {
      delete process.env.CLM_TOKEN_KEY;
    } else {
      process.env.CLM_TOKEN_KEY = origTokenKey;
    }
  });

  function makePairingTokenRow(id: number, rawToken: string) {
    return {
      id,
      tokenHash: hashBridgePairingToken(rawToken, tokenKeyBuf),
      hallUid: "hall_alpha",
      hallName: "Alpha Kingdom Hall",
      hostPeerId: "host-alpha",
      createdByUserId: 1,
      expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      consumedAt: null,
      revokedAt: null,
    };
  }

  function encryptPeerSecret(peerId: string, secret: string) {
    return encryptEnvelope(
      secret,
      { purpose: BRIDGE_SECRET_PURPOSE, recordId: peerId },
      dataKeyBuf,
    );
  }

  it("rejects active same-hall partner collision with 409 without consuming token or rotating secret", async () => {
    const rawToken = "pair-token-active-partner-1234567890";
    const originalSecret = "original-partner-a-secret-value";
    const { db, tables } = createBridgeMockDb({
      hall_bridge_pairing_tokens: [makePairingTokenRow(1, rawToken)],
      hall_bridge_peers: [
        {
          id: 10,
          peerId: "existing-partner-a",
          hallUid: "hall_alpha",
          hallName: "Alpha Kingdom Hall",
          displayName: "Existing Partner A",
          role: "partner",
          platform: "wordpress",
          baseUrl: null,
          secretEncrypted: encryptPeerSecret("existing-partner-a", originalSecret),
          revokedAt: null,
        },
      ],
    });

    const res = await pairCompletePOST(
      makePairRequest({
        token: rawToken,
        partnerPeerId: "existing-partner-a",
        partnerName: "Marker Peer A",
      }),
      { db, user: null } as unknown as RouteCtx,
    );

    expect(res.status).toBe(409);
    expect(parseResponseBody(res).error).toBe("clm_bridge_peer_conflict");
    expect(tables.hall_bridge_pairing_tokens[0]?.consumedAt).toBeNull();
    expect(tables.hall_bridge_peers[0]?.displayName).toBe("Existing Partner A");

    const snap = await callSnapshot(
      db,
      "existing-partner-a",
      originalSecret,
      "nonce-active-a-12345678",
    );
    expect(snap.status).toBe(200);
  });

  it("rejects host peer collisions (existing host row, missing host row, and revoked host row) with 409", async () => {
    const tokenWithHostRow = "pair-token-host-collision-1234567890";
    const tokenWithoutHostRow = "pair-token-host-missing-123456789012";
    const tokenRevokedHost = "pair-token-host-revoked-123456789012";
    const hostSecret = "original-host-alpha-secret";

    const { db, tables } = createBridgeMockDb({
      hall_bridge_pairing_tokens: [
        makePairingTokenRow(1, tokenWithHostRow),
        makePairingTokenRow(2, tokenRevokedHost),
      ],
      hall_bridge_peers: [
        {
          id: 20,
          peerId: "host-alpha",
          hallUid: "hall_alpha",
          hallName: "Alpha Kingdom Hall",
          displayName: "Host Alpha",
          role: "host",
          platform: "spacefast",
          baseUrl: null,
          secretEncrypted: encryptPeerSecret("host-alpha", hostSecret),
          revokedAt: null,
        },
        {
          id: 21,
          peerId: "legacy-host-alpha",
          hallUid: "hall_alpha",
          hallName: "Alpha Kingdom Hall",
          displayName: "Legacy Host Alpha",
          role: "host",
          platform: "spacefast",
          baseUrl: null,
          secretEncrypted: encryptPeerSecret("legacy-host-alpha", "legacy-secret"),
          revokedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    });

    // 1. Existing host peer matching tokenRow.hostPeerId
    const resExistingHost = await pairCompletePOST(
      makePairRequest({
        token: tokenWithHostRow,
        partnerPeerId: "host-alpha",
        partnerName: "Marker Host Override",
      }),
      { db, user: null } as unknown as RouteCtx,
    );
    expect(resExistingHost.status).toBe(409);
    expect(parseResponseBody(resExistingHost).error).toBe("clm_bridge_peer_conflict");
    expect(tables.hall_bridge_pairing_tokens[0]?.consumedAt).toBeNull();
    expect(tables.hall_bridge_peers[0]?.role).toBe("host");

    // 2. Existing revoked peer with role === "host" (even with different peerId from tokenRow.hostPeerId)
    const resRevokedHost = await pairCompletePOST(
      makePairRequest({
        token: tokenRevokedHost,
        partnerPeerId: "legacy-host-alpha",
        partnerName: "Marker Legacy Host Override",
      }),
      { db, user: null } as unknown as RouteCtx,
    );
    expect(resRevokedHost.status).toBe(409);
    expect(parseResponseBody(resRevokedHost).error).toBe("clm_bridge_peer_conflict");
    expect(tables.hall_bridge_pairing_tokens[1]?.consumedAt).toBeNull();
    expect(tables.hall_bridge_peers[1]?.role).toBe("host");

    // 3. No host row exists in hall_bridge_peers yet, but partnerPeerId === tokenRow.hostPeerId
    const { db: dbNoHostRow, tables: tablesNoHostRow } = createBridgeMockDb({
      hall_bridge_pairing_tokens: [makePairingTokenRow(3, tokenWithoutHostRow)],
      hall_bridge_peers: [],
    });
    const resMissingHost = await pairCompletePOST(
      makePairRequest({
        token: tokenWithoutHostRow,
        partnerPeerId: "host-alpha",
        partnerName: "Sneaky Partner",
      }),
      { db: dbNoHostRow, user: null } as unknown as RouteCtx,
    );
    expect(resMissingHost.status).toBe(409);
    expect(parseResponseBody(resMissingHost).error).toBe("clm_bridge_peer_conflict");
    expect(tablesNoHostRow.hall_bridge_pairing_tokens[0]?.consumedAt).toBeNull();
    expect(tablesNoHostRow.hall_bridge_peers).toHaveLength(0);
  });

  it("rejects cross-hall peer collisions (active or revoked) with 409 and preserves hallUid", async () => {
    const rawTokenActive = "pair-token-cross-hall-active-1234567";
    const rawTokenRevoked = "pair-token-cross-hall-revoked-123456";
    const { db, tables } = createBridgeMockDb({
      hall_bridge_pairing_tokens: [
        makePairingTokenRow(1, rawTokenActive),
        makePairingTokenRow(2, rawTokenRevoked),
      ],
      hall_bridge_peers: [
        {
          id: 30,
          peerId: "cross-hall-peer",
          hallUid: "hall_beta",
          hallName: "Beta Kingdom Hall",
          displayName: "Cross Hall Peer",
          role: "partner",
          platform: "wordpress",
          baseUrl: null,
          secretEncrypted: encryptPeerSecret("cross-hall-peer", "beta-secret"),
          revokedAt: null,
        },
        {
          id: 31,
          peerId: "cross-hall-revoked",
          hallUid: "hall_beta",
          hallName: "Beta Kingdom Hall",
          displayName: "Cross Hall Revoked",
          role: "partner",
          platform: "wordpress",
          baseUrl: null,
          secretEncrypted: encryptPeerSecret("cross-hall-revoked", "beta-revoked-secret"),
          revokedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    });

    const resActive = await pairCompletePOST(
      makePairRequest({
        token: rawTokenActive,
        partnerPeerId: "cross-hall-peer",
        partnerName: "Marker Cross Hall",
      }),
      { db, user: null } as unknown as RouteCtx,
    );
    expect(resActive.status).toBe(409);
    expect(parseResponseBody(resActive).error).toBe("clm_bridge_peer_conflict");
    expect(tables.hall_bridge_pairing_tokens[0]?.consumedAt).toBeNull();
    expect(tables.hall_bridge_peers[0]?.hallUid).toBe("hall_beta");

    const resRevoked = await pairCompletePOST(
      makePairRequest({
        token: rawTokenRevoked,
        partnerPeerId: "cross-hall-revoked",
        partnerName: "Marker Cross Hall Revoked",
      }),
      { db, user: null } as unknown as RouteCtx,
    );
    expect(resRevoked.status).toBe(409);
    expect(parseResponseBody(resRevoked).error).toBe("clm_bridge_peer_conflict");
    expect(tables.hall_bridge_pairing_tokens[1]?.consumedAt).toBeNull();
    expect(tables.hall_bridge_peers[1]?.hallUid).toBe("hall_beta");
  });

  it("allows pairing a new partnerPeerId (including retrying with the same token after a 409) and re-pairing a revoked same-hall partner", async () => {
    const rawTokenNew = "pair-token-new-partner-1234567890123";
    const rawTokenRepair = "pair-token-revoked-same-hall-1234567";
    const { db, tables } = createBridgeMockDb({
      hall_bridge_pairing_tokens: [
        makePairingTokenRow(1, rawTokenNew),
        makePairingTokenRow(2, rawTokenRepair),
      ],
      hall_bridge_peers: [
        {
          id: 40,
          peerId: "active-partner",
          hallUid: "hall_alpha",
          hallName: "Alpha Kingdom Hall",
          displayName: "Active Partner",
          role: "partner",
          platform: "wordpress",
          baseUrl: null,
          secretEncrypted: encryptPeerSecret("active-partner", "active-secret"),
          revokedAt: null,
        },
        {
          id: 41,
          peerId: "revoked-partner",
          hallUid: "hall_alpha",
          hallName: "Alpha Kingdom Hall",
          displayName: "Old Revoked Name",
          role: "partner",
          platform: "wordpress",
          baseUrl: null,
          secretEncrypted: encryptPeerSecret("revoked-partner", "old-revoked-secret"),
          revokedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    });

    // First attempt collides -> 409 and does NOT burn token
    const resConflict = await pairCompletePOST(
      makePairRequest({
        token: rawTokenNew,
        partnerPeerId: "active-partner",
        partnerName: "Typo Peer",
      }),
      { db, user: null } as unknown as RouteCtx,
    );
    expect(resConflict.status).toBe(409);
    expect(tables.hall_bridge_pairing_tokens[0]?.consumedAt).toBeNull();

    // Retry with same token and unused partnerPeerId -> 200
    const resNew = await pairCompletePOST(
      makePairRequest({
        token: rawTokenNew,
        partnerPeerId: "brand-new-partner",
        partnerName: "Brand New Partner",
      }),
      { db, user: null } as unknown as RouteCtx,
    );
    expect(resNew.status).toBe(200);
    const newBody = parseResponseBody(resNew) as {
      peer: { peerId: string };
      bridgeSecret: string;
    };
    expect(newBody.peer.peerId).toBe("brand-new-partner");
    expect(tables.hall_bridge_pairing_tokens[0]?.consumedAt).toBeTruthy();

    const snapNew = await callSnapshot(
      db,
      "brand-new-partner",
      newBody.bridgeSecret,
      "nonce-new-partner-123456",
    );
    expect(snapNew.status).toBe(200);

    // Re-pairing a revoked same-hall partner -> 200
    const resRepair = await pairCompletePOST(
      makePairRequest({
        token: rawTokenRepair,
        partnerPeerId: "revoked-partner",
        partnerName: "Re-paired Partner",
      }),
      { db, user: null } as unknown as RouteCtx,
    );
    expect(resRepair.status).toBe(200);
    const repairBody = parseResponseBody(resRepair) as {
      peer: { peerId: string };
      bridgeSecret: string;
    };
    expect(repairBody.peer.peerId).toBe("revoked-partner");
    expect(tables.hall_bridge_pairing_tokens[1]?.consumedAt).toBeTruthy();
    expect(tables.hall_bridge_peers[1]?.revokedAt).toBeNull();
    expect(tables.hall_bridge_peers[1]?.displayName).toBe("Re-paired Partner");

    const snapRepair = await callSnapshot(
      db,
      "revoked-partner",
      repairBody.bridgeSecret,
      "nonce-repair-1234567890",
    );
    expect(snapRepair.status).toBe(200);
  });
});

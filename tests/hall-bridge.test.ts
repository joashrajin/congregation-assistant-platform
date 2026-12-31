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
  sanitizeChecklistState,
  signBridgeRequest,
  verifyBridgeSignature,
} from "../sp/lib/hall-bridge";
import { POST as postBridgeChecklist } from "../sp/app/clm-hall-bridge/v1/maintenance/assignments/[id]/checklist/route";
import { POST as postBridgeComplete } from "../sp/app/clm-hall-bridge/v1/maintenance/assignments/[id]/complete/route";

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

function parseResponseJson(res: RouteResponse): Record<string, unknown> {
  if ("body" in res && typeof res.body === "string") {
    return JSON.parse(res.body) as Record<string, unknown>;
  }
  throw new Error("Expected RouteResponse with string body");
}

function createBridgeRouteDb(seed: {
  hall_bridge_peers: MockRow[];
  hall_bridge_assignments: MockRow[];
}) {
  const tables: Record<string, MockRow[]> = {
    hall_bridge_peers: seed.hall_bridge_peers.map((r) => ({ ...r })),
    hall_bridge_nonces: [],
    hall_bridge_assignments: seed.hall_bridge_assignments.map((r) => ({ ...r })),
  };
  let nextId = 1000;

  function makeTable(name: string) {
    return {
      list: async (opts?: { where?: Record<string, unknown>; limit?: number }) => {
        let rows = (tables[name] ?? []).filter((row) => {
          if (!opts?.where) return true;
          return Object.entries(opts.where).every(([k, v]) => row[k] === v);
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

  const db = {
    system: {
      hall_bridge_peers: makeTable("hall_bridge_peers"),
      hall_bridge_nonces: makeTable("hall_bridge_nonces"),
      hall_bridge_assignments: makeTable("hall_bridge_assignments"),
    },
  } as unknown as RouteCtx["db"];

  return { db, tables };
}

describe("clm-hall-bridge/v1 maintenance assignment authorization & closed-state guards", () => {
  const prevDataKey = process.env.CLM_DATA_KEY;
  const prevTokenKey = process.env.CLM_TOKEN_KEY;
  let dataKeyBuf: Buffer;
  let nonceCounter = 0;

  const peerSecrets: Record<string, string> = {
    "host-mhill": "secret-host-mhill-0000000000000001",
    "partner-a": "secret-partner-a-0000000000000002",
    "partner-b": "secret-partner-b-0000000000000003",
  };

  function makeSignedRequest(
    peerId: string,
    assignmentId: string,
    action: "checklist" | "complete",
    payload: Record<string, unknown>,
  ): RouteRequest {
    const body = JSON.stringify(payload);
    const routePath = `/clm-hall-bridge/v1/maintenance/assignments/${assignmentId}/${action}`;
    const timestamp = String(Math.floor(Date.now() / 1000));
    nonceCounter += 1;
    const nonce = `nonce-${peerId}-${nonceCounter}-${randomBytes(8).toString("hex")}`;
    const secret = peerSecrets[peerId] ?? "";
    const signature = signBridgeRequest(secret, "POST", routePath, timestamp, nonce, body);
    return {
      method: "POST",
      params: { id: assignmentId },
      headers: {
        "x-clm-bridge-version": String(BRIDGE_VERSION),
        "x-clm-bridge-peer": peerId,
        "x-clm-bridge-timestamp": timestamp,
        "x-clm-bridge-nonce": nonce,
        "x-clm-bridge-signature": signature,
      },
      query: new URLSearchParams(),
      body,
    } as unknown as RouteRequest;
  }

  function makeSeededDb() {
    const hallUid = "hall_mhill_001";
    const peers: MockRow[] = [
      {
        id: 1,
        peerId: "host-mhill",
        hallUid,
        hallName: "Mhill Kingdom Hall",
        displayName: "Mhill",
        role: "host",
        platform: "spacefast",
        secretEncrypted: encryptEnvelope(
          peerSecrets["host-mhill"]!,
          { purpose: BRIDGE_SECRET_PURPOSE, recordId: "host-mhill" },
          dataKeyBuf,
        ),
        revokedAt: null,
      },
      {
        id: 2,
        peerId: "partner-a",
        hallUid,
        hallName: "Mhill Kingdom Hall",
        displayName: "Partner A",
        role: "partner",
        platform: "spacefast",
        secretEncrypted: encryptEnvelope(
          peerSecrets["partner-a"]!,
          { purpose: BRIDGE_SECRET_PURPOSE, recordId: "partner-a" },
          dataKeyBuf,
        ),
        revokedAt: null,
      },
      {
        id: 3,
        peerId: "partner-b",
        hallUid,
        hallName: "Mhill Kingdom Hall",
        displayName: "Partner B",
        role: "partner",
        platform: "spacefast",
        secretEncrypted: encryptEnvelope(
          peerSecrets["partner-b"]!,
          { purpose: BRIDGE_SECRET_PURPOSE, recordId: "partner-b" },
          dataKeyBuf,
        ),
        revokedAt: null,
      },
    ];

    const baseAssignment = {
      hallUid,
      bridgeCardId: "card-el-1",
      code: "TIC-EL-1",
      scheduledMonth: "2026-05",
      dueDate: "2026-05-31",
      previousHolderPeerId: null,
      checklistStateJson: "{}",
      completedDate: null,
      durationMinutes: null,
      volunteerCount: null,
      repairNotes: "",
      completedAtIso: null,
      recordedAtIso: null,
      rowVersion: 1,
      updatedAtIso: "2026-05-01T00:00:00.000Z",
    };

    const assignments: MockRow[] = [
      {
        ...baseAssignment,
        id: 101,
        bridgeAssignmentId: "asgn-a-assigned",
        holderPeerId: "partner-a",
        status: "assigned",
      },
      {
        ...baseAssignment,
        id: 102,
        bridgeAssignmentId: "asgn-a-recorded",
        holderPeerId: "partner-a",
        status: "recorded",
        completedDate: "2026-05-02",
        repairNotes: "Original recorded notes",
        completedAtIso: "2026-05-02T12:00:00.000Z",
        recordedAtIso: "2026-05-03T09:00:00.000Z",
        rowVersion: 3,
      },
      {
        ...baseAssignment,
        id: 103,
        bridgeAssignmentId: "asgn-a-cancelled",
        holderPeerId: "partner-a",
        status: "cancelled",
        rowVersion: 2,
      },
      {
        ...baseAssignment,
        id: 104,
        bridgeAssignmentId: "asgn-reassigned",
        holderPeerId: "partner-b",
        previousHolderPeerId: "partner-a",
        status: "assigned",
        rowVersion: 2,
      },
      {
        ...baseAssignment,
        id: 105,
        bridgeAssignmentId: "asgn-a-completed",
        holderPeerId: "partner-a",
        status: "completed",
        completedDate: "2026-05-05",
        repairNotes: "Initial completion notes",
        completedAtIso: "2026-05-05T10:00:00.000Z",
        rowVersion: 2,
      },
    ];

    return createBridgeRouteDb({
      hall_bridge_peers: peers,
      hall_bridge_assignments: assignments,
    });
  }

  beforeEach(() => {
    dataKeyBuf = randomBytes(32);
    const tokenKeyBuf = randomBytes(32);
    process.env.CLM_DATA_KEY = dataKeyBuf.toString("base64");
    process.env.CLM_TOKEN_KEY = tokenKeyBuf.toString("base64");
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

  it("rejects non-holder partners with HTTP 403 on both /checklist and /complete without mutating DB", async () => {
    const { db, tables } = makeSeededDb();
    const snapshotBefore = JSON.stringify(tables.hall_bridge_assignments);

    const resChecklistRecorded = await postBridgeChecklist(
      makeSignedRequest("partner-b", "asgn-a-recorded", "checklist", {
        itemId: "item-1",
        status: "done",
      }),
      { db } as RouteCtx,
    );
    expect(resChecklistRecorded.status).toBe(403);
    expect(parseResponseJson(resChecklistRecorded)).toMatchObject({
      error: "clm_bridge_forbidden",
    });

    const resChecklistAssigned = await postBridgeChecklist(
      makeSignedRequest("partner-b", "asgn-a-assigned", "checklist", {
        itemId: "item-2",
        status: "done",
      }),
      { db } as RouteCtx,
    );
    expect(resChecklistAssigned.status).toBe(403);
    expect(parseResponseJson(resChecklistAssigned)).toMatchObject({
      error: "clm_bridge_forbidden",
    });

    const resCompleteRecorded = await postBridgeComplete(
      makeSignedRequest("partner-b", "asgn-a-recorded", "complete", {
        completedDate: "2026-05-10",
        repairNotes: "MARKER-OVERWRITE",
      }),
      { db } as RouteCtx,
    );
    expect(resCompleteRecorded.status).toBe(403);
    expect(parseResponseJson(resCompleteRecorded)).toMatchObject({
      error: "clm_bridge_forbidden",
    });

    const resCompleteAssigned = await postBridgeComplete(
      makeSignedRequest("partner-b", "asgn-a-assigned", "complete", {
        completedDate: "2026-05-10",
        repairNotes: "UNAUTHORIZED-COMPLETE",
      }),
      { db } as RouteCtx,
    );
    expect(resCompleteAssigned.status).toBe(403);
    expect(parseResponseJson(resCompleteAssigned)).toMatchObject({
      error: "clm_bridge_forbidden",
    });

    expect(JSON.stringify(tables.hall_bridge_assignments)).toBe(snapshotBefore);
  });

  it("rejects previousHolderPeerId with HTTP 403 after assignment reassignment", async () => {
    const { db, tables } = makeSeededDb();
    const snapshotBefore = JSON.stringify(tables.hall_bridge_assignments);

    const resChecklist = await postBridgeChecklist(
      makeSignedRequest("partner-a", "asgn-reassigned", "checklist", {
        itemId: "item-1",
        status: "done",
      }),
      { db } as RouteCtx,
    );
    expect(resChecklist.status).toBe(403);
    expect(parseResponseJson(resChecklist)).toMatchObject({
      error: "clm_bridge_forbidden",
    });

    const resComplete = await postBridgeComplete(
      makeSignedRequest("partner-a", "asgn-reassigned", "complete", {
        completedDate: "2026-05-12",
      }),
      { db } as RouteCtx,
    );
    expect(resComplete.status).toBe(403);
    expect(parseResponseJson(resComplete)).toMatchObject({
      error: "clm_bridge_forbidden",
    });

    expect(JSON.stringify(tables.hall_bridge_assignments)).toBe(snapshotBefore);
  });

  it("rejects mutations to recorded and cancelled assignments with HTTP 409 and authoritative current row", async () => {
    const { db, tables } = makeSeededDb();
    const snapshotBefore = JSON.stringify(tables.hall_bridge_assignments);

    // Holder on cancelled assignment via /complete
    const resHolderCancelledComplete = await postBridgeComplete(
      makeSignedRequest("partner-a", "asgn-a-cancelled", "complete", {
        completedDate: "2026-05-11",
        repairNotes: "MARKER-REOPEN-CANCELLED",
      }),
      { db } as RouteCtx,
    );
    expect(resHolderCancelledComplete.status).toBe(409);
    const body1 = parseResponseJson(resHolderCancelledComplete);
    expect(body1.error).toBe("bridge_assignment_closed");
    expect(body1.current).toMatchObject({
      bridgeAssignmentId: "asgn-a-cancelled",
      status: "cancelled",
      rowVersion: 2,
    });

    // Holder on recorded assignment via /checklist
    const resHolderRecordedChecklist = await postBridgeChecklist(
      makeSignedRequest("partner-a", "asgn-a-recorded", "checklist", {
        itemId: "item-1",
        status: "done",
      }),
      { db } as RouteCtx,
    );
    expect(resHolderRecordedChecklist.status).toBe(409);
    const body2 = parseResponseJson(resHolderRecordedChecklist);
    expect(body2.error).toBe("bridge_assignment_closed");
    expect(body2.current).toMatchObject({
      bridgeAssignmentId: "asgn-a-recorded",
      status: "recorded",
      rowVersion: 3,
    });

    // Host on recorded assignment via /complete
    const resHostRecordedComplete = await postBridgeComplete(
      makeSignedRequest("host-mhill", "asgn-a-recorded", "complete", {
        completedDate: "2026-05-15",
        repairNotes: "HOST-REOPEN",
      }),
      { db } as RouteCtx,
    );
    expect(resHostRecordedComplete.status).toBe(409);
    expect(parseResponseJson(resHostRecordedComplete)).toMatchObject({
      error: "bridge_assignment_closed",
      current: { bridgeAssignmentId: "asgn-a-recorded", status: "recorded" },
    });

    // Host on cancelled assignment via /checklist
    const resHostCancelledChecklist = await postBridgeChecklist(
      makeSignedRequest("host-mhill", "asgn-a-cancelled", "checklist", {
        itemId: "item-1",
        status: "na",
      }),
      { db } as RouteCtx,
    );
    expect(resHostCancelledChecklist.status).toBe(409);
    expect(parseResponseJson(resHostCancelledChecklist)).toMatchObject({
      error: "bridge_assignment_closed",
      current: { bridgeAssignmentId: "asgn-a-cancelled", status: "cancelled" },
    });

    expect(JSON.stringify(tables.hall_bridge_assignments)).toBe(snapshotBefore);
  });

  it("allows the active holder on open assignments and idempotent retries on completed assignments", async () => {
    const { db } = makeSeededDb();

    const resChecklist = await postBridgeChecklist(
      makeSignedRequest("partner-a", "asgn-a-assigned", "checklist", {
        itemId: "item-1",
        status: "done",
        updatedAt: "2026-05-04T10:00:00.000Z",
      }),
      { db } as RouteCtx,
    );
    expect(resChecklist.status).toBe(200);
    expect(parseResponseJson(resChecklist)).toMatchObject({
      changed: true,
      assignment: {
        bridgeAssignmentId: "asgn-a-assigned",
        status: "in_progress",
        rowVersion: 2,
      },
    });

    const resComplete = await postBridgeComplete(
      makeSignedRequest("partner-a", "asgn-a-assigned", "complete", {
        completedDate: "2026-05-06",
        durationMinutes: 45,
        volunteerCount: 3,
        repairNotes: "Completed inspection",
      }),
      { db } as RouteCtx,
    );
    expect(resComplete.status).toBe(200);
    expect(parseResponseJson(resComplete)).toMatchObject({
      assignment: {
        bridgeAssignmentId: "asgn-a-assigned",
        status: "completed",
        completedDate: "2026-05-06",
        rowVersion: 3,
      },
    });

    // Idempotent retry on already-completed assignment before it is recorded
    const resRetryComplete = await postBridgeComplete(
      makeSignedRequest("partner-a", "asgn-a-completed", "complete", {
        completedDate: "2026-05-05",
        repairNotes: "Updated notes before recording",
      }),
      { db } as RouteCtx,
    );
    expect(resRetryComplete.status).toBe(200);
    expect(parseResponseJson(resRetryComplete)).toMatchObject({
      assignment: {
        bridgeAssignmentId: "asgn-a-completed",
        status: "completed",
        repairNotes: "Updated notes before recording",
        rowVersion: 3,
      },
    });
  });

  it("allows the hall host to mutate open assignments held by a partner peer", async () => {
    const { db } = makeSeededDb();

    const resChecklist = await postBridgeChecklist(
      makeSignedRequest("host-mhill", "asgn-a-assigned", "checklist", {
        itemId: "item-host",
        status: "na",
        updatedAt: "2026-05-04T11:00:00.000Z",
      }),
      { db } as RouteCtx,
    );
    expect(resChecklist.status).toBe(200);
    expect(parseResponseJson(resChecklist)).toMatchObject({
      changed: true,
      assignment: {
        bridgeAssignmentId: "asgn-a-assigned",
        status: "in_progress",
        rowVersion: 2,
      },
    });

    const resComplete = await postBridgeComplete(
      makeSignedRequest("host-mhill", "asgn-a-assigned", "complete", {
        completedDate: "2026-05-07",
        repairNotes: "Completed on behalf of partner",
      }),
      { db } as RouteCtx,
    );
    expect(resComplete.status).toBe(200);
    expect(parseResponseJson(resComplete)).toMatchObject({
      assignment: {
        bridgeAssignmentId: "asgn-a-assigned",
        status: "completed",
        completedDate: "2026-05-07",
        rowVersion: 3,
      },
    });
  });
});

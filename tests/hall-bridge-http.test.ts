import { randomBytes } from "node:crypto";
import type { Db, RouteRequest, RouteResponse } from "spacepress/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptEnvelope } from "../sp/lib/crypto";
import {
  BRIDGE_PROTOCOL,
  BRIDGE_SECRET_PURPOSE,
  BRIDGE_VERSION,
  buildBridgePathAndQuery,
  signBridgeRequest,
} from "../sp/lib/hall-bridge";
import {
  authenticateBridgeRoute,
  loadAssignmentForMutation,
  loadBridgeCollections,
  parseAssignmentMutationRequest,
  type BridgeAssignmentRow,
} from "../sp/lib/hall-bridge-http";
import { GET as changesGet } from "../sp/app/clm-hall-bridge/v1/changes/route";
import { POST as checklistPost } from "../sp/app/clm-hall-bridge/v1/maintenance/assignments/[id]/checklist/route";
import { POST as completePost } from "../sp/app/clm-hall-bridge/v1/maintenance/assignments/[id]/complete/route";
import { GET as snapshotGet } from "../sp/app/clm-hall-bridge/v1/snapshot/route";

const TEST_DATA_KEY = randomBytes(32);
const TEST_TOKEN_KEY = randomBytes(32);
const TEST_SHARED_SECRET = "shared-bridge-secret-for-unit-tests";
const TEST_HALL_UID = "hall_test_001";
const TEST_PEER_ID = "peer-north";

function parseBody(res: RouteResponse): { status: number; json: Record<string, unknown> } {
  if (!("body" in res) || typeof res.body !== "string") {
    throw new Error("Expected JSON RouteResponse");
  }
  return {
    status: res.status ?? 200,
    json: JSON.parse(res.body) as Record<string, unknown>,
  };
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
    const nonce = `nonce-${randomBytes(12).toString("hex")}`;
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

function makeMockDb(overrides?: {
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

describe("sp/lib/hall-bridge-http", () => {
  const origDataKey = process.env.CLM_DATA_KEY;
  const origTokenKey = process.env.CLM_TOKEN_KEY;

  beforeEach(() => {
    process.env.CLM_DATA_KEY = `hex:${TEST_DATA_KEY.toString("hex")}`;
    process.env.CLM_TOKEN_KEY = `hex:${TEST_TOKEN_KEY.toString("hex")}`;
  });

  afterEach(() => {
    if (origDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = origDataKey;
    if (origTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = origTokenKey;
  });

  describe("authenticateBridgeRoute", () => {
    it("forwards 503 when bridge keys are unconfigured", async () => {
      delete process.env.CLM_DATA_KEY;
      const { db } = makeMockDb();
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
      const { db } = makeMockDb();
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
      const { db, spies } = makeMockDb();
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
      const { db } = makeMockDb();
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
      const { db } = makeMockDb();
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
      const { db } = makeMockDb();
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
      const { db } = makeMockDb();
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
      const { db } = makeMockDb({ assignments: [] });
      const loaded = await loadAssignmentForMutation(db, TEST_HALL_UID, "asg_missing", 0);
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
      const { db } = makeMockDb({
        assignments: [makeAssignmentRow({ hallUid: "hall_other_999" })],
      });
      const loaded = await loadAssignmentForMutation(db, TEST_HALL_UID, "asg_2026_12_01", 0);
      expect(loaded.ok).toBe(false);
      if (!loaded.ok) {
        const res = parseBody(loaded.error);
        expect(res.status).toBe(404);
        expect(res.json.error).toBe("not_found");
      }
    });

    it("returns 409 bridge_version_conflict with expectedVersion, currentVersion, and current", async () => {
      const row = makeAssignmentRow({ rowVersion: 5 });
      const { db } = makeMockDb({ assignments: [row] });
      const loaded = await loadAssignmentForMutation(db, TEST_HALL_UID, row.bridgeAssignmentId, 3);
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
      const { db } = makeMockDb({ assignments: [row] });
      const loaded = await loadAssignmentForMutation(db, TEST_HALL_UID, row.bridgeAssignmentId, 5);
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
      const { db, spies } = makeMockDb({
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

    it("filters rows by since and preserves since as watermark when no rows match", async () => {
      const { db, spies } = makeMockDb({
        duties: sampleDuties,
        cards: sampleCards,
        assignments: sampleAssignments,
      });

      const partial = await loadBridgeCollections(db, TEST_HALL_UID, {
        since: "2026-12-15T09:00:00Z",
      });
      expect(spies.dutyList).toHaveBeenCalledWith({
        where: { hallUid: TEST_HALL_UID },
        limit: 500,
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
      const { db: emptyDb, spies: emptySpies } = makeMockDb({ assignments: [] });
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
      const { db, spies } = makeMockDb({ assignments: [row] });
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
      const { db: emptyDb, spies: emptySpies } = makeMockDb({ assignments: [] });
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
      const { db, spies } = makeMockDb({ assignments: [row] });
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
      const { db } = makeMockDb({ assignments: [row] });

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

import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encryptEnvelope } from "../sp/lib/crypto";
import { BRIDGE_SECRET_PURPOSE } from "../sp/lib/hall-bridge";
import { buildSignedBridgeHeaders } from "../sp/lib/hall-bridge-push";
import { POST as postSyncPush } from "../sp/app/clm-hall-bridge/v1/sync/push/route";

type Row = Record<string, unknown> & { id: number };

interface ListOpts {
  where?: Record<string, unknown>;
  limit?: number;
}

function matchesWhere(row: Row, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    if (cond !== null && typeof cond === "object" && !Array.isArray(cond)) {
      const ops = cond as Record<string, unknown>;
      if (Array.isArray(ops.in)) {
        if (!ops.in.includes(row[key])) return false;
      } else if ("eq" in ops) {
        if (row[key] !== ops.eq) return false;
      }
    } else if (row[key] !== cond) {
      return false;
    }
  }
  return true;
}

function createMockBridgeDb(seed?: Partial<Record<string, Row[]>>) {
  const tables: Record<string, Row[]> = {
    hall_bridge_peers: [...(seed?.hall_bridge_peers ?? [])],
    hall_bridge_nonces: [...(seed?.hall_bridge_nonces ?? [])],
    hall_bridge_duties: [...(seed?.hall_bridge_duties ?? [])],
    hall_bridge_cards: [...(seed?.hall_bridge_cards ?? [])],
    hall_bridge_assignments: [...(seed?.hall_bridge_assignments ?? [])],
  };
  let nextId = 1000;

  function makeTable(name: string) {
    return {
      list: async (opts?: ListOpts) => {
        let rows = (tables[name] ?? []).filter((r) => matchesWhere(r, opts?.where));
        if (opts?.limit !== undefined) {
          rows = rows.slice(0, opts.limit);
        }
        return rows.map((r) => ({ ...r }));
      },
      get: async (id: number) => {
        const found = (tables[name] ?? []).find((r) => r.id === id);
        return found ? { ...found } : null;
      },
      create: async (data: Record<string, unknown>) => {
        const row: Row = { id: ++nextId, ...data };
        if (!tables[name]) tables[name] = [];
        tables[name].push(row);
        return { ...row };
      },
      update: async (id: number, patch: Record<string, unknown>) => {
        const list = tables[name] ?? [];
        const idx = list.findIndex((r) => r.id === id);
        if (idx === -1) throw new Error(`Missing row ${id} in ${name}`);
        const cleanPatch: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(patch)) {
          if (v !== undefined) cleanPatch[k] = v;
        }
        const next: Row = { ...list[idx], ...cleanPatch, id };
        list[idx] = next;
        return { ...next };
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
    tables,
  };
}

const DATA_KEY_BUF = randomBytes(32);
const TOKEN_KEY_BUF = randomBytes(32);
const HOST_SECRET = "host-shared-secret-0123456789abcdef";
const PARTNER_SECRET = "partner-shared-secret-0123456789abcd";
const OTHER_HALL_HOST_SECRET = "other-hall-host-secret-0123456789abc";

function makePeerRow(params: {
  id: number;
  peerId: string;
  hallUid: string;
  role: "host" | "partner";
  secret: string;
}): Row {
  return {
    id: params.id,
    peerId: params.peerId,
    hallUid: params.hallUid,
    hallName: params.hallUid === "hall-alpha" ? "Alpha Kingdom Hall" : "Beta Kingdom Hall",
    displayName: params.peerId,
    role: params.role,
    platform: "spacefast",
    baseUrl: `https://${params.peerId}.example.org/clm-hall-bridge/v1`,
    secretEncrypted: encryptEnvelope(
      params.secret,
      { purpose: BRIDGE_SECRET_PURPOSE, recordId: params.peerId },
      DATA_KEY_BUF,
    ),
    lastWatermark: null,
    lastSyncAt: null,
    revokedAt: null,
  };
}

function seedFixtureDb() {
  return createMockBridgeDb({
    hall_bridge_peers: [
      makePeerRow({
        id: 1,
        peerId: "host-a",
        hallUid: "hall-alpha",
        role: "host",
        secret: HOST_SECRET,
      }),
      makePeerRow({
        id: 2,
        peerId: "partner-b",
        hallUid: "hall-alpha",
        role: "partner",
        secret: PARTNER_SECRET,
      }),
      makePeerRow({
        id: 3,
        peerId: "host-beta",
        hallUid: "hall-beta",
        role: "host",
        secret: OTHER_HALL_HOST_SECRET,
      }),
    ],
    hall_bridge_duties: [
      {
        id: 10,
        dutyKey: "2026-05-04:cleaning",
        hallUid: "hall-alpha",
        weekStart: "2026-05-04",
        duty: "cleaning",
        holderPeerId: "host-a",
        localGroupLabel: null,
        rowVersion: 1,
        updatedAtIso: "2026-05-01T00:00:00.000Z",
      },
    ],
    hall_bridge_cards: [
      {
        id: 20,
        bridgeCardId: "card-1",
        hallUid: "hall-alpha",
        code: "TIC-RF-1",
        title: "Roof Check",
        category: "exterior",
        frequencyMonths: 12,
        scheduledMonthsJson: "[5]",
        isHighRisk: false,
        defaultHolderPeerId: "host-a",
        remindersJson: "[]",
        checklistJson: "[]",
        active: true,
        sortOrder: 1,
        rowVersion: 1,
        updatedAtIso: "2026-05-01T00:00:00.000Z",
      },
    ],
    hall_bridge_assignments: [
      {
        id: 30,
        bridgeAssignmentId: "asgn-1",
        hallUid: "hall-alpha",
        bridgeCardId: "card-1",
        code: "TIC-RF-1",
        scheduledMonth: "2026-05",
        dueDate: "2026-05-20",
        holderPeerId: "host-a",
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
        updatedAtIso: "2026-05-01T00:00:00.000Z",
      },
      {
        id: 31,
        bridgeAssignmentId: "asgn-partner",
        hallUid: "hall-alpha",
        bridgeCardId: "card-1",
        code: "TIC-RF-1",
        scheduledMonth: "2026-05",
        dueDate: "2026-05-25",
        holderPeerId: "partner-b",
        previousHolderPeerId: "host-a",
        status: "assigned",
        checklistStateJson: "{}",
        completedDate: null,
        durationMinutes: null,
        volunteerCount: null,
        repairNotes: "",
        completedAtIso: null,
        recordedAtIso: null,
        rowVersion: 2,
        updatedAtIso: "2026-05-01T00:00:00.000Z",
      },
    ],
  });
}

async function callSyncPush(params: {
  db: never;
  peerId: string;
  secret: string;
  payload: Record<string, unknown>;
}) {
  const rawBody = JSON.stringify(params.payload);
  const headers = buildSignedBridgeHeaders({
    secret: params.secret,
    peerId: params.peerId,
    method: "POST",
    pathAndQuery: "/clm-hall-bridge/v1/sync/push",
    rawBody,
  });
  const response = (await postSyncPush(
    {
      headers,
      query: new URLSearchParams(),
      body: rawBody,
      params: {},
    } as never,
    { db: params.db } as never,
  )) as { status: number; body: string };
  return {
    status: response.status,
    json: JSON.parse(response.body) as Record<string, unknown>,
  };
}

describe("POST /clm-hall-bridge/v1/sync/push authorization", () => {
  const prevDataKey = process.env.CLM_DATA_KEY;
  const prevTokenKey = process.env.CLM_TOKEN_KEY;

  beforeEach(() => {
    process.env.CLM_DATA_KEY = DATA_KEY_BUF.toString("base64");
    process.env.CLM_TOKEN_KEY = TOKEN_KEY_BUF.toString("base64");
  });

  afterEach(() => {
    if (prevDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = prevDataKey;
    if (prevTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = prevTokenKey;
  });

  it("blocks a partner from mutating host duties, cards, and host-owned assignments", async () => {
    const mock = seedFixtureDb();
    const res = await callSyncPush({
      db: mock.db,
      peerId: "partner-b",
      secret: PARTNER_SECRET,
      payload: {
        hallUid: "hall-alpha",
        hallDuties: [
          {
            weekStart: "2026-05-04",
            duty: "cleaning",
            holderPeerId: "partner-b",
            rowVersion: 2,
            updatedAt: "2026-05-02T00:00:00.000Z",
          },
        ],
        maintenanceCards: [
          {
            bridgeCardId: "card-1",
            code: "TIC-RF-1",
            title: "Roof Check",
            active: false,
            isHighRisk: false,
            defaultHolderPeerId: "partner-b",
            rowVersion: 2,
            updatedAt: "2026-05-02T00:00:00.000Z",
          },
        ],
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asgn-1",
            bridgeCardId: "card-1",
            code: "TIC-RF-1",
            scheduledMonth: "2026-05",
            holderPeerId: "partner-b",
            status: "cancelled",
            rowVersion: Number.MAX_SAFE_INTEGER,
            updatedAt: "2026-05-02T00:00:00.000Z",
          },
        ],
      },
    });

    expect(res.status).toBe(403);
    expect(res.json.error).toBe("clm_bridge_forbidden");
    expect(mock.tables.hall_bridge_duties[0]?.holderPeerId).toBe("host-a");
    expect(mock.tables.hall_bridge_duties[0]?.rowVersion).toBe(1);
    expect(mock.tables.hall_bridge_cards[0]?.active).toBe(true);
    expect(mock.tables.hall_bridge_cards[0]?.rowVersion).toBe(1);
    expect(mock.tables.hall_bridge_assignments[0]?.holderPeerId).toBe("host-a");
    expect(mock.tables.hall_bridge_assignments[0]?.status).toBe("assigned");
    expect(mock.tables.hall_bridge_assignments[0]?.rowVersion).toBe(1);
  });

  it("rejects partner pushes containing only hallDuties or only maintenanceCards", async () => {
    const mock = seedFixtureDb();

    const dutyRes = await callSyncPush({
      db: mock.db,
      peerId: "partner-b",
      secret: PARTNER_SECRET,
      payload: {
        hallUid: "hall-alpha",
        hallDuties: [
          {
            weekStart: "2026-05-04",
            duty: "cleaning",
            holderPeerId: "partner-b",
            rowVersion: 2,
            updatedAt: "2026-05-02T00:00:00.000Z",
          },
        ],
      },
    });
    expect(dutyRes.status).toBe(403);
    expect(dutyRes.json.error).toBe("clm_bridge_forbidden");

    const cardRes = await callSyncPush({
      db: mock.db,
      peerId: "partner-b",
      secret: PARTNER_SECRET,
      payload: {
        hallUid: "hall-alpha",
        maintenanceCards: [
          {
            bridgeCardId: "card-1",
            code: "TIC-RF-1",
            title: "Tampered",
            active: false,
            defaultHolderPeerId: "partner-b",
            rowVersion: 2,
            updatedAt: "2026-05-02T00:00:00.000Z",
          },
        ],
      },
    });
    expect(cardRes.status).toBe(403);
    expect(cardRes.json.error).toBe("clm_bridge_forbidden");
    expect(mock.tables.hall_bridge_duties[0]?.rowVersion).toBe(1);
    expect(mock.tables.hall_bridge_cards[0]?.rowVersion).toBe(1);
  });

  it("rejects partner creating a new assignment or updating another peer's assignment", async () => {
    const mock = seedFixtureDb();

    const createRes = await callSyncPush({
      db: mock.db,
      peerId: "partner-b",
      secret: PARTNER_SECRET,
      payload: {
        hallUid: "hall-alpha",
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asgn-new",
            bridgeCardId: "card-1",
            code: "TIC-RF-1",
            scheduledMonth: "2026-06",
            holderPeerId: "partner-b",
            status: "in_progress",
            rowVersion: 1,
            updatedAt: "2026-05-02T00:00:00.000Z",
          },
        ],
      },
    });
    expect(createRes.status).toBe(403);
    expect(createRes.json.error).toBe("clm_bridge_forbidden");
    expect(mock.tables.hall_bridge_assignments).toHaveLength(2);

    // Host reassigns asgn-partner away from partner-b before partner pushes completion
    mock.tables.hall_bridge_assignments[1]!.holderPeerId = "host-a";
    mock.tables.hall_bridge_assignments[1]!.rowVersion = 3;

    const staleReassignedRes = await callSyncPush({
      db: mock.db,
      peerId: "partner-b",
      secret: PARTNER_SECRET,
      payload: {
        hallUid: "hall-alpha",
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asgn-partner",
            bridgeCardId: "card-1",
            code: "TIC-RF-1",
            scheduledMonth: "2026-05",
            dueDate: "2026-05-25",
            holderPeerId: "partner-b",
            previousHolderPeerId: "host-a",
            status: "completed",
            rowVersion: 3,
            updatedAt: "2026-05-02T00:00:00.000Z",
          },
        ],
      },
    });
    expect(staleReassignedRes.status).toBe(403);
    expect(staleReassignedRes.json.error).toBe("clm_bridge_forbidden");
    expect(mock.tables.hall_bridge_assignments[1]?.holderPeerId).toBe("host-a");
    expect(mock.tables.hall_bridge_assignments[1]?.status).toBe("assigned");
  });

  it("rejects partner status abuse, closed-state edits, immutable field changes, and rowVersion jumps", async () => {
    const mock = seedFixtureDb();
    const baseValid = {
      bridgeAssignmentId: "asgn-partner",
      bridgeCardId: "card-1",
      code: "TIC-RF-1",
      scheduledMonth: "2026-05",
      dueDate: "2026-05-25",
      holderPeerId: "partner-b",
      previousHolderPeerId: "host-a",
      status: "in_progress",
      recordedAt: null,
      rowVersion: 3,
      updatedAt: "2026-05-02T00:00:00.000Z",
    };

    const forbiddenMutations: Record<string, unknown>[] = [
      { ...baseValid, status: "cancelled" },
      { ...baseValid, status: "recorded" },
      { ...baseValid, status: "assigned" },
      { ...baseValid, rowVersion: 4 },
      { ...baseValid, rowVersion: Number.MAX_SAFE_INTEGER },
      { ...baseValid, bridgeCardId: "card-2" },
      { ...baseValid, code: "TIC-OTHER" },
      { ...baseValid, scheduledMonth: "2026-06" },
      { ...baseValid, dueDate: "2026-05-30" },
      { ...baseValid, holderPeerId: "host-a" },
      { ...baseValid, previousHolderPeerId: null },
      { ...baseValid, recordedAt: "2026-05-02T00:00:00.000Z" },
    ];

    for (const mutated of forbiddenMutations) {
      const res = await callSyncPush({
        db: mock.db,
        peerId: "partner-b",
        secret: PARTNER_SECRET,
        payload: {
          hallUid: "hall-alpha",
          maintenanceAssignments: [mutated],
        },
      });
      expect(res.status).toBe(403);
      expect(res.json.error).toBe("clm_bridge_forbidden");
    }

    expect(mock.tables.hall_bridge_assignments[1]?.rowVersion).toBe(2);
    expect(mock.tables.hall_bridge_assignments[1]?.status).toBe("assigned");
  });

  it("allows legitimate partner progress/completion updates, idempotent retries, and conflict detection", async () => {
    const mock = seedFixtureDb();

    // 1. assigned (v2) -> in_progress (v3)
    const progressRes = await callSyncPush({
      db: mock.db,
      peerId: "partner-b",
      secret: PARTNER_SECRET,
      payload: {
        hallUid: "hall-alpha",
        hallDuties: [],
        maintenanceCards: [],
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asgn-partner",
            bridgeCardId: "card-1",
            code: "TIC-RF-1",
            scheduledMonth: "2026-05",
            dueDate: "2026-05-25",
            holderPeerId: "partner-b",
            previousHolderPeerId: "host-a",
            status: "in_progress",
            checklistState: {
              "item-1": { status: "done", updatedAt: "2026-05-02T10:00:00.000Z" },
            },
            recordedAt: null,
            rowVersion: 3,
            updatedAt: "2026-05-02T10:00:00.000Z",
          },
        ],
      },
    });
    expect(progressRes.status).toBe(200);
    expect(progressRes.json.applied).toBe(1);
    expect(mock.tables.hall_bridge_assignments[1]?.status).toBe("in_progress");
    expect(mock.tables.hall_bridge_assignments[1]?.rowVersion).toBe(3);

    // 2. in_progress (v3) -> completed (v4)
    const completePayload = {
      hallUid: "hall-alpha",
      maintenanceAssignments: [
        {
          bridgeAssignmentId: "asgn-partner",
          bridgeCardId: "card-1",
          code: "TIC-RF-1",
          scheduledMonth: "2026-05",
          dueDate: "2026-05-25",
          holderPeerId: "partner-b",
          previousHolderPeerId: "host-a",
          status: "completed",
          completedDate: "2026-05-03",
          durationMinutes: 45,
          volunteerCount: 2,
          repairNotes: "All tiles inspected.",
          completedAt: "2026-05-03T12:00:00.000Z",
          recordedAt: null,
          rowVersion: 4,
          updatedAt: "2026-05-03T12:00:00.000Z",
        },
      ],
    };
    const completeRes = await callSyncPush({
      db: mock.db,
      peerId: "partner-b",
      secret: PARTNER_SECRET,
      payload: completePayload,
    });
    expect(completeRes.status).toBe(200);
    expect(completeRes.json.applied).toBe(1);
    expect(mock.tables.hall_bridge_assignments[1]?.status).toBe("completed");
    expect(mock.tables.hall_bridge_assignments[1]?.rowVersion).toBe(4);

    // 3. Idempotent retry of the same v4 completion payload returns 200 skipped
    const retryRes = await callSyncPush({
      db: mock.db,
      peerId: "partner-b",
      secret: PARTNER_SECRET,
      payload: completePayload,
    });
    expect(retryRes.status).toBe(200);
    expect(retryRes.json.applied).toBe(0);
    expect(retryRes.json.skipped).toBe(1);

    // 4. Further partner mutation from closed status (completed -> in_progress v5) is forbidden
    const reopenRes = await callSyncPush({
      db: mock.db,
      peerId: "partner-b",
      secret: PARTNER_SECRET,
      payload: {
        hallUid: "hall-alpha",
        maintenanceAssignments: [
          {
            ...completePayload.maintenanceAssignments[0],
            status: "in_progress",
            rowVersion: 5,
            updatedAt: "2026-05-04T00:00:00.000Z",
          },
        ],
      },
    });
    expect(reopenRes.status).toBe(403);
    expect(reopenRes.json.error).toBe("clm_bridge_forbidden");

    // 5. Stale version from partner (v3 < v4) returns 409 conflict
    const staleRes = await callSyncPush({
      db: mock.db,
      peerId: "partner-b",
      secret: PARTNER_SECRET,
      payload: {
        hallUid: "hall-alpha",
        maintenanceAssignments: [
          {
            ...completePayload.maintenanceAssignments[0],
            status: "in_progress",
            rowVersion: 3,
            updatedAt: "2026-05-02T11:00:00.000Z",
          },
        ],
      },
    });
    expect(staleRes.status).toBe(409);
    expect(Array.isArray(staleRes.json.conflicts)).toBe(true);
    expect((staleRes.json.conflicts as unknown[]).length).toBe(1);
  });

  it("enforces cross-hall isolation even for host peers and allows host authoritative writes within its own hall", async () => {
    const mock = seedFixtureDb();

    // Host of hall-beta cannot overwrite hall-alpha duty, card, or assignment
    const crossHallDuty = await callSyncPush({
      db: mock.db,
      peerId: "host-beta",
      secret: OTHER_HALL_HOST_SECRET,
      payload: {
        hallUid: "hall-beta",
        hallDuties: [
          {
            weekStart: "2026-05-04",
            duty: "cleaning",
            holderPeerId: "host-beta",
            rowVersion: 2,
            updatedAt: "2026-05-02T00:00:00.000Z",
          },
        ],
      },
    });
    expect(crossHallDuty.status).toBe(403);
    expect(crossHallDuty.json.error).toBe("clm_bridge_forbidden");

    const crossHallCard = await callSyncPush({
      db: mock.db,
      peerId: "host-beta",
      secret: OTHER_HALL_HOST_SECRET,
      payload: {
        hallUid: "hall-beta",
        maintenanceCards: [
          {
            bridgeCardId: "card-1",
            code: "TIC-RF-1",
            title: "Hijacked",
            active: false,
            defaultHolderPeerId: "host-beta",
            rowVersion: 2,
            updatedAt: "2026-05-02T00:00:00.000Z",
          },
        ],
      },
    });
    expect(crossHallCard.status).toBe(403);
    expect(crossHallCard.json.error).toBe("clm_bridge_forbidden");

    const crossHallAssignment = await callSyncPush({
      db: mock.db,
      peerId: "host-beta",
      secret: OTHER_HALL_HOST_SECRET,
      payload: {
        hallUid: "hall-beta",
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asgn-1",
            bridgeCardId: "card-1",
            code: "TIC-RF-1",
            scheduledMonth: "2026-05",
            holderPeerId: "host-beta",
            status: "cancelled",
            rowVersion: 2,
            updatedAt: "2026-05-02T00:00:00.000Z",
          },
        ],
      },
    });
    expect(crossHallAssignment.status).toBe(403);
    expect(crossHallAssignment.json.error).toBe("clm_bridge_forbidden");

    // Legitimate host of hall-alpha can mutate duties, cards, and assignments (including recorded/cancelled/reassignment)
    const hostRes = await callSyncPush({
      db: mock.db,
      peerId: "host-a",
      secret: HOST_SECRET,
      payload: {
        hallUid: "hall-alpha",
        hallDuties: [
          {
            weekStart: "2026-05-04",
            duty: "cleaning",
            holderPeerId: "partner-b",
            rowVersion: 2,
            updatedAt: "2026-05-02T00:00:00.000Z",
          },
        ],
        maintenanceCards: [
          {
            bridgeCardId: "card-1",
            code: "TIC-RF-1",
            title: "Roof Check Updated",
            active: true,
            isHighRisk: true,
            defaultHolderPeerId: "partner-b",
            rowVersion: 3,
            updatedAt: "2026-05-02T00:00:00.000Z",
          },
        ],
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asgn-1",
            bridgeCardId: "card-1",
            code: "TIC-RF-1",
            scheduledMonth: "2026-05",
            dueDate: "2026-05-20",
            holderPeerId: "partner-b",
            previousHolderPeerId: "host-a",
            status: "recorded",
            recordedAt: "2026-05-02T00:00:00.000Z",
            rowVersion: 4,
            updatedAt: "2026-05-02T00:00:00.000Z",
          },
        ],
      },
    });
    expect(hostRes.status).toBe(200);
    expect(hostRes.json.applied).toBe(3);
    expect(mock.tables.hall_bridge_duties[0]?.holderPeerId).toBe("partner-b");
    expect(mock.tables.hall_bridge_cards[0]?.title).toBe("Roof Check Updated");
    expect(mock.tables.hall_bridge_assignments[0]?.status).toBe("recorded");
    expect(mock.tables.hall_bridge_assignments[0]?.rowVersion).toBe(4);
  });
});

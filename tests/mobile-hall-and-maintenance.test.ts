import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptEnvelope } from "../sp/lib/crypto";
import { BRIDGE_SECRET_PURPOSE, verifyBridgeSignature } from "../sp/lib/hall-bridge";
import {
  applyBridgeBatchToDb,
  pushBridgeChangesToPeers,
} from "../sp/lib/hall-bridge-client";
import { buildCanonicalRequest, hashMobileSecret } from "../sp/lib/mobile-auth";
import {
  UNASSIGNED_OWN_GROUP_ID,
  addDaysIso,
  buildHallCongregations,
  buildHallDutyPlanResponse,
  buildLocalGroups,
  legacySharedLabel,
  mondayOfDate,
} from "../sp/lib/mobile-hall-duties";
import {
  MAINTENANCE_CATEGORIES,
  computeDueCards,
  formatMaintenanceAssignment,
  formatMaintenanceCard,
} from "../sp/lib/mobile-maintenance";
import { GET as getMe } from "../sp/app/clm-mobile/v1/me/route";
import {
  GET as getHallDuties,
  PUT as putHallDuties,
} from "../sp/app/clm-mobile/v1/hall-duties/route";
import { GET as getMaintenance } from "../sp/app/clm-mobile/v1/maintenance/route";
import { POST as postChecklist } from "../sp/app/clm-mobile/v1/maintenance/assignments/[id]/checklist/route";
import { POST as postComplete } from "../sp/app/clm-mobile/v1/maintenance/assignments/[id]/complete/route";
import { syncHallRotaLink } from "../sp/workspace-actions";
import { hallBridgePushJob, type HallBridgePushInput } from "../sp/hall-bridge-push";

type Row = Record<string, unknown> & { id: number };

interface ListOpts {
  where?: Record<string, unknown>;
  orderBy?: Record<string, "asc" | "desc">;
  limit?: number;
  columns?: Record<string, boolean>;
}

function matchesWhere(row: Row, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    const val = row[key];
    if (cond !== null && typeof cond === "object" && !Array.isArray(cond)) {
      const ops = cond as Record<string, unknown>;
      if ("in" in ops && Array.isArray(ops.in) && !ops.in.includes(val)) return false;
      if ("lt" in ops && !(String(val ?? "") < String(ops.lt ?? ""))) return false;
      if (ops.isNull === true && val !== null && val !== undefined) return false;
    } else if (val !== cond) {
      return false;
    }
  }
  return true;
}

function createMockDb(seed?: Partial<Record<string, Row[]>>) {
  const tables: Record<string, Row[]> = {
    workspace_settings: [...(seed?.workspace_settings ?? [])],
    participants: [...(seed?.participants ?? [])],
    mobile_devices: [...(seed?.mobile_devices ?? [])],
    mobile_request_nonces: [...(seed?.mobile_request_nonces ?? [])],
    hall_bridge_peers: [...(seed?.hall_bridge_peers ?? [])],
    hall_bridge_duties: [...(seed?.hall_bridge_duties ?? [])],
    hall_bridge_cards: [...(seed?.hall_bridge_cards ?? [])],
    hall_bridge_assignments: [...(seed?.hall_bridge_assignments ?? [])],
    audit_events: [...(seed?.audit_events ?? [])],
  };
  let nextId = 500;

  function makeTable(name: string) {
    return {
      list: async (opts?: ListOpts) => {
        let rows = (tables[name] ?? []).filter((r) => matchesWhere(r, opts?.where));
        if (opts?.orderBy) {
          const [field, dir] = Object.entries(opts.orderBy)[0] ?? [];
          if (field) {
            rows = [...rows].sort((a, b) => {
              const av = a[field] ?? "";
              const bv = b[field] ?? "";
              if (av < bv) return dir === "desc" ? 1 : -1;
              if (av > bv) return dir === "desc" ? -1 : 1;
              return 0;
            });
          }
        }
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
      purge: async (id: number) => {
        const list = tables[name] ?? [];
        const idx = list.findIndex((r) => r.id === id);
        if (idx >= 0) {
          list.splice(idx, 1);
        }
      },
    };
  }

  const system = {
    workspace_settings: makeTable("workspace_settings"),
    participants: makeTable("participants"),
    mobile_devices: makeTable("mobile_devices"),
    mobile_request_nonces: makeTable("mobile_request_nonces"),
    hall_bridge_peers: makeTable("hall_bridge_peers"),
    hall_bridge_duties: makeTable("hall_bridge_duties"),
    hall_bridge_cards: makeTable("hall_bridge_cards"),
    hall_bridge_assignments: makeTable("hall_bridge_assignments"),
    audit_events: makeTable("audit_events"),
  };

  return {
    db: { system } as never,
    system: system as never,
    tables,
  };
}

function makeQuery(entries: [string, string][] = []) {
  return {
    get: (key: string) => entries.find(([k]) => k === key)?.[1] ?? null,
    entries: () => entries,
  };
}

function jsonBody(res: unknown): Record<string, any> {
  return JSON.parse((res as { body: string }).body) as Record<string, any>;
}

function makeSignedRequest(opts: {
  method: string;
  routePath: string;
  query?: [string, string][];
  body?: string;
  params?: Record<string, string>;
  deviceUid: string;
  accessToken: string;
  privateKey: KeyObject;
}) {
  const queryEntries = opts.query ?? [];
  const queryMap: Record<string, string> = {};
  for (const [k, v] of queryEntries) {
    queryMap[k] = v;
  }
  const body = opts.body ?? "";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString("hex");
  const canonical = buildCanonicalRequest({
    method: opts.method,
    route: opts.routePath,
    query: queryMap,
    body,
    timestamp,
    nonce,
    token: opts.accessToken,
  });
  const signer = createSign("sha256");
  signer.update(canonical);
  signer.end();
  const signature = signer.sign(opts.privateKey).toString("base64url");

  return {
    method: opts.method,
    url: `https://example.test${opts.routePath}`,
    path: opts.routePath,
    params: opts.params ?? {},
    query: makeQuery(queryEntries),
    headers: {
      authorization: `Bearer ${opts.accessToken}`,
      "x-clm-device-id": opts.deviceUid,
      "x-clm-timestamp": timestamp,
      "x-clm-nonce": nonce,
      "x-clm-signature": signature,
    },
    body,
  } as never;
}

describe("mobile hall duties & maintenance parity", () => {
  const originalDataKey = process.env.CLM_DATA_KEY;
  const originalTokenKey = process.env.CLM_TOKEN_KEY;
  const dataKeyHex = randomBytes(32).toString("hex");
  const tokenKeyHex = randomBytes(32).toString("hex");
  const dataKeyBuf = Buffer.from(dataKeyHex, "hex");
  const tokenKeyBuf = Buffer.from(tokenKeyHex, "hex");

  let adminKey: { privateKey: KeyObject; spkiB64: string };
  let pubKey: { privateKey: KeyObject; spkiB64: string };
  const adminToken = randomBytes(16).toString("hex");
  const pubToken = randomBytes(16).toString("hex");
  const mhillBridgeSecret = randomBytes(16).toString("hex");
  const westBridgeSecret = randomBytes(16).toString("hex");

  beforeEach(() => {
    process.env.CLM_DATA_KEY = dataKeyHex;
    process.env.CLM_TOKEN_KEY = tokenKeyHex;
    const a = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    adminKey = {
      privateKey: a.privateKey,
      spkiB64: Buffer.from(a.publicKey.export({ format: "der", type: "spki" })).toString("base64"),
    };
    const p = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    pubKey = {
      privateKey: p.privateKey,
      spkiB64: Buffer.from(p.publicKey.export({ format: "der", type: "spki" })).toString("base64"),
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = originalDataKey;
    if (originalTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = originalTokenKey;
  });

  function seedBase(extra?: Partial<Record<string, Row[]>>) {
    const futureExp = "2099-12-31T23:59:59.000Z";
    return createMockDb({
      workspace_settings: [
        {
          id: 1,
          singletonKey: "default",
          congregationName: "Ptn South",
          privacyNoticeEnabled: false,
          privacyNoticeRevision: 1,
          privacyNoticeText: null,
          privacyNoticeButtonLabel: "OK",
          updatedAt: "2026-12-01T09:00:00.000Z",
        },
      ],
      participants: [
        {
          id: 10,
          participantUid: "p_admin_01",
          displayName: "Admin User",
          groupLabel: "Group 1",
          roleKind: "coordinator",
          active: true,
          privacyNoticeRevisionAck: 1,
        },
        {
          id: 11,
          participantUid: "p_pub_01",
          displayName: "Pub User",
          groupLabel: "Group 2",
          roleKind: "publisher",
          active: true,
          privacyNoticeRevisionAck: 1,
        },
      ],
      mobile_devices: [
        {
          id: 20,
          deviceUid: "dev_admin_01",
          participantId: 10,
          mode: "admin",
          platform: "android",
          deviceName: "Admin Phone",
          appVersion: "0.70.0",
          publicKeySpkiB64: adminKey.spkiB64,
          scopesJson: JSON.stringify(["schedule:read", "assignments:self", "session:self"]),
          accessTokenHash: hashMobileSecret("mobile.access", adminToken, tokenKeyBuf),
          accessExpiresAt: futureExp,
          refreshTokenHash: "b".repeat(64),
          refreshExpiresAt: futureExp,
          inboxVersionTokenHash: "c".repeat(64),
          revokedAt: null,
          lastSeenAt: "2099-12-31T00:00:00.000Z",
        },
        {
          id: 21,
          deviceUid: "dev_pub_01",
          participantId: 11,
          mode: "participant",
          platform: "android",
          deviceName: "Pub Phone",
          appVersion: "0.70.0",
          publicKeySpkiB64: pubKey.spkiB64,
          scopesJson: JSON.stringify(["schedule:read", "assignments:self", "session:self"]),
          accessTokenHash: hashMobileSecret("mobile.access", pubToken, tokenKeyBuf),
          accessExpiresAt: futureExp,
          refreshTokenHash: "d".repeat(64),
          refreshExpiresAt: futureExp,
          inboxVersionTokenHash: "e".repeat(64),
          revokedAt: null,
          lastSeenAt: "2099-12-31T00:00:00.000Z",
        },
      ],
      hall_bridge_peers: [
        {
          id: 30,
          peerId: "mhill",
          hallUid: "hall_mhill",
          hallName: "Shared Hall",
          displayName: "Mhill Congregation",
          role: "host",
          platform: "wordpress",
          baseUrl: "https://mhill.example/wp-json/clm-hall-bridge/v1",
          secretEncrypted: encryptEnvelope(mhillBridgeSecret, { purpose: "hall-bridge.secret", recordId: "mhill" }, dataKeyBuf),
          revokedAt: null,
        },
        {
          id: 31,
          peerId: "westside",
          hallUid: "hall_mhill",
          hallName: "Shared Hall",
          displayName: "Westside Congregation",
          role: "partner",
          platform: "spacefast",
          baseUrl: "https://westside.example/clm-hall-bridge/v1",
          secretEncrypted: encryptEnvelope(westBridgeSecret, { purpose: "hall-bridge.secret", recordId: "westside" }, dataKeyBuf),
          revokedAt: null,
        },
      ],
      ...extra,
    });
  }

  it("normalizes dates to ISO Mondays and preserves Android hall duty invariants", () => {
    expect(mondayOfDate("2026-10-14")).toBe("2026-10-12"); // Wednesday
    expect(mondayOfDate("2026-10-18")).toBe("2026-10-12"); // Sunday
    expect(mondayOfDate("2027-01-01")).toBe("2026-12-28"); // Year rollover
    expect(mondayOfDate("2024-03-01")).toBe("2024-02-26"); // Leap year
    expect(addDaysIso("2026-12-28", 7)).toBe("2027-01-04");

    expect(legacySharedLabel([])).toBe("Other congregation");
    expect(legacySharedLabel([{ id: 1, name: "Mhill" }])).toBe("Mhill");
    expect(legacySharedLabel([{ id: 1, name: "Mhill" }, { id: 2, name: "West" }])).toBe(
      "Another congregation (update the app)",
    );

    const groups = buildLocalGroups([{ groupLabel: "Group 2" }, { groupLabel: "Group 1" }, { groupLabel: "group 1" }]);
    expect(groups).toEqual([
      { id: 1, label: "Group 1" },
      { id: 2, label: "Group 2" },
    ]);

    const congIndex = buildHallCongregations(
      [
        { peerId: "west", displayName: "Westside", revokedAt: null },
        { peerId: "mhill", displayName: "Mhill", revokedAt: null },
        { peerId: "ptn-south", displayName: "Ptn South", revokedAt: null },
        { peerId: "old", displayName: "Revoked", revokedAt: "2026-01-01T00:00:00Z" },
      ],
      "ptn-south",
    );
    expect(congIndex.items).toHaveLength(2);
    expect(congIndex.items[0]).toEqual({ id: 1, name: "Mhill", peerId: "mhill" });
    expect(congIndex.items[1]).toEqual({ id: 2, name: "Westside", peerId: "west" });

    const plan = buildHallDutyPlanResponse({
      canEdit: true,
      ownPeerId: "ptn-south",
      ownCongName: "Ptn South",
      participantGroupLabel: "Group 2",
      from: "2026-10-14",
      thisWeek: "2026-10-18",
      weekCount: 3,
      groups,
      congIndex,
      dutyRows: [
        { weekStart: "2026-10-12", duty: "cleaning", holderPeerId: "ptn-south", localGroupLabel: null },
        { weekStart: "2026-10-12", duty: "gardening", holderPeerId: "mhill", localGroupLabel: null },
        { weekStart: "2026-10-19", duty: "cleaning", holderPeerId: "ptn-south", localGroupLabel: "Group 1" },
      ],
    });

    expect(plan.from).toBe("2026-10-12");
    expect(plan.thisWeek).toBe("2026-10-12");
    expect(plan.ownGroupId).toBe(2);
    expect(plan.weeks).toHaveLength(3);
    // Strict invariant: NEVER { groupId: null, shared: false }
    expect(plan.weeks[0]?.cleaning).toEqual({
      groupId: UNASSIGNED_OWN_GROUP_ID,
      shared: false,
      label: "Ptn South (unassigned)",
      congregationId: null,
    });
    expect(plan.weeks[0]?.gardening).toEqual({
      groupId: null,
      shared: true,
      label: "Mhill",
      congregationId: 1,
    });
    expect(plan.weeks[1]?.cleaning).toEqual({
      groupId: 1,
      shared: false,
      label: "Group 1",
      congregationId: null,
    });
    expect(plan.weeks[2]?.cleaning).toBeNull();
  });

  it("handles GET and PUT /clm-mobile/v1/hall-duties with validation, legacy shared refusal, and purge", async () => {
    const mock = seedBase({
      hall_bridge_duties: [
        {
          id: 40,
          dutyKey: "2026-10-12:gardening",
          hallUid: "hall_mhill",
          weekStart: "2026-10-12",
          duty: "gardening",
          holderPeerId: "mhill",
          localGroupLabel: null,
          rowVersion: 1,
          updatedAtIso: "2026-10-01T00:00:00.000Z",
        },
      ],
    });

    // Invalid query params -> 400
    const badDate = await getHallDuties(
      makeSignedRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/hall-duties",
        query: [["from", "not-a-date"]],
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(badDate.status).toBe(400);

    const badWeeks = await getHallDuties(
      makeSignedRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/hall-duties",
        query: [["weeks", "61"]],
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(badWeeks.status).toBe(400);

    // Non-admin PUT -> 403
    const forbiddenPut = await putHallDuties(
      makeSignedRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/hall-duties",
        body: JSON.stringify({ weeks: [{ weekStart: "2026-10-12", cleaning: 1, gardening: null }] }),
        deviceUid: "dev_pub_01",
        accessToken: pubToken,
        privateKey: pubKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(forbiddenPut.status).toBe(403);

    // Legacy "shared" on unassigned week with 2 other congs -> 409 clm_app_update_required, NO partial write
    const conflictPut = await putHallDuties(
      makeSignedRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/hall-duties",
        body: JSON.stringify({
          weeks: [
            { weekStart: "2026-10-12", cleaning: 1, gardening: "shared" }, // kept
            { weekStart: "2026-10-19", cleaning: "shared", gardening: null }, // ambiguous -> 409
          ],
        }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(conflictPut.status).toBe(409);
    expect(jsonBody(conflictPut).code).toBe("clm_app_update_required");
    expect(mock.tables.hall_bridge_duties).toHaveLength(1);

    // Valid PUT: assign cleaning to group 1, keep gardening as "shared" (mhill)
    const okPut = await putHallDuties(
      makeSignedRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/hall-duties",
        body: JSON.stringify({
          weeks: [{ weekStart: "2026-10-12", cleaning: 1, gardening: "shared" }],
        }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(okPut.status).toBe(200);
    expect(mock.tables.hall_bridge_duties).toHaveLength(2);

    // Valid PUT: null clears gardening row
    const clearPut = await putHallDuties(
      makeSignedRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/hall-duties",
        body: JSON.stringify({
          weeks: [{ weekStart: "2026-10-12", cleaning: 1, gardening: null }],
        }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(clearPut.status).toBe(200);
    expect(mock.tables.hall_bridge_duties).toHaveLength(1);
    expect(mock.tables.hall_bridge_duties[0]?.dutyKey).toBe("2026-10-12:cleaning");
  });

  it("sets maintenance capability on /clm-mobile/v1/me accurately", async () => {
    const noCards = seedBase();
    const pubResNoCards = await getMe(
      makeSignedRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/me",
        deviceUid: "dev_pub_01",
        accessToken: pubToken,
        privateKey: pubKey.privateKey,
      }),
      { db: noCards.db } as never,
    );
    expect(jsonBody(pubResNoCards).maintenance).toBe(false);

    const adminResNoCards = await getMe(
      makeSignedRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/me",
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: noCards.db } as never,
    );
    expect(jsonBody(adminResNoCards).maintenance).toBe(true);

    const withCards = seedBase({
      hall_bridge_cards: [
        {
          id: 50,
          bridgeCardId: "card_lighting",
          hallUid: "hall_mhill",
          code: "TIC-EL-1",
          title: "Lighting",
          category: "electrical",
          frequencyMonths: 12,
          scheduledMonthsJson: "[12]",
          isHighRisk: true,
          defaultHolderPeerId: "ptn-south",
          remindersJson: "[]",
          checklistJson: "[]",
          active: true,
          sortOrder: 1,
          rowVersion: 1,
          updatedAtIso: "2026-12-01T00:00:00.000Z",
        },
      ],
    });
    const pubResWithCards = await getMe(
      makeSignedRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/me",
        deviceUid: "dev_pub_01",
        accessToken: pubToken,
        privateKey: pubKey.privateKey,
      }),
      { db: withCards.db } as never,
    );
    expect(jsonBody(pubResWithCards).maintenance).toBe(true);
  });

  it("formats maintenance overview, dueCards, checklist progress, and handles checklist + complete routes", async () => {
    const currentMonth = new Date().toISOString().slice(0, 7);
    const currentMonthNum = Number(currentMonth.slice(5, 7));

    const cardRow = {
      id: 60,
      bridgeCardId: "card-lighting",
      hallUid: "hall_mhill",
      code: "TIC-EL-1",
      title: "Lighting",
      category: "electrical",
      frequencyMonths: 12,
      scheduledMonthsJson: JSON.stringify([currentMonthNum]),
      isHighRisk: true,
      defaultHolderPeerId: "ptn-south",
      remindersJson: JSON.stringify(["Turn off breaker"]),
      checklistJson: JSON.stringify([
        {
          heading: "INTERIOR",
          items: [
            { id: "s1-i1", text: "Check bulbs" },
            { id: "s1-i2", text: "Clean covers" },
          ],
          notes: ["Note: ladder"],
        },
      ]),
      active: true,
      sortOrder: 1,
      rowVersion: 1,
      updatedAtIso: "2026-12-01T09:00:00.000Z",
    };

    const dueCardRow = {
      ...cardRow,
      id: 61,
      bridgeCardId: "card-carpets",
      code: "TIC-BM-2",
      title: "Carpets",
      category: "building",
      isHighRisk: false,
      sortOrder: 2,
    };

    const asgRow = {
      id: 70,
      bridgeAssignmentId: "asg-1",
      hallUid: "hall_mhill",
      bridgeCardId: "card-lighting",
      code: "TIC-EL-1",
      scheduledMonth: currentMonth,
      dueDate: `${currentMonth}-28`,
      holderPeerId: "ptn-south",
      previousHolderPeerId: null,
      status: "assigned" as const,
      checklistStateJson: "{}",
      completedDate: null,
      durationMinutes: null,
      volunteerCount: null,
      repairNotes: "",
      completedAtIso: null,
      recordedAtIso: null,
      rowVersion: 1,
      updatedAtIso: "2026-12-01T09:05:00.000Z",
    };

    const congIndex = buildHallCongregations([], "ptn-south");
    expect(MAINTENANCE_CATEGORIES).toHaveLength(8);
    expect(formatMaintenanceCard(cardRow, congIndex, "ptn-south").categoryLabel).toBe("Electrical");
    expect(formatMaintenanceAssignment(asgRow, cardRow, { ownPeerId: "ptn-south", ownCongName: "Ptn South", isManager: true, congIndex }).progressTotal).toBe(2);
    expect(computeDueCards([cardRow, dueCardRow], [asgRow], currentMonth).map((d) => d.cardId)).toEqual(["card-carpets"]);

    const mock = seedBase({
      hall_bridge_cards: [cardRow, dueCardRow],
      hall_bridge_assignments: [asgRow],
    });

    const overviewRes = await getMaintenance(
      makeSignedRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/maintenance",
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(overviewRes.status).toBe(200);
    const overview = jsonBody(overviewRes);
    expect(overview.categories).toHaveLength(8);
    expect(overview.myAssignments).toHaveLength(1);
    expect(overview.managedAssignments).toHaveLength(1);
    expect(overview.dueCards).toHaveLength(1);
    expect(overview.openRequests).toEqual([]);
    expect(overview.cards).toHaveLength(2);

    // Checklist POST merges zero-PII state, moves assigned -> in_progress, bumps rowVersion
    const checkRes = await postChecklist(
      makeSignedRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/maintenance/assignments/asg-1/checklist",
        params: { id: "asg-1" },
        body: JSON.stringify({ itemId: "s1-i1", status: "done" }),
        deviceUid: "dev_pub_01",
        accessToken: pubToken,
        privateKey: pubKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(checkRes.status).toBe(200);
    const afterCheck = jsonBody(checkRes);
    expect(afterCheck.status).toBe("in_progress");
    expect(afterCheck.rowVersion).toBe(2);
    expect(afterCheck.progressTicked).toBe(1);
    expect(afterCheck.progressTotal).toBe(2);
    expect(afterCheck.checklistState["s1-i1"].participantId).toBeNull();
    expect(String(mock.tables.hall_bridge_assignments[0]?.checklistStateJson)).not.toContain("participantId");

    // Non-manager complete -> 403
    const forbiddenComplete = await postComplete(
      makeSignedRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/maintenance/assignments/asg-1/complete",
        params: { id: "asg-1" },
        body: JSON.stringify({ completedDate: "2026-12-15" }),
        deviceUid: "dev_pub_01",
        accessToken: pubToken,
        privateKey: pubKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(forbiddenComplete.status).toBe(403);

    // Manager complete -> 200 completed
    const completeRes = await postComplete(
      makeSignedRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/maintenance/assignments/asg-1/complete",
        params: { id: "asg-1" },
        body: JSON.stringify({
          completedDate: "2026-12-15",
          durationMinutes: 45,
          volunteerCount: 2,
          repairNotes: "Replaced two tubes.",
        }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(completeRes.status).toBe(200);
    const afterComplete = jsonBody(completeRes);
    expect(afterComplete.status).toBe("completed");
    expect(afterComplete.rowVersion).toBe(3);
    expect(afterComplete.durationMinutes).toBe(45);
    expect(afterComplete.volunteerCount).toBe(2);
    expect(afterComplete.repairNotes).toBe("Replaced two tubes.");
  });

  it("supports unified applyBridgeBatchToDb conflict tracking, signed outbound push, and rota-link purge", async () => {
    const mock = seedBase({
      hall_bridge_duties: [
        {
          id: 80,
          dutyKey: "2026-10-12:cleaning",
          hallUid: "hall_mhill",
          weekStart: "2026-10-12",
          duty: "cleaning",
          holderPeerId: "mhill",
          localGroupLabel: null,
          rowVersion: 3,
          updatedAtIso: "2026-10-10T00:00:00.000Z",
        },
        {
          id: 81,
          dutyKey: "2026-10-12:gardening",
          hallUid: "hall_mhill",
          weekStart: "2026-10-12",
          duty: "gardening",
          holderPeerId: "ptn-south",
          localGroupLabel: null,
          rowVersion: 1,
          updatedAtIso: "2026-10-10T00:00:00.000Z",
        },
      ],
    });

    // trackConflicts: true records stale rowVersion conflict
    const pushApply = await applyBridgeBatchToDb(
      mock.system,
      "hall_mhill",
      {
        hallDuties: [
          {
            weekStart: "2026-10-12",
            duty: "cleaning",
            holderPeerId: "ptn-south",
            rowVersion: 2,
            updatedAt: "2026-10-11T00:00:00.000Z",
          },
        ],
      },
      { trackConflicts: true },
    );
    expect(pushApply.applied).toBe(0);
    expect(pushApply.conflicts).toHaveLength(1);
    expect(pushApply.conflicts[0]?.key).toBe("2026-10-12:cleaning");

    // trackConflicts: false skips cleanly without conflict
    const pullApply = await applyBridgeBatchToDb(mock.system, "hall_mhill", {
      hallDuties: [
        {
          weekStart: "2026-10-12",
          duty: "cleaning",
          holderPeerId: "ptn-south",
          rowVersion: 2,
          updatedAt: "2026-10-11T00:00:00.000Z",
        },
      ],
    });
    expect(pullApply.skipped).toBe(1);
    expect(pullApply.conflicts).toHaveLength(0);

    // pushBridgeChangesToPeers signs requests properly and treats 409 as delivered, 500 as throw
    const fetchCalls: { url: string; headers: Record<string, string>; body: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: { headers?: Record<string, string>; body?: string }) => {
      fetchCalls.push({ url, headers: init?.headers ?? {}, body: init?.body ?? "" });
      if (url.includes("westside.example")) {
        return { ok: false, status: 409 };
      }
      return { ok: true, status: 200 };
    });

    const pushResult = await pushBridgeChangesToPeers(
      mock.system,
      dataKeyBuf,
      "ptn-south",
      (payload, ctx, key) => {
        const expected = ctx.recordId === "mhill" ? mhillBridgeSecret : westBridgeSecret;
        expect(payload.length).toBeGreaterThan(0);
        expect(key.length).toBe(32);
        return expected;
      },
      {
        hallUid: "hall_mhill",
        hallDuties: [
          { weekStart: "2026-10-12", duty: "cleaning", holderPeerId: "ptn-south", rowVersion: 4, updatedAt: "2026-10-12T00:00:00.000Z" },
        ],
      },
    );
    expect(pushResult).toEqual({ pushed: 1, conflicts: 1 });
    expect(fetchCalls).toHaveLength(2);
    const mhillCall = fetchCalls.find((c) => c.url.includes("mhill.example"))!;
    expect(
      verifyBridgeSignature(
        mhillBridgeSecret,
        "POST",
        "/wp-json/clm-hall-bridge/v1/sync/push",
        mhillCall.headers["x-clm-bridge-timestamp"] ?? "",
        mhillCall.headers["x-clm-bridge-nonce"] ?? "",
        mhillCall.body,
        mhillCall.headers["x-clm-bridge-signature"] ?? "",
      ),
    ).toBe(true);

    // 500 throws so Action Scheduler retries
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 500 }));
    await expect(
      pushBridgeChangesToPeers(
        mock.system,
        dataKeyBuf,
        "ptn-south",
        () => mhillBridgeSecret,
        { hallUid: "hall_mhill", hallDuties: [] },
      ),
    ).rejects.toThrow(/HTTP 500/);

    // syncHallRotaLink purges cleared duty where WP returns null
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        congregation: "Mhill",
        weeks: [{ weekStart: "2026-10-12", cleaning: "Mhill", gardening: null }],
      }),
    }));
    const runSync = syncHallRotaLink as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: { rotaLinkUrl: string },
    ) => Promise<{ ok: boolean; removed: number }>;
    const syncRes = await runSync(
      { db: mock.db, user: { id: 1 } },
      { rotaLinkUrl: `https://mhill.example/clm/hall-rota/#k=${"A".repeat(43)}` },
    );
    expect(syncRes.ok).toBe(true);
    expect(syncRes.removed).toBe(1);
    expect(mock.tables.hall_bridge_duties.map((r) => r.dutyKey)).toEqual(["2026-10-12:cleaning"]);
  });

  it("fans out peer pushes in bounded batches of 5 with AbortSignal timeouts and preserves 409/500 handling", async () => {
    const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const peers = Array.from({ length: 10 }, (_, idx) => ({
      id: idx + 1,
      hallUid: "hall_fanout",
      peerId: `peer-${idx + 1}`,
      displayName: `Peer ${idx + 1}`,
      role: "partner",
      baseUrl: `https://peer-${idx + 1}.example/wp-json/clm-hall-bridge/v1/`,
      secretEncrypted: encryptEnvelope(
        `secret-${idx + 1}`,
        { purpose: BRIDGE_SECRET_PURPOSE, recordId: `peer-${idx + 1}` },
        dataKeyBuf,
      ),
      lastWatermark: null,
      lastSyncAt: null,
      revokedAt: null,
      createdAt: "2026-10-01T00:00:00.000Z",
    }));
    // Add a revoked peer and an insecure http:// peer that must be filtered out
    peers.push(
      {
        id: 101,
        hallUid: "hall_fanout",
        peerId: "peer-revoked",
        displayName: "Revoked Peer",
        role: "partner",
        baseUrl: "https://revoked.example/wp-json/clm-hall-bridge/v1",
        secretEncrypted: "unused",
        lastWatermark: null,
        lastSyncAt: null,
        revokedAt: "2026-10-02T00:00:00.000Z" as unknown as null,
        createdAt: "2026-10-01T00:00:00.000Z",
      },
      {
        id: 102,
        hallUid: "hall_fanout",
        peerId: "peer-http",
        displayName: "Insecure Peer",
        role: "partner",
        baseUrl: "http://insecure.example/wp-json/clm-hall-bridge/v1",
        secretEncrypted: "unused",
        lastWatermark: null,
        lastSyncAt: null,
        revokedAt: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      },
    );

    const mock = createMockDb({ hall_bridge_peers: peers });
    let inFlight = 0;
    let maxInFlight = 0;
    const signals: unknown[] = [];
    const requestedUrls: string[] = [];

    vi.stubGlobal(
      "fetch",
      async (url: string, init?: { headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => {
        requestedUrls.push(url);
        signals.push(init?.signal);
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await delay(40);
        inFlight -= 1;
        return { ok: true, status: 200 };
      },
    );

    const startedAt = Date.now();
    const res = await pushBridgeChangesToPeers(
      mock.system,
      dataKeyBuf,
      "ptn-south",
      (_payload, ctx) => `secret-${ctx.recordId.replace("peer-", "")}`,
      {
        hallUid: "hall_fanout",
        hallDuties: [
          {
            weekStart: "2026-10-12",
            duty: "cleaning",
            holderPeerId: "ptn-south",
            rowVersion: 1,
            updatedAt: "2026-10-12T00:00:00.000Z",
          },
        ],
      },
    );
    const elapsedMs = Date.now() - startedAt;

    expect(res).toEqual({ pushed: 10, conflicts: 0 });
    expect(requestedUrls).toHaveLength(10);
    expect(requestedUrls.some((u) => u.includes("revoked.example") || u.includes("insecure.example"))).toBe(false);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(5);
    // 10 peers x 40ms in 2 batches of 5 should finish well under sequential 400ms
    expect(elapsedMs).toBeLessThan(280);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);

    // Mixed 200, 409, 500, and timeout abort across batches still completes all peers and throws with failures
    const attempted: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: { signal?: AbortSignal }) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      attempted.push(url);
      if (url.includes("peer-2.example")) return { ok: false, status: 409 };
      if (url.includes("peer-3.example")) return { ok: false, status: 500 };
      if (url.includes("peer-4.example")) {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }
      return { ok: true, status: 200 };
    });

    await expect(
      pushBridgeChangesToPeers(
        mock.system,
        dataKeyBuf,
        "ptn-south",
        () => "shared-secret",
        { hallUid: "hall_fanout", hallDuties: [] },
      ),
    ).rejects.toThrow(/peer-3: HTTP 500.*peer-4: The operation was aborted due to timeout/);
    expect(attempted).toHaveLength(10);
  });

  it("reads workspace_settings and bridge entity tables concurrently in hallBridgePushJob", async () => {
    const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const mock = createMockDb({
      workspace_settings: [
        {
          id: 1,
          singletonKey: "default",
          congregationName: "Ptn South",
        },
      ],
      hall_bridge_peers: [
        {
          id: 10,
          hallUid: "hall_parallel",
          peerId: "mhill",
          displayName: "Mhill",
          role: "host",
          baseUrl: "https://mhill.example/wp-json/clm-hall-bridge/v1",
          secretEncrypted: encryptEnvelope(
            mhillBridgeSecret,
            { purpose: BRIDGE_SECRET_PURPOSE, recordId: "mhill" },
            dataKeyBuf,
          ),
          lastWatermark: null,
          lastSyncAt: null,
          revokedAt: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        },
      ],
      hall_bridge_duties: [
        {
          id: 20,
          hallUid: "hall_parallel",
          dutyKey: "2026-10-12:cleaning",
          weekStart: "2026-10-12",
          duty: "cleaning",
          holderPeerId: "ptn-south",
          rowVersion: 2,
          updatedAtIso: "2026-10-12T00:00:00.000Z",
        },
      ],
      hall_bridge_cards: [
        {
          id: 30,
          hallUid: "hall_parallel",
          bridgeCardId: "card_hvac_1",
          category: "hvac",
          title: "Replace HVAC filters",
          description: "Quarterly check",
          checklistJson: JSON.stringify(["Inspect filters", "Replace filters"]),
          frequency: "quarterly",
          dueDate: "2026-11-01",
          isActive: true,
          rowVersion: 3,
          updatedAtIso: "2026-10-12T00:00:00.000Z",
        },
      ],
      hall_bridge_assignments: [
        {
          id: 40,
          hallUid: "hall_parallel",
          bridgeAssignmentId: "asgn_hvac_1",
          bridgeCardId: "card_hvac_1",
          dueDate: "2026-11-01",
          holderPeerId: "ptn-south",
          previousHolderPeerId: null,
          status: "assigned",
          checklistStateJson: JSON.stringify({ "0": true }),
          completedDate: null,
          durationMinutes: null,
          volunteerCount: null,
          repairNotes: null,
          completedAtIso: null,
          recordedAtIso: null,
          rowVersion: 4,
          updatedAtIso: "2026-10-12T00:00:00.000Z",
        },
      ],
    });

    let dbInFlight = 0;
    let maxDbInFlight = 0;
    const wrapList = <T extends (...args: never[]) => Promise<unknown>>(fn: T): T =>
      (async (...args: Parameters<T>) => {
        dbInFlight += 1;
        if (dbInFlight > maxDbInFlight) maxDbInFlight = dbInFlight;
        await delay(40);
        const out = await fn(...args);
        dbInFlight -= 1;
        return out;
      }) as T;

    const system = mock.system as unknown as Record<string, { list: (...args: never[]) => Promise<unknown> }>;
    system.workspace_settings.list = wrapList(system.workspace_settings.list);
    system.hall_bridge_duties.list = wrapList(system.hall_bridge_duties.list);
    system.hall_bridge_cards.list = wrapList(system.hall_bridge_cards.list);
    system.hall_bridge_assignments.list = wrapList(system.hall_bridge_assignments.list);

    const pushedBodies: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: { body?: string; signal?: AbortSignal }) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      pushedBodies.push(init?.body ?? "");
      return { ok: true, status: 200 };
    });

    const runJob = (
      hallBridgePushJob as unknown as {
        handler: (ctx: { db: unknown }, input: HallBridgePushInput) => Promise<void>;
      }
    ).handler;

    const startedAt = Date.now();
    await runJob(
      { db: mock.system },
      {
        hallUid: "hall_parallel",
        dutyKey: "2026-10-12:cleaning",
        bridgeCardId: "card_hvac_1",
        bridgeAssignmentId: "asgn_hvac_1",
      },
    );
    const elapsedMs = Date.now() - startedAt;

    expect(maxDbInFlight).toBe(4);
    // 4 parallel 40ms queries should complete well under the 160ms sequential floor
    expect(elapsedMs).toBeLessThan(140);
    expect(pushedBodies).toHaveLength(1);
    const body = JSON.parse(pushedBodies[0] ?? "{}") as {
      hallUid: string;
      hallDuties: unknown[];
      maintenanceCards: unknown[];
      maintenanceAssignments: unknown[];
    };
    expect(body.hallUid).toBe("hall_parallel");
    expect(body.hallDuties).toHaveLength(1);
    expect(body.maintenanceCards).toHaveLength(1);
    expect(body.maintenanceAssignments).toHaveLength(1);

    // Early return when no rows match or no keys are supplied
    pushedBodies.length = 0;
    await runJob({ db: mock.system }, { hallUid: "hall_parallel", dutyKey: "missing-key" });
    await runJob({ db: mock.system }, { hallUid: "hall_parallel" });
    expect(pushedBodies).toHaveLength(0);
  });
});

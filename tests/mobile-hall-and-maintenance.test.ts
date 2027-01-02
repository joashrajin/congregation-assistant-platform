import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptEnvelope } from "../sp/lib/crypto";
import { BRIDGE_SECRET_PURPOSE, verifyBridgeSignature } from "../sp/lib/hall-bridge";
import { setOutboundDnsResolver } from "../sp/lib/outbound-http";
import { resolveNodeDnsRecords } from "./setup-outbound-dns";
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
import { hallBridgePushJob, type HallBridgePushInput } from "../sp/hall-bridge-push";
import { syncHallRotaLink } from "../sp/workspace-actions";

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
      if ("gte" in ops && !(String(val ?? "") >= String(ops.gte ?? ""))) return false;
      if ("lte" in ops && !(String(val ?? "") <= String(ops.lte ?? ""))) return false;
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
    hall_rota_links: [...(seed?.hall_rota_links ?? [])],
    audit_events: [...(seed?.audit_events ?? [])],
  };
  const listCalls: Record<string, (ListOpts | undefined)[]> = {
    workspace_settings: [],
    participants: [],
    mobile_devices: [],
    mobile_request_nonces: [],
    hall_bridge_peers: [],
    hall_bridge_duties: [],
    hall_bridge_cards: [],
    hall_bridge_assignments: [],
    hall_rota_links: [],
    audit_events: [],
  };
  let nextId = 500;

  function makeTable(name: string) {
    return {
      list: async (opts?: ListOpts) => {
        if (!listCalls[name]) listCalls[name] = [];
        listCalls[name].push(opts);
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
        if (opts?.columns) {
          const projectedKeys = Object.entries(opts.columns)
            .filter(([, include]) => include === true)
            .map(([key]) => key);
          return rows.map((r) => {
            const projected: Record<string, unknown> = {};
            for (const key of projectedKeys) {
              projected[key] = r[key];
            }
            return projected;
          });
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
    hall_rota_links: makeTable("hall_rota_links"),
    audit_events: makeTable("audit_events"),
  };

  return {
    db: { system } as never,
    system: system as never,
    tables,
    listCalls,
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
  const riversideBridgeSecret = randomBytes(16).toString("hex");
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
    setOutboundDnsResolver(resolveNodeDnsRecords);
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
          congregationName: "Lakeside South",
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
          peerId: "riverside",
          hallUid: "hall_riverside",
          hallName: "Shared Hall",
          displayName: "Riverside Congregation",
          role: "host",
          platform: "wordpress",
          baseUrl: "https://riverside.example/wp-json/clm-hall-bridge/v1",
          secretEncrypted: encryptEnvelope(riversideBridgeSecret, { purpose: "hall-bridge.secret", recordId: "riverside" }, dataKeyBuf),
          revokedAt: null,
        },
        {
          id: 31,
          peerId: "westside",
          hallUid: "hall_riverside",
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
    expect(legacySharedLabel([{ id: 1, name: "Riverside" }])).toBe("Riverside");
    expect(legacySharedLabel([{ id: 1, name: "Riverside" }, { id: 2, name: "West" }])).toBe(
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
        { peerId: "riverside", displayName: "Riverside", revokedAt: null },
        { peerId: "lakeside-south", displayName: "Lakeside South", revokedAt: null },
        { peerId: "old", displayName: "Revoked", revokedAt: "2026-01-01T00:00:00Z" },
      ],
      "lakeside-south",
    );
    expect(congIndex.items).toHaveLength(2);
    expect(congIndex.items[0]).toEqual({ id: 1, name: "Riverside", peerId: "riverside" });
    expect(congIndex.items[1]).toEqual({ id: 2, name: "Westside", peerId: "west" });

    const plan = buildHallDutyPlanResponse({
      canEdit: true,
      ownPeerId: "lakeside-south",
      ownCongName: "Lakeside South",
      participantGroupLabel: "Group 2",
      from: "2026-10-14",
      thisWeek: "2026-10-18",
      weekCount: 3,
      groups,
      congIndex,
      dutyRows: [
        { weekStart: "2026-10-12", duty: "cleaning", holderPeerId: "lakeside-south", localGroupLabel: null },
        { weekStart: "2026-10-12", duty: "gardening", holderPeerId: "riverside", localGroupLabel: null },
        { weekStart: "2026-10-19", duty: "cleaning", holderPeerId: "lakeside-south", localGroupLabel: "Group 1" },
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
      label: "Lakeside South (unassigned)",
      congregationId: null,
    });
    expect(plan.weeks[0]?.gardening).toEqual({
      groupId: null,
      shared: true,
      label: "Riverside",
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
          hallUid: "hall_riverside",
          weekStart: "2026-10-12",
          duty: "gardening",
          holderPeerId: "riverside",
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

    // Valid PUT: assign cleaning to group 1, keep gardening as "shared" (riverside)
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
    expect(noCards.listCalls.hall_bridge_cards).toEqual([
      {
        where: { active: true },
        limit: 1,
        columns: { id: true },
      },
    ]);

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
    // Admin devices short-circuit and do not query hall_bridge_cards at all.
    expect(noCards.listCalls.hall_bridge_cards).toHaveLength(1);

    const withCards = seedBase({
      hall_bridge_cards: [
        {
          id: 50,
          bridgeCardId: "card_lighting",
          hallUid: "hall_riverside",
          code: "TIC-EL-1",
          title: "Lighting",
          category: "electrical",
          frequencyMonths: 12,
          scheduledMonthsJson: "[12]",
          isHighRisk: true,
          defaultHolderPeerId: "lakeside-south",
          remindersJson: JSON.stringify(["Large reminder payload"]),
          checklistJson: JSON.stringify([{ heading: "TEST", items: [{ id: "1", text: "X".repeat(2000) }] }]),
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
    expect(withCards.listCalls.hall_bridge_cards).toEqual([
      {
        where: { active: true },
        limit: 1,
        columns: { id: true },
      },
    ]);
  });

  it("projects only rendered scalar columns in WorkspaceHallPage without fetching blobs or secrets", async () => {
    interface VNode {
      type: string | symbol | ((props: Record<string, unknown>) => unknown);
      props: Record<string, unknown>;
    }
    const FRAGMENT = Symbol("Fragment");
    const h = (
      type: VNode["type"],
      props: Record<string, unknown> | null,
      ...children: unknown[]
    ): VNode => ({
      type,
      props: {
        ...(props ?? {}),
        children: children.length === 1 ? children[0] : children,
      },
    });
    const VOID_TAGS = new Set(["input", "br", "hr", "img", "meta", "link"]);
    const escapeHtml = (value: string) =>
      value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
    const renderToHtml = (node: unknown): string => {
      if (node === null || node === undefined || typeof node === "boolean") return "";
      if (typeof node === "string" || typeof node === "number") return escapeHtml(String(node));
      if (Array.isArray(node)) return node.map((child) => renderToHtml(child)).join("");
      const vnode = node as VNode;
      if (vnode.type === FRAGMENT) return renderToHtml(vnode.props.children);
      if (typeof vnode.type === "function") return renderToHtml(vnode.type(vnode.props));
      const tag = String(vnode.type);
      let attrs = "";
      for (const [rawKey, rawVal] of Object.entries(vnode.props)) {
        if (
          rawKey === "children" ||
          rawKey === "key" ||
          rawVal === undefined ||
          rawVal === null ||
          rawVal === false
        ) {
          continue;
        }
        const key =
          rawKey === "className"
            ? "class"
            : rawKey === "defaultValue"
              ? "value"
              : rawKey;
        if (rawVal === true) {
          attrs += ` ${key}`;
        } else if (typeof rawVal === "object") {
          attrs += ` ${key}="${escapeHtml(String((rawVal as { __action?: string }).__action ?? ""))}"`;
        } else {
          attrs += ` ${key}="${escapeHtml(String(rawVal))}"`;
        }
      }
      if (VOID_TAGS.has(tag)) return `<${tag}${attrs} />`;
      return `<${tag}${attrs}>${renderToHtml(vnode.props.children)}</${tag}>`;
    };

    const filePath = resolve(process.cwd(), "sp/app/workspace/hall/page.tsx");
    const source = readFileSync(filePath, "utf8");
    const transformed = await transformWithOxc(source, filePath, {
      lang: "tsx",
      jsx: {
        runtime: "classic",
        pragma: "__h",
        pragmaFrag: "__Fragment",
      },
    });
    const body = transformed.code
      .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
      .replace(/export\s+const\s+/g, "const ")
      .replace(
        /export\s+default\s+async\s+function\s+WorkspaceHallPage/,
        "async function WorkspaceHallPage",
      );

    const factory = new Function(
      "__h",
      "__Fragment",
      "AppShell",
      "CardHeader",
      "Link",
      "useFormState",
      "assignHallDutyLocalGroup",
      "createHallBridgePairingCode",
      "createOrRotateHallRotaLink",
      "disableHallRotaLink",
      "joinHallBridge",
      "reassignHallBridgeHolder",
      "revokeHallBridgePeer",
      "syncHallBridgeNow",
      "syncHallRotaLink",
      "WorkspaceSubnav",
      `${body}\nreturn WorkspaceHallPage;`,
    );
    const AppShell = (props: Record<string, unknown>) => h(FRAGMENT, null, props.children);
    const CardHeader = (props: Record<string, unknown>) =>
      h(
        "div",
        { className: "card-header" },
        h(
          "div",
          { className: "card-header-main" },
          h(
            "div",
            { className: "card-header-title-row" },
            h(
              props.headingLevel === 2 ? "h2" : props.headingLevel === 4 ? "h4" : "h3",
              null,
              props.title,
            ),
            props.badges ? h("div", { className: "card-header-badges" }, props.badges) : null,
          ),
          props.subtitle
            ? h("p", { className: "eyebrow-note card-header-subtitle" }, props.subtitle)
            : null,
        ),
        props.actions ? h("div", { className: "card-header-actions" }, props.actions) : null,
      );
    const Link = (props: Record<string, unknown>) => h("a", props, props.children);
    const WorkspaceSubnav = (props: Record<string, unknown>) =>
      h("nav", { className: "subnav-pills", "data-active": props.active });
    const useFormState = () => ({ pending: false, error: null, result: null, values: {} });
    const WorkspaceHallPage = factory(
      h,
      FRAGMENT,
      AppShell,
      CardHeader,
      Link,
      useFormState,
      { __action: "assignHallDutyLocalGroup" },
      { __action: "createHallBridgePairingCode" },
      { __action: "createOrRotateHallRotaLink" },
      { __action: "disableHallRotaLink" },
      { __action: "joinHallBridge" },
      { __action: "reassignHallBridgeHolder" },
      { __action: "revokeHallBridgePeer" },
      { __action: "syncHallBridgeNow" },
      { __action: "syncHallRotaLink" },
      WorkspaceSubnav,
    ) as (props: { db: unknown }) => Promise<unknown>;

    const mock = createMockDb({
      hall_bridge_peers: [
        {
          id: 30,
          peerId: "riverside",
          hallUid: "hall_riverside",
          hallName: "Shared Hall",
          displayName: "Riverside Congregation",
          role: "host",
          platform: "wordpress",
          baseUrl: "https://riverside.example/wp-json/clm-hall-bridge/v1",
          secretEncrypted: "SECRET_BLOB_SHOULD_NOT_BE_PROJECTED",
          lastSyncAt: "2026-12-28T10:00:00.000Z",
          revokedAt: null,
          createdAt: "2026-12-01T00:00:00.000Z",
        },
        {
          id: 31,
          peerId: "old-peer",
          hallUid: "hall_riverside",
          hallName: "Shared Hall",
          displayName: "Revoked Peer",
          role: "partner",
          platform: "spacefast",
          baseUrl: "https://old.example/clm-hall-bridge/v1",
          secretEncrypted: "REVOKED_SECRET_BLOB",
          lastSyncAt: null,
          revokedAt: "2026-12-15T00:00:00.000Z",
          createdAt: "2026-11-01T00:00:00.000Z",
        },
      ],
      hall_bridge_duties: [
        {
          id: 40,
          dutyKey: "2026-12-28:cleaning",
          hallUid: "hall_riverside",
          weekStart: "2026-12-28",
          duty: "cleaning",
          holderPeerId: "lakeside-south",
          localGroupLabel: "Group 1",
          rowVersion: 3,
          updatedAtIso: "2026-12-20T00:00:00.000Z",
        },
      ],
      hall_bridge_cards: [
        {
          id: 50,
          bridgeCardId: "card_lighting",
          hallUid: "hall_riverside",
          code: "TIC-EL-1",
          title: "Lighting Inspection",
          category: "electrical",
          frequencyMonths: 12,
          scheduledMonthsJson: "[12]",
          isHighRisk: true,
          defaultHolderPeerId: "lakeside-south",
          remindersJson: "[\"REMINDER_BLOB_UNPROJECTED\"]",
          checklistJson: "[{\"heading\":\"CHECKLIST_BLOB_UNPROJECTED\",\"items\":[]}]",
          active: true,
          sortOrder: 1,
          rowVersion: 4,
          updatedAtIso: "2026-12-20T00:00:00.000Z",
        },
      ],
      hall_bridge_assignments: [
        {
          id: 60,
          bridgeAssignmentId: "assign_2026_12",
          hallUid: "hall_riverside",
          bridgeCardId: "card_lighting",
          code: "TIC-EL-1",
          scheduledMonth: "2026-12",
          holderPeerId: "riverside",
          previousHolderPeerId: "lakeside-south",
          status: "in_progress",
          checklistStateJson: "{\"CHECKLIST_STATE_BLOB_UNPROJECTED\":true}",
          repairNotes: "REPAIR_NOTES_BLOB_UNPROJECTED",
          rowVersion: 2,
          updatedAtIso: "2026-12-21T00:00:00.000Z",
        },
      ],
    });

    const vnode = await WorkspaceHallPage({ db: mock.db });
    const html = renderToHtml(vnode);

    expect(mock.listCalls.hall_bridge_peers).toEqual([
      {
        orderBy: { createdAt: "desc" },
        limit: 20,
        columns: {
          id: true,
          peerId: true,
          displayName: true,
          role: true,
          platform: true,
          hallName: true,
          lastSyncAt: true,
          revokedAt: true,
        },
      },
    ]);
    expect(mock.listCalls.hall_bridge_duties).toEqual([
      {
        orderBy: { weekStart: "asc" },
        limit: 100,
        columns: {
          id: true,
          hallUid: true,
          dutyKey: true,
          weekStart: true,
          duty: true,
          holderPeerId: true,
          localGroupLabel: true,
          rowVersion: true,
        },
      },
    ]);
    expect(mock.listCalls.hall_bridge_cards).toEqual([
      {
        orderBy: { sortOrder: "asc" },
        limit: 100,
        columns: {
          id: true,
          bridgeCardId: true,
          code: true,
          title: true,
          defaultHolderPeerId: true,
          rowVersion: true,
          isHighRisk: true,
        },
      },
    ]);
    expect(mock.listCalls.hall_bridge_assignments).toEqual([
      {
        orderBy: { scheduledMonth: "desc" },
        limit: 100,
        columns: {
          id: true,
          bridgeAssignmentId: true,
          code: true,
          scheduledMonth: true,
          holderPeerId: true,
          previousHolderPeerId: true,
          rowVersion: true,
          status: true,
        },
      },
    ]);

    // Ensure no blob or secret fields are requested in any projection.
    expect(mock.listCalls.hall_bridge_peers[0]?.columns).not.toHaveProperty("secretEncrypted");
    expect(mock.listCalls.hall_rota_links[0]?.columns).not.toHaveProperty("tokenHash");
    expect(mock.listCalls.hall_bridge_cards[0]?.columns).not.toHaveProperty("checklistJson");
    expect(mock.listCalls.hall_bridge_cards[0]?.columns).not.toHaveProperty("remindersJson");
    expect(mock.listCalls.hall_bridge_cards[0]?.columns).not.toHaveProperty("scheduledMonthsJson");
    expect(mock.listCalls.hall_bridge_assignments[0]?.columns).not.toHaveProperty("checklistStateJson");
    expect(mock.listCalls.hall_bridge_assignments[0]?.columns).not.toHaveProperty("repairNotes");

    // Verify rendered HTML preserves all displayed fields and omits revoked peer & blobs.
    expect(html).toContain("Linked congregations (1)");
    expect(html).toContain("Riverside Congregation");
    expect(html).toContain("synced 2026-12-28T10:00:00.000Z");
    expect(html).not.toContain("Revoked Peer");
    expect(html).toContain("2026-12-28 · cleaning");
    expect(html).toContain("Local: Group 1");
    expect(html).toContain('value="2026-12-28:cleaning"');
    expect(html).toContain("TIC-EL-1 — Lighting Inspection");
    expect(html).toContain("High risk");
    expect(html).toContain('value="card_lighting"');
    expect(html).toContain("TIC-EL-1 · 2026-12");
    expect(html).toContain("(was lakeside-south)");
    expect(html).toContain("in_progress");
    expect(html).toContain('value="assign_2026_12"');
    expect(html).not.toContain("undefined");
  });

  it("formats maintenance overview, dueCards, checklist progress, and handles checklist + complete routes", async () => {
    const currentMonth = new Date().toISOString().slice(0, 7);
    const currentMonthNum = Number(currentMonth.slice(5, 7));

    const cardRow = {
      id: 60,
      bridgeCardId: "card-lighting",
      hallUid: "hall_riverside",
      code: "TIC-EL-1",
      title: "Lighting",
      category: "electrical",
      frequencyMonths: 12,
      scheduledMonthsJson: JSON.stringify([currentMonthNum]),
      isHighRisk: true,
      defaultHolderPeerId: "lakeside-south",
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
      hallUid: "hall_riverside",
      bridgeCardId: "card-lighting",
      code: "TIC-EL-1",
      scheduledMonth: currentMonth,
      dueDate: `${currentMonth}-28`,
      holderPeerId: "lakeside-south",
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

    const congIndex = buildHallCongregations([], "lakeside-south");
    expect(MAINTENANCE_CATEGORIES).toHaveLength(8);
    expect(formatMaintenanceCard(cardRow, congIndex, "lakeside-south").categoryLabel).toBe("Electrical");
    expect(formatMaintenanceAssignment(asgRow, cardRow, { ownPeerId: "lakeside-south", ownCongName: "Lakeside South", isManager: true, congIndex }).progressTotal).toBe(2);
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

  it("enforces 404, 403 holder, 409 open-status, nullable cardRow, and non-fatal enqueue fallback parity on checklist and complete routes", async () => {
    const baseAsg = {
      id: 71,
      bridgeAssignmentId: "asg-parity-1",
      hallUid: "hall_riverside",
      bridgeCardId: "card-missing",
      code: "TIC-EL-5",
      scheduledMonth: "2026-12",
      dueDate: "2026-12-28",
      holderPeerId: "lakeside-south",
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

    const otherHolderAsg = {
      ...baseAsg,
      id: 72,
      bridgeAssignmentId: "asg-other-holder",
      holderPeerId: "riverside",
    };

    const closedAsg = {
      ...baseAsg,
      id: 73,
      bridgeAssignmentId: "asg-closed",
      status: "completed" as const,
      completedDate: "2026-12-10",
    };

    const mock = seedBase({
      hall_bridge_cards: [],
      hall_bridge_assignments: [baseAsg, otherHolderAsg, closedAsg],
    });

    // Non-admin complete rejects with 403 BEFORE body parsing (even on invalid JSON)
    const nonAdminBadBody = await postComplete(
      makeSignedRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/maintenance/assignments/asg-parity-1/complete",
        params: { id: "asg-parity-1" },
        body: "{not-json",
        deviceUid: "dev_pub_01",
        accessToken: pubToken,
        privateKey: pubKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(nonAdminBadBody.status).toBe(403);
    expect(jsonBody(nonAdminBadBody)).toMatchObject({
      code: "clm_forbidden",
      message: "Only a maintenance manager can complete assignments.",
    });

    // 404 on both routes
    const check404 = await postChecklist(
      makeSignedRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/maintenance/assignments/asg-unknown/checklist",
        params: { id: "asg-unknown" },
        body: JSON.stringify({ itemId: "s1-i1", status: "done" }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(check404.status).toBe(404);
    expect(jsonBody(check404)).toMatchObject({
      code: "clm_not_found",
      message: "Maintenance assignment not found.",
    });

    const complete404 = await postComplete(
      makeSignedRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/maintenance/assignments/asg-unknown/complete",
        params: { id: "asg-unknown" },
        body: JSON.stringify({ completedDate: "2026-12-15" }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(complete404.status).toBe(404);
    expect(jsonBody(complete404)).toMatchObject({
      code: "clm_not_found",
      message: "Maintenance assignment not found.",
    });

    // 403 holderPeerId mismatch on both routes
    const check403 = await postChecklist(
      makeSignedRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/maintenance/assignments/asg-other-holder/checklist",
        params: { id: "asg-other-holder" },
        body: JSON.stringify({ itemId: "s1-i1", status: "done" }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(check403.status).toBe(403);
    expect(jsonBody(check403)).toMatchObject({
      code: "clm_forbidden",
      message: "This assignment is currently held by another congregation.",
    });

    const complete403 = await postComplete(
      makeSignedRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/maintenance/assignments/asg-other-holder/complete",
        params: { id: "asg-other-holder" },
        body: JSON.stringify({ completedDate: "2026-12-15" }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(complete403.status).toBe(403);
    expect(jsonBody(complete403)).toMatchObject({
      code: "clm_forbidden",
      message: "This assignment is currently held by another congregation.",
    });

    // 409 open-status guard with route-specific messages
    const check409 = await postChecklist(
      makeSignedRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/maintenance/assignments/asg-closed/checklist",
        params: { id: "asg-closed" },
        body: JSON.stringify({ itemId: "s1-i1", status: "done" }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(check409.status).toBe(409);
    expect(jsonBody(check409)).toMatchObject({
      code: "clm_invalid_status",
      message: "Checklist items can only be updated on open assignments.",
    });

    const complete409 = await postComplete(
      makeSignedRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/maintenance/assignments/asg-closed/complete",
        params: { id: "asg-closed" },
        body: JSON.stringify({ completedDate: "2026-12-15" }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(complete409.status).toBe(409);
    expect(jsonBody(complete409)).toMatchObject({
      code: "clm_invalid_status",
      message: "Only open assignments can be completed.",
    });

    // Enqueue failure fallback (non-fatal) + nullable cardRow on both routes
    const enqueueSpy = vi
      .spyOn(hallBridgePushJob, "enqueue")
      .mockRejectedValue(new Error("queue unavailable"));

    const checkOk = await postChecklist(
      makeSignedRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/maintenance/assignments/asg-parity-1/checklist",
        params: { id: "asg-parity-1" },
        body: JSON.stringify({ itemId: "s1-i1", status: "done" }),
        deviceUid: "dev_pub_01",
        accessToken: pubToken,
        privateKey: pubKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(checkOk.status).toBe(200);
    const checkBody = jsonBody(checkOk);
    expect(checkBody.status).toBe("in_progress");
    expect(checkBody.rowVersion).toBe(2);
    expect(checkBody.cardCode).toBe("TIC-EL-5");
    expect(checkBody.canComplete).toBe(false);
    expect(enqueueSpy).toHaveBeenLastCalledWith(
      { hallUid: "hall_riverside", bridgeAssignmentId: "asg-parity-1" },
      { key: "asg:asg-parity-1" },
    );

    const completeOk = await postComplete(
      makeSignedRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/maintenance/assignments/asg-parity-1/complete",
        params: { id: "asg-parity-1" },
        body: JSON.stringify({ completedDate: "2026-12-16", repairNotes: "Done without card row" }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(completeOk.status).toBe(200);
    const completeBody = jsonBody(completeOk);
    expect(completeBody.status).toBe("completed");
    expect(completeBody.rowVersion).toBe(3);
    expect(completeBody.cardCode).toBe("TIC-EL-5");
    expect(completeBody.repairNotes).toBe("Done without card row");
    expect(enqueueSpy).toHaveBeenCalledTimes(2);
    expect(enqueueSpy).toHaveBeenLastCalledWith(
      { hallUid: "hall_riverside", bridgeAssignmentId: "asg-parity-1" },
      { key: "asg:asg-parity-1" },
    );
  });

  it("scopes non-manager assignment queries via composite index, skips cancelled rows before formatting, and parses each card JSON at most once", async () => {
    const currentMonth = new Date().toISOString().slice(0, 7);
    const currentMonthNum = Number(currentMonth.slice(5, 7));

    // 1. Unit parity: formatMaintenanceAssignment with parsedCard matches cardRow without re-parsing
    const sampleCard = {
      id: 200,
      bridgeCardId: "card-parity",
      hallUid: "hall_riverside",
      code: "TIC-EL-9",
      title: "Panel Check",
      category: "Electrical",
      frequencyMonths: 6,
      scheduledMonthsJson: JSON.stringify([currentMonthNum]),
      isHighRisk: true,
      defaultHolderPeerId: "lakeside-south",
      remindersJson: JSON.stringify(["Lock out breaker"]),
      checklistJson: JSON.stringify([
        {
          heading: "MAIN",
          items: [{ id: "m1", text: "Inspect breaker" }],
          notes: ["Log voltage"],
        },
      ]),
      active: true,
      sortOrder: 1,
      rowVersion: 2,
      updatedAtIso: "2026-12-01T09:00:00.000Z",
    };
    const sampleAsg = {
      id: 201,
      bridgeAssignmentId: "asg-parity",
      hallUid: "hall_riverside",
      bridgeCardId: "card-parity",
      code: "TIC-EL-9",
      scheduledMonth: currentMonth,
      dueDate: `${currentMonth}-28`,
      holderPeerId: "lakeside-south",
      previousHolderPeerId: null,
      status: "in_progress" as const,
      checklistStateJson: JSON.stringify({
        m1: { status: "done", updatedAt: "2026-12-02T10:00:00.000Z" },
      }),
      completedDate: null,
      durationMinutes: null,
      volunteerCount: null,
      repairNotes: "",
      completedAtIso: null,
      recordedAtIso: null,
      rowVersion: 1,
      updatedAtIso: "2026-12-02T10:00:00.000Z",
    };
    const congIndex = buildHallCongregations([], "lakeside-south");
    const formattedCard = formatMaintenanceCard(sampleCard, congIndex, "lakeside-south");
    const fromCardRow = formatMaintenanceAssignment(sampleAsg, sampleCard, {
      ownPeerId: "lakeside-south",
      ownCongName: "Lakeside South",
      isManager: true,
      congIndex,
    });
    const unitParseSpy = vi.spyOn(JSON, "parse");
    const fromParsedCard = formatMaintenanceAssignment(sampleAsg, null, {
      ownPeerId: "lakeside-south",
      ownCongName: "Lakeside South",
      isManager: true,
      congIndex,
      parsedCard: formattedCard,
    });
    // Only checklistStateJson should be parsed when parsedCard is provided.
    expect(unitParseSpy).toHaveBeenCalledTimes(1);
    expect(fromParsedCard).toEqual(fromCardRow);
    unitParseSpy.mockClear();

    const dueFromRaw = computeDueCards([sampleCard], [], currentMonth);
    unitParseSpy.mockClear();
    const dueFromCache = computeDueCards([sampleCard], [], currentMonth, {
      "c:card-parity": formattedCard.scheduledMonths,
    });
    expect(unitParseSpy).toHaveBeenCalledTimes(0);
    expect(dueFromCache).toEqual(dueFromRaw);
    unitParseSpy.mockRestore();

    // 2. Integration: 100 cards + 200 assignments (4 open own, 50 cancelled, 146 other/completed)
    const cards: Row[] = Array.from({ length: 100 }, (_, i) => ({
      id: 300 + i,
      bridgeCardId: `card-${String(i + 1).padStart(3, "0")}`,
      hallUid: "hall_riverside",
      code: `TIC-M-${i + 1}`,
      title: `Card ${i + 1}`,
      category: i % 2 === 0 ? "electrical" : "building",
      frequencyMonths: 12,
      scheduledMonthsJson: JSON.stringify([currentMonthNum]),
      isHighRisk: i % 4 === 0,
      defaultHolderPeerId: i % 2 === 0 ? "lakeside-south" : "riverside",
      remindersJson: JSON.stringify([`Reminder ${i + 1}`]),
      checklistJson: JSON.stringify([
        {
          heading: "CHECK",
          items: [{ id: `c${i + 1}-i1`, text: `Inspect item ${i + 1}` }],
          notes: [],
        },
      ]),
      active: true,
      sortOrder: i + 1,
      rowVersion: 1,
      updatedAtIso: "2026-12-01T09:00:00.000Z",
    }));

    const cancelledStateSentinel = JSON.stringify({
      cancelledSentinel: { status: "done", updatedAt: "2026-12-01T00:00:00.000Z" },
    });
    const otherPeerStateSentinel = JSON.stringify({
      otherPeerSentinel: { status: "done", updatedAt: "2026-12-01T00:00:00.000Z" },
    });

    const assignments: Row[] = Array.from({ length: 200 }, (_, i) => {
      const isOwnOpen = i < 4;
      const isCancelled = !isOwnOpen && i < 54;
      const holderPeerId = isOwnOpen ? "lakeside-south" : i < 120 ? "riverside" : "lakeside-south";
      const status = isOwnOpen
        ? i % 2 === 0
          ? "assigned"
          : "in_progress"
        : isCancelled
          ? "cancelled"
          : holderPeerId === "lakeside-south"
            ? "completed"
            : "assigned";
      return {
        id: 1000 + i,
        bridgeAssignmentId: `asg-${String(i + 1).padStart(3, "0")}`,
        hallUid: "hall_riverside",
        bridgeCardId: `card-${String((i % 100) + 1).padStart(3, "0")}`,
        code: `TIC-M-${(i % 100) + 1}`,
        scheduledMonth: i < 40 ? currentMonth : "2026-11",
        dueDate: `${currentMonth}-28`,
        holderPeerId,
        previousHolderPeerId: null,
        status,
        checklistStateJson: isCancelled
          ? cancelledStateSentinel
          : isOwnOpen
            ? "{}"
            : otherPeerStateSentinel,
        completedDate: status === "completed" ? "2026-11-20" : null,
        durationMinutes: status === "completed" ? 30 : null,
        volunteerCount: status === "completed" ? 2 : null,
        repairNotes: "",
        completedAtIso: null,
        recordedAtIso: null,
        rowVersion: 1,
        updatedAtIso: "2026-12-01T09:05:00.000Z",
      };
    });

    const mock = seedBase({
      hall_bridge_cards: cards,
      hall_bridge_assignments: assignments,
    });
    const listAssignmentsSpy = vi.spyOn(
      (mock.system as { hall_bridge_assignments: { list: (opts?: ListOpts) => Promise<Row[]> } })
        .hall_bridge_assignments,
      "list",
    );

    // Non-manager request: uses composite index filter & parses 100*3 card JSONs + 4 open own states (+ 1 auth scopesJson)
    const nonMgrParseSpy = vi.spyOn(JSON, "parse");
    const pubRes = await getMaintenance(
      makeSignedRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/maintenance",
        deviceUid: "dev_pub_01",
        accessToken: pubToken,
        privateKey: pubKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    const nonMgrParsedInputs = nonMgrParseSpy.mock.calls.map((c) => c[0]);
    nonMgrParseSpy.mockRestore();

    expect(pubRes.status).toBe(200);
    expect(listAssignmentsSpy).toHaveBeenCalledTimes(1);
    expect(listAssignmentsSpy).toHaveBeenLastCalledWith({
      where: {
        holderPeerId: "lakeside-south",
        status: { in: ["assigned", "in_progress"] },
      },
      orderBy: { scheduledMonth: "desc" },
      limit: 200,
    });
    const pubBody = jsonBody(pubRes);
    expect(pubBody.isManager).toBe(false);
    expect(pubBody.cards).toHaveLength(100);
    expect(pubBody.myAssignments).toHaveLength(4);
    expect(pubBody.managedAssignments).toEqual([]);
    expect(pubBody.dueCards).toEqual([]);
    // 1 auth scopesJson + 100*(scheduledMonthsJson + remindersJson + checklistJson) + 4 checklistStateJson = 305
    expect(nonMgrParsedInputs).toHaveLength(305);
    expect(nonMgrParsedInputs).not.toContain(cancelledStateSentinel);
    expect(nonMgrParsedInputs).not.toContain(otherPeerStateSentinel);

    // Manager request: unfiltered list, skips 50 cancelled rows before formatting, zero redundant card JSON parses
    listAssignmentsSpy.mockClear();
    const mgrParseSpy = vi.spyOn(JSON, "parse");
    const adminRes = await getMaintenance(
      makeSignedRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/maintenance",
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    const mgrParsedInputs = mgrParseSpy.mock.calls.map((c) => c[0]);
    mgrParseSpy.mockRestore();

    expect(adminRes.status).toBe(200);
    expect(listAssignmentsSpy).toHaveBeenCalledTimes(1);
    expect(listAssignmentsSpy).toHaveBeenLastCalledWith({
      orderBy: { scheduledMonth: "desc" },
      limit: 200,
    });
    const adminBody = jsonBody(adminRes);
    expect(adminBody.isManager).toBe(true);
    expect(adminBody.cards).toHaveLength(100);
    expect(adminBody.myAssignments).toHaveLength(4);
    expect(adminBody.managedAssignments).toHaveLength(150);
    expect(adminBody.dueCards.length).toBeGreaterThan(0);
    // 1 auth scopesJson + 100*3 card JSONs + 150 non-cancelled checklistStateJson = 451
    expect(mgrParsedInputs).toHaveLength(451);
    expect(mgrParsedInputs).not.toContain(cancelledStateSentinel);
  });

  it("supports unified applyBridgeBatchToDb conflict tracking, signed outbound push, and rota-link purge", async () => {
    const mock = seedBase({
      hall_bridge_duties: [
        {
          id: 80,
          dutyKey: "2026-10-12:cleaning",
          hallUid: "hall_riverside",
          weekStart: "2026-10-12",
          duty: "cleaning",
          holderPeerId: "riverside",
          localGroupLabel: null,
          rowVersion: 3,
          updatedAtIso: "2026-10-10T00:00:00.000Z",
        },
        {
          id: 81,
          dutyKey: "2026-10-12:gardening",
          hallUid: "hall_riverside",
          weekStart: "2026-10-12",
          duty: "gardening",
          holderPeerId: "lakeside-south",
          localGroupLabel: null,
          rowVersion: 1,
          updatedAtIso: "2026-10-10T00:00:00.000Z",
        },
      ],
    });

    // trackConflicts: true records stale rowVersion conflict
    const pushApply = await applyBridgeBatchToDb(
      mock.system,
      "hall_riverside",
      {
        hallDuties: [
          {
            weekStart: "2026-10-12",
            duty: "cleaning",
            holderPeerId: "lakeside-south",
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
    const pullApply = await applyBridgeBatchToDb(mock.system, "hall_riverside", {
      hallDuties: [
        {
          weekStart: "2026-10-12",
          duty: "cleaning",
          holderPeerId: "lakeside-south",
          rowVersion: 2,
          updatedAt: "2026-10-11T00:00:00.000Z",
        },
      ],
    });
    expect(pullApply.skipped).toBe(1);
    expect(pullApply.conflicts).toHaveLength(0);

    // pushBridgeChangesToPeers signs requests properly and treats 409 as delivered, 500 as throw
    setOutboundDnsResolver(async () => ["93.184.216.34"]);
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
      "lakeside-south",
      (payload, ctx, key) => {
        const expected = ctx.recordId === "riverside" ? riversideBridgeSecret : westBridgeSecret;
        expect(payload.length).toBeGreaterThan(0);
        expect(key.length).toBe(32);
        return expected;
      },
      {
        hallUid: "hall_riverside",
        hallDuties: [
          { weekStart: "2026-10-12", duty: "cleaning", holderPeerId: "lakeside-south", rowVersion: 4, updatedAt: "2026-10-12T00:00:00.000Z" },
        ],
      },
    );
    expect(pushResult).toEqual({ pushed: 1, conflicts: 1 });
    expect(fetchCalls).toHaveLength(2);
    const riversideCall = fetchCalls.find((c) => c.url.includes("riverside.example"))!;
    expect(
      verifyBridgeSignature(
        riversideBridgeSecret,
        "POST",
        "/wp-json/clm-hall-bridge/v1/sync/push",
        riversideCall.headers["x-clm-bridge-timestamp"] ?? "",
        riversideCall.headers["x-clm-bridge-nonce"] ?? "",
        riversideCall.body,
        riversideCall.headers["x-clm-bridge-signature"] ?? "",
      ),
    ).toBe(true);

    // 500 throws so Action Scheduler retries
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 500 }));
    await expect(
      pushBridgeChangesToPeers(
        mock.system,
        dataKeyBuf,
        "lakeside-south",
        () => riversideBridgeSecret,
        { hallUid: "hall_riverside", hallDuties: [] },
      ),
    ).rejects.toThrow(/HTTP 500/);

    // syncHallRotaLink purges cleared duty where WP returns null
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        congregation: "Riverside",
        weeks: [{ weekStart: "2026-10-12", cleaning: "Riverside", gardening: null }],
      }),
    }));
    const runSync = syncHallRotaLink as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: { rotaLinkUrl: string },
    ) => Promise<{ ok: boolean; removed: number }>;
    const syncRes = await runSync(
      { db: mock.db, user: { id: 1 } },
      { rotaLinkUrl: `https://riverside.example/clm/hall-rota/#k=${"A".repeat(43)}` },
    );
    expect(syncRes.ok).toBe(true);
    expect(syncRes.removed).toBe(1);
    expect(mock.tables.hall_bridge_duties.map((r) => r.dutyKey)).toEqual(["2026-10-12:cleaning"]);
  });

  it("fans out peer pushes in bounded batches of 5 with AbortSignal timeouts and preserves 409/500 handling", async () => {
    setOutboundDnsResolver(async () => ["93.184.216.34"]);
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
    // Add a revoked peer and an empty-baseUrl peer that must be filtered out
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
        peerId: "peer-empty",
        displayName: "Empty Base URL Peer",
        role: "partner",
        baseUrl: "   ",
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
      "lakeside-south",
      (_payload, ctx) => `secret-${ctx.recordId.replace("peer-", "")}`,
      {
        hallUid: "hall_fanout",
        hallDuties: [
          {
            weekStart: "2026-10-12",
            duty: "cleaning",
            holderPeerId: "lakeside-south",
            rowVersion: 1,
            updatedAt: "2026-10-12T00:00:00.000Z",
          },
        ],
      },
    );
    const elapsedMs = Date.now() - startedAt;

    expect(res).toEqual({ pushed: 10, conflicts: 0 });
    expect(requestedUrls).toHaveLength(10);
    expect(requestedUrls.some((u) => u.includes("revoked.example"))).toBe(false);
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
        "lakeside-south",
        () => "shared-secret",
        { hallUid: "hall_fanout", hallDuties: [] },
      ),
    ).rejects.toThrow(/peer-3: HTTP 500.*peer-4: Outbound request timed out\./);
    expect(attempted).toHaveLength(10);
  });

  it("reads workspace_settings and bridge entity tables concurrently in hallBridgePushJob", async () => {
    setOutboundDnsResolver(async () => ["93.184.216.34"]);
    const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const mock = createMockDb({
      workspace_settings: [
        {
          id: 1,
          singletonKey: "default",
          congregationName: "Lakeside South",
        },
      ],
      hall_bridge_peers: [
        {
          id: 10,
          hallUid: "hall_parallel",
          peerId: "riverside",
          displayName: "Riverside",
          role: "host",
          baseUrl: "https://riverside.example/wp-json/clm-hall-bridge/v1",
          secretEncrypted: encryptEnvelope(
            riversideBridgeSecret,
            { purpose: BRIDGE_SECRET_PURPOSE, recordId: "riverside" },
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
          holderPeerId: "lakeside-south",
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
          holderPeerId: "lakeside-south",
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

  it("scopes GET /clm-mobile/v1/hall-duties to the requested window even with 160+ historical weeks", async () => {
    const baseMonday = "2023-01-02";
    const historicalDuties: Row[] = [];
    let rowId = 1000;
    // Seed 160 historical weeks (320 rows, exceeding the old 300-row limit)
    for (let w = 0; w < 160; w += 1) {
      const ws = addDaysIso(baseMonday, w * 7);
      historicalDuties.push(
        {
          id: rowId++,
          dutyKey: `${ws}:cleaning`,
          hallUid: "hall_riverside",
          weekStart: ws,
          duty: "cleaning",
          holderPeerId: "lakeside-south",
          localGroupLabel: "Group 1",
          rowVersion: 1,
          updatedAtIso: "2026-01-01T00:00:00.000Z",
        },
        {
          id: rowId++,
          dutyKey: `${ws}:gardening`,
          hallUid: "hall_riverside",
          weekStart: ws,
          duty: "gardening",
          holderPeerId: "riverside",
          localGroupLabel: null,
          rowVersion: 1,
          updatedAtIso: "2026-01-01T00:00:00.000Z",
        },
      );
    }

    // Target 4-week window after the 160 historical weeks
    const targetFrom = addDaysIso(baseMonday, 160 * 7);
    const targetWeek3 = addDaysIso(targetFrom, 3 * 7);
    const afterWindow = addDaysIso(targetFrom, 4 * 7);
    historicalDuties.push(
      {
        id: rowId++,
        dutyKey: `${targetFrom}:cleaning`,
        hallUid: "hall_riverside",
        weekStart: targetFrom,
        duty: "cleaning",
        holderPeerId: "lakeside-south",
        localGroupLabel: "Group 2",
        rowVersion: 2,
        updatedAtIso: "2026-10-01T00:00:00.000Z",
      },
      {
        id: rowId++,
        dutyKey: `${targetWeek3}:gardening`,
        hallUid: "hall_riverside",
        weekStart: targetWeek3,
        duty: "gardening",
        holderPeerId: "westside",
        localGroupLabel: null,
        rowVersion: 2,
        updatedAtIso: "2026-10-01T00:00:00.000Z",
      },
      {
        id: rowId++,
        dutyKey: `${afterWindow}:cleaning`,
        hallUid: "hall_riverside",
        weekStart: afterWindow,
        duty: "cleaning",
        holderPeerId: "riverside",
        localGroupLabel: null,
        rowVersion: 1,
        updatedAtIso: "2026-10-01T00:00:00.000Z",
      },
    );

    const mock = seedBase({ hall_bridge_duties: historicalDuties });
    const listSpy = vi.spyOn((mock.db as { system: { hall_bridge_duties: { list: (o?: ListOpts) => Promise<Row[]> } } }).system.hall_bridge_duties, "list");

    const res = await getHallDuties(
      makeSignedRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/hall-duties",
        query: [
          ["from", targetFrom],
          ["weeks", "4"],
        ],
        deviceUid: "dev_pub_01",
        accessToken: pubToken,
        privateKey: pubKey.privateKey,
      }),
      { db: mock.db } as never,
    );

    expect(res.status).toBe(200);
    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(listSpy).toHaveBeenCalledWith({
      where: {
        weekStart: {
          gte: targetFrom,
          lte: addDaysIso(targetFrom, 4 * 7 - 1),
        },
      },
      orderBy: { weekStart: "asc" },
      limit: 8,
    });

    const returnedRows = await listSpy.mock.results[0]?.value;
    expect(returnedRows.length).toBeLessThanOrEqual(8);
    expect(returnedRows).toHaveLength(2);

    const payload = jsonBody(res);
    expect(payload.weeks).toHaveLength(4);
    expect(payload.weeks[0]?.weekStart).toBe(targetFrom);
    expect(payload.weeks[0]?.cleaning?.label).toBe("Group 2");
    expect(payload.weeks[3]?.weekStart).toBe(targetWeek3);
    expect(payload.weeks[3]?.gardening?.label).toBe("Westside Congregation");
  });

  it("validates PUT weekStart before DB reads, skips no-op updates, deduplicates duplicate weeks, and preserves defaultHallUid fallback", async () => {
    const thisWeek = mondayOfDate(new Date().toISOString().slice(0, 10));
    const nextWeek = addDaysIso(thisWeek, 7);

    // 1. Invalid weekStart returns 400 before querying hall_bridge_duties
    const mockInvalid = seedBase();
    const invalidDutiesSpy = vi.spyOn(
      (mockInvalid.db as { system: { hall_bridge_duties: { list: (o?: ListOpts) => Promise<Row[]> } } }).system.hall_bridge_duties,
      "list",
    );
    const badStartRes = await putHallDuties(
      makeSignedRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/hall-duties",
        body: JSON.stringify({
          weeks: [{ weekStart: "2026-10-14", cleaning: 1, gardening: null }], // Wednesday, not Monday
        }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mockInvalid.db } as never,
    );
    expect(badStartRes.status).toBe(400);
    expect(invalidDutiesSpy).not.toHaveBeenCalled();

    // 2. No-op update skipping, localGroupLabel-only update, duplicate weekStart deduplication, and scoped 26-week refresh with 160+ historical weeks
    const historicalRows: Row[] = [];
    let rowId = 2000;
    const oldStart = addDaysIso(thisWeek, -165 * 7);
    for (let w = 0; w < 160; w += 1) {
      const ws = addDaysIso(oldStart, w * 7);
      historicalRows.push(
        {
          id: rowId++,
          dutyKey: `${ws}:cleaning`,
          hallUid: "hall_riverside",
          weekStart: ws,
          duty: "cleaning",
          holderPeerId: "lakeside-south",
          localGroupLabel: "Group 1",
          rowVersion: 1,
          updatedAtIso: "2025-01-01T00:00:00.000Z",
        },
        {
          id: rowId++,
          dutyKey: `${ws}:gardening`,
          hallUid: "hall_riverside",
          weekStart: ws,
          duty: "gardening",
          holderPeerId: "riverside",
          localGroupLabel: null,
          rowVersion: 1,
          updatedAtIso: "2025-01-01T00:00:00.000Z",
        },
      );
    }
    historicalRows.push(
      {
        id: 3001,
        dutyKey: `${thisWeek}:cleaning`,
        hallUid: "hall_riverside",
        weekStart: thisWeek,
        duty: "cleaning",
        holderPeerId: "lakeside-south",
        localGroupLabel: "Group 1",
        rowVersion: 2,
        updatedAtIso: "2026-10-01T00:00:00.000Z",
      },
      {
        id: 3002,
        dutyKey: `${thisWeek}:gardening`,
        hallUid: "hall_riverside",
        weekStart: thisWeek,
        duty: "gardening",
        holderPeerId: "riverside",
        localGroupLabel: null,
        rowVersion: 2,
        updatedAtIso: "2026-10-01T00:00:00.000Z",
      },
    );

    const mock = seedBase({ hall_bridge_duties: historicalRows });
    const dutiesApi = (mock.db as {
      system: {
        hall_bridge_duties: {
          list: (o?: ListOpts) => Promise<Row[]>;
          update: (id: number, patch: Record<string, unknown>) => Promise<Row>;
          create: (data: Record<string, unknown>) => Promise<Row>;
        };
      };
    }).system.hall_bridge_duties;
    const listSpy = vi.spyOn(dutiesApi, "list");
    const updateSpy = vi.spyOn(dutiesApi, "update");
    const createSpy = vi.spyOn(dutiesApi, "create");
    const enqueueSpy = vi.spyOn(hallBridgePushJob, "enqueue");

    // Re-submit unchanged duties -> 0 updates, 0 creates, 0 enqueues
    const noopRes = await putHallDuties(
      makeSignedRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/hall-duties",
        body: JSON.stringify({
          weeks: [{ weekStart: thisWeek, cleaning: 1, gardening: { congregationId: 1 } }],
        }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(noopRes.status).toBe(200);
    expect(updateSpy).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
    expect(enqueueSpy).not.toHaveBeenCalled();
    // Initial query used dutyKey: { in } and refresh query used 26-week range
    expect(listSpy).toHaveBeenNthCalledWith(1, {
      where: { dutyKey: { in: [`${thisWeek}:cleaning`, `${thisWeek}:gardening`] } },
      limit: 2,
    });
    expect(listSpy).toHaveBeenNthCalledWith(2, {
      where: {
        weekStart: {
          gte: thisWeek,
          lte: addDaysIso(thisWeek, 26 * 7 - 1),
        },
      },
      orderBy: { weekStart: "asc" },
      limit: 52,
    });
    // Post-write response accurately includes thisWeek despite 160+ historical weeks
    const noopBody = jsonBody(noopRes);
    expect(noopBody.weeks[0]?.weekStart).toBe(thisWeek);
    expect(noopBody.weeks[0]?.cleaning?.label).toBe("Group 1");
    expect(noopBody.weeks[0]?.gardening?.label).toBe("Riverside Congregation");

    // Duplicate weekStart entries: first sets Group 2 + creates nextWeek, second reverts thisWeek cleaning to Group 2 and sets nextWeek cleaning to Group 1
    updateSpy.mockClear();
    createSpy.mockClear();
    enqueueSpy.mockClear();
    const dupRes = await putHallDuties(
      makeSignedRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/hall-duties",
        body: JSON.stringify({
          weeks: [
            { weekStart: thisWeek, cleaning: 1, gardening: { congregationId: 1 } },
            { weekStart: thisWeek, cleaning: 2, gardening: { congregationId: 1 } }, // localGroupLabel changed -> 1 update, 0 push
            { weekStart: nextWeek, cleaning: 2, gardening: null },
            { weekStart: nextWeek, cleaning: 1, gardening: null }, // final choice -> 1 create, 1 push
          ],
        }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mock.db } as never,
    );
    expect(dupRes.status).toBe(200);
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
    expect(enqueueSpy).toHaveBeenCalledWith({
      hallUid: "hall_riverside",
      dutyKeys: [`${nextWeek}:cleaning`],
    });
    const dupBody = jsonBody(dupRes);
    expect(dupBody.weeks[0]?.cleaning?.label).toBe("Group 2");
    expect(dupBody.weeks[1]?.cleaning?.label).toBe("Group 1");

    // 3. defaultHallUid fallback via limit: 1 when no active peers and no matched duties exist
    const mockFallback = seedBase({
      hall_bridge_peers: [],
      hall_bridge_duties: [
        {
          id: 4001,
          dutyKey: `${oldStart}:cleaning`,
          hallUid: "hall_preserved_existing",
          weekStart: oldStart,
          duty: "cleaning",
          holderPeerId: "lakeside-south",
          localGroupLabel: "Group 1",
          rowVersion: 1,
          updatedAtIso: "2025-01-01T00:00:00.000Z",
        },
      ],
    });
    enqueueSpy.mockClear();
    const fallbackRes = await putHallDuties(
      makeSignedRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/hall-duties",
        body: JSON.stringify({
          weeks: [{ weekStart: thisWeek, cleaning: 1, gardening: null }],
        }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: mockFallback.db } as never,
    );
    expect(fallbackRes.status).toBe(200);
    const createdRow = mockFallback.tables.hall_bridge_duties.find(
      (r) => r.dutyKey === `${thisWeek}:cleaning`,
    );
    expect(createdRow?.hallUid).toBe("hall_preserved_existing");
    expect(enqueueSpy).toHaveBeenCalledWith({
      hallUid: "hall_preserved_existing",
      dutyKeys: [`${thisWeek}:cleaning`],
    });
  });

  it("batches 60-week PUT (120 duties) into <= 7 DB waves of 25 and enqueues one hallBridgePushJob per hallUid", async () => {
    const startWeek = mondayOfDate(new Date().toISOString().slice(0, 10));
    const mock = seedBase();

    // Instrument hall_bridge_duties and other tables to measure concurrent DB waves
    const waves: { table: string; op: string }[][] = [];
    let currentWave: { table: string; op: string }[] = [];
    let pending: (() => void)[] = [];
    let scheduled = false;

    function wrapWave<T>(table: string, op: string, fn: () => Promise<T>): Promise<T> {
      if (!scheduled) {
        scheduled = true;
        currentWave = [];
        waves.push(currentWave);
        setImmediate(() => {
          const run = pending;
          pending = [];
          scheduled = false;
          for (const cb of run) cb();
        });
      }
      currentWave.push({ table, op });
      return new Promise<T>((resolve, reject) => {
        pending.push(() => {
          fn().then(resolve, reject);
        });
      });
    }

    const rawSystem = (mock.db as { system: Record<string, Record<string, (...args: any[]) => Promise<any>>> }).system;
    const waveSystem: Record<string, Record<string, (...args: any[]) => Promise<any>>> = {};
    for (const [tableName, api] of Object.entries(rawSystem)) {
      waveSystem[tableName] = {
        list: (o?: ListOpts) => wrapWave(tableName, "list", () => api.list!(o)),
        get: (id: number) => wrapWave(tableName, "get", () => api.get!(id)),
        create: (d: Record<string, unknown>) => wrapWave(tableName, "create", () => api.create!(d)),
        update: (id: number, p: Record<string, unknown>) => wrapWave(tableName, "update", () => api.update!(id, p)),
        purge: (id: number) => wrapWave(tableName, "purge", () => api.purge!(id)),
      };
    }

    const enqueueSpy = vi.spyOn(hallBridgePushJob, "enqueue");
    const weeksPayload = [];
    for (let w = 0; w < 60; w += 1) {
      weeksPayload.push({
        weekStart: addDaysIso(startWeek, w * 7),
        cleaning: 1,
        gardening: { congregationId: 1 },
      });
    }

    const res = await putHallDuties(
      makeSignedRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/hall-duties",
        body: JSON.stringify({ weeks: weeksPayload }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: { system: waveSystem } } as never,
    );

    expect(res.status).toBe(200);
    expect(mock.tables.hall_bridge_duties).toHaveLength(120);

    // Filter out auth waves (before workspace_settings initial read wave) and
    // probabilistic lazy nonce-pruning waves triggered by authenticateMobileRequest.
    const initialReadIdx = waves.findIndex((w) =>
      w.some((op) => op.table === "workspace_settings" && op.op === "list"),
    );
    expect(initialReadIdx).toBeGreaterThanOrEqual(0);
    const routeWaves = waves
      .slice(initialReadIdx)
      .filter((w) => !w.every((op) => op.table === "mobile_request_nonces"));

    // 1 initial read wave + 5 write waves (25, 25, 25, 25, 20) + 1 refresh read wave (+1 combined auth wave from privacy-notice enforcement)
    expect(routeWaves.length).toBeLessThanOrEqual(8);
    const writeWaves = routeWaves.filter((w) =>
      w.every((op) => op.table === "hall_bridge_duties" && op.op === "create"),
    );
    expect(writeWaves.map((w) => w.length)).toEqual([25, 25, 25, 25, 20]);

    // Exactly 1 batched enqueue for the single hallUid carrying all 120 dutyKeys
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
    expect(enqueueSpy).toHaveBeenCalledWith({
      hallUid: "hall_riverside",
      dutyKeys: expect.arrayContaining([
        `${startWeek}:cleaning`,
        `${startWeek}:gardening`,
        `${addDaysIso(startWeek, 59 * 7)}:gardening`,
      ]),
    });
    const enqueuedInput = enqueueSpy.mock.calls[0]?.[0] as HallBridgePushInput;
    expect(enqueuedInput.dutyKeys).toHaveLength(120);

    // Multi-hallUid grouping: updating existing duties across two hallUids enqueues 1 job per hallUid
    const multiHallMock = seedBase({
      hall_bridge_duties: [
        {
          id: 5001,
          dutyKey: `${startWeek}:cleaning`,
          hallUid: "hall_alpha",
          weekStart: startWeek,
          duty: "cleaning",
          holderPeerId: "riverside",
          localGroupLabel: null,
          rowVersion: 1,
          updatedAtIso: "2026-10-01T00:00:00.000Z",
        },
        {
          id: 5002,
          dutyKey: `${startWeek}:gardening`,
          hallUid: "hall_beta",
          weekStart: startWeek,
          duty: "gardening",
          holderPeerId: "riverside",
          localGroupLabel: null,
          rowVersion: 1,
          updatedAtIso: "2026-10-01T00:00:00.000Z",
        },
      ],
    });
    enqueueSpy.mockClear();
    const multiRes = await putHallDuties(
      makeSignedRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/hall-duties",
        body: JSON.stringify({
          weeks: [{ weekStart: startWeek, cleaning: 1, gardening: { congregationId: 2 } }],
        }),
        deviceUid: "dev_admin_01",
        accessToken: adminToken,
        privateKey: adminKey.privateKey,
      }),
      { db: multiHallMock.db } as never,
    );
    expect(multiRes.status).toBe(200);
    expect(enqueueSpy).toHaveBeenCalledTimes(2);
    expect(enqueueSpy).toHaveBeenNthCalledWith(1, {
      hallUid: "hall_alpha",
      dutyKeys: [`${startWeek}:cleaning`],
    });
    expect(enqueueSpy).toHaveBeenNthCalledWith(2, {
      hallUid: "hall_beta",
      dutyKeys: [`${startWeek}:gardening`],
    });
  });

  it("hallBridgePushJob supports single dutyKey, deduplicated batched dutyKeys (3 DB reads, P HTTP POSTs), and >250 key chunking", async () => {
    const startWeek = "2026-10-12";
    const dutyRows: Row[] = [];
    const allDutyKeys: string[] = [];
    for (let w = 0; w < 130; w += 1) {
      const ws = addDaysIso(startWeek, w * 7);
      const cleaningKey = `${ws}:cleaning`;
      const gardeningKey = `${ws}:gardening`;
      allDutyKeys.push(cleaningKey, gardeningKey);
      dutyRows.push(
        {
          id: 6000 + w * 2,
          dutyKey: cleaningKey,
          hallUid: "hall_riverside",
          weekStart: ws,
          duty: "cleaning",
          holderPeerId: "lakeside-south",
          localGroupLabel: "Group 1",
          rowVersion: 1,
          updatedAtIso: "2026-10-12T00:00:00.000Z",
        },
        {
          id: 6001 + w * 2,
          dutyKey: gardeningKey,
          hallUid: "hall_riverside",
          weekStart: ws,
          duty: "gardening",
          holderPeerId: "riverside",
          localGroupLabel: null,
          rowVersion: 1,
          updatedAtIso: "2026-10-12T00:00:00.000Z",
        },
      );
    }

    const mock = seedBase({ hall_bridge_duties: dutyRows });
    const sys = mock.system as {
      workspace_settings: { list: (o?: ListOpts) => Promise<Row[]> };
      hall_bridge_duties: { list: (o?: ListOpts) => Promise<Row[]> };
      hall_bridge_peers: { list: (o?: ListOpts) => Promise<Row[]> };
    };
    const settingsSpy = vi.spyOn(sys.workspace_settings, "list");
    const dutiesSpy = vi.spyOn(sys.hall_bridge_duties, "list");
    const peersSpy = vi.spyOn(sys.hall_bridge_peers, "list");

    setOutboundDnsResolver(async () => ["93.184.216.34"]);
    const fetchCalls: { url: string; body: Record<string, any> }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
      fetchCalls.push({ url, body: JSON.parse(init?.body ?? "{}") });
      return { ok: true, status: 200 };
    });

    const runPushJob = (hallBridgePushJob as unknown as {
      handler: (ctx: { db: unknown }, input: HallBridgePushInput) => Promise<void>;
    }).handler;

    // 1. Backward-compatible single dutyKey
    await runPushJob({ db: mock.system }, { hallUid: "hall_riverside", dutyKey: allDutyKeys[0] });
    expect(fetchCalls).toHaveLength(2); // 2 active peers
    expect(fetchCalls[0]?.body.hallDuties).toHaveLength(1);
    expect(settingsSpy.mock.calls.length + dutiesSpy.mock.calls.length + peersSpy.mock.calls.length).toBe(3);

    // 2. Batched 120 dutyKeys + duplicate dutyKey -> 3 worker DB reads total (down from 360) and P=2 HTTP POSTs (down from 240)
    settingsSpy.mockClear();
    dutiesSpy.mockClear();
    peersSpy.mockClear();
    fetchCalls.length = 0;

    const batch120 = allDutyKeys.slice(0, 120);
    await runPushJob(
      { db: mock.system },
      { hallUid: "hall_riverside", dutyKey: batch120[0], dutyKeys: [...batch120, batch120[1]!] },
    );
    expect(settingsSpy).toHaveBeenCalledTimes(1);
    expect(dutiesSpy).toHaveBeenCalledTimes(1);
    expect(peersSpy).toHaveBeenCalledTimes(1);
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[0]?.body.hallDuties).toHaveLength(120);
    expect(fetchCalls[1]?.body.hallDuties).toHaveLength(120);

    // 3. >250 dutyKeys (260 keys) -> chunked into 2 hall_bridge_duties.list queries (250 + 10) and still 1 POST per peer
    dutiesSpy.mockClear();
    fetchCalls.length = 0;

    await runPushJob({ db: mock.system }, { hallUid: "hall_riverside", dutyKeys: allDutyKeys });
    expect(dutiesSpy).toHaveBeenCalledTimes(2);
    expect((dutiesSpy.mock.calls[0]?.[0]?.where?.dutyKey as { in: string[] }).in).toHaveLength(250);
    expect((dutiesSpy.mock.calls[1]?.[0]?.where?.dutyKey as { in: string[] }).in).toHaveLength(10);
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[0]?.body.hallDuties).toHaveLength(260);
  });

  describe("applyBridgeBatchToDb cleared cleaning-week tombstones", () => {
    it("deletes an existing row on pull sync (trackConflicts: false) with rowVersion: 1 tombstone", async () => {
      const mock = createMockDb({
        hall_bridge_duties: [
          {
            id: 7001,
            dutyKey: "2026-12-28:gardening",
            hallUid: "hall_riverside",
            weekStart: "2026-12-28",
            duty: "gardening",
            holderPeerId: "riverside",
            localGroupLabel: null,
            rowVersion: 1,
            updatedAtIso: "2026-12-20T09:00:00Z",
          },
        ],
      });

      const res = await applyBridgeBatchToDb(
        mock.system,
        "hall_riverside",
        {
          hallDuties: [
            {
              weekStart: "2026-12-28",
              duty: "gardening",
              holderPeerId: null,
              rowVersion: 1,
              updatedAt: "2026-12-20T09:15:30Z",
            },
          ],
        },
        { trackConflicts: false },
      );

      expect(res).toEqual({ applied: 1, skipped: 0, conflicts: [] });
      expect(mock.tables.hall_bridge_duties).toHaveLength(0);
    });

    it("treats a tombstone for a non-existent dutyKey as an idempotent no-op", async () => {
      const mock = createMockDb();

      const res = await applyBridgeBatchToDb(
        mock.system,
        "hall_riverside",
        {
          hallDuties: [
            {
              weekStart: "2026-12-28",
              duty: "cleaning",
              holderPeerId: null,
              rowVersion: 1,
              updatedAt: "2026-12-20T09:15:30Z",
            },
          ],
        },
        { trackConflicts: false },
      );

      expect(res).toEqual({ applied: 0, skipped: 1, conflicts: [] });
      expect(mock.tables.hall_bridge_duties).toHaveLength(0);
    });

    it("continues to skip malformed holderPeerId values", async () => {
      const mock = createMockDb({
        hall_bridge_duties: [
          {
            id: 7002,
            dutyKey: "2026-12-28:cleaning",
            hallUid: "hall_riverside",
            weekStart: "2026-12-28",
            duty: "cleaning",
            holderPeerId: "riverside",
            localGroupLabel: null,
            rowVersion: 1,
            updatedAtIso: "2026-12-20T09:00:00Z",
          },
        ],
      });

      const res = await applyBridgeBatchToDb(
        mock.system,
        "hall_riverside",
        {
          hallDuties: [
            {
              weekStart: "2026-12-28",
              duty: "cleaning",
              holderPeerId: "",
              rowVersion: 2,
              updatedAt: "2026-12-20T10:00:00Z",
            },
            {
              weekStart: "2026-12-28",
              duty: "cleaning",
              holderPeerId: "   ",
              rowVersion: 2,
              updatedAt: "2026-12-20T10:00:00Z",
            },
            {
              weekStart: "2026-12-28",
              duty: "cleaning",
              holderPeerId: undefined,
              rowVersion: 2,
              updatedAt: "2026-12-20T10:00:00Z",
            },
            {
              weekStart: "2026-12-28",
              duty: "cleaning",
              holderPeerId: 123,
              rowVersion: 2,
              updatedAt: "2026-12-20T10:00:00Z",
            },
            {
              weekStart: "2026-12-28",
              duty: "cleaning",
              holderPeerId: "INVALID!",
              rowVersion: 2,
              updatedAt: "2026-12-20T10:00:00Z",
            },
          ],
        },
        { trackConflicts: false },
      );

      expect(res).toEqual({ applied: 0, skipped: 5, conflicts: [] });
      expect(mock.tables.hall_bridge_duties).toHaveLength(1);
    });

    it("enforces rowVersion conflict semantics for tombstones when trackConflicts is true", async () => {
      const mock = createMockDb({
        hall_bridge_duties: [
          {
            id: 7003,
            dutyKey: "2026-12-28:cleaning",
            hallUid: "hall_riverside",
            weekStart: "2026-12-28",
            duty: "cleaning",
            holderPeerId: "riverside",
            localGroupLabel: null,
            rowVersion: 2,
            updatedAtIso: "2026-12-20T10:00:00Z",
          },
        ],
      });

      const staleRes = await applyBridgeBatchToDb(
        mock.system,
        "hall_riverside",
        {
          hallDuties: [
            {
              weekStart: "2026-12-28",
              duty: "cleaning",
              holderPeerId: null,
              rowVersion: 1,
              updatedAt: "2026-12-20T09:00:00Z",
            },
          ],
        },
        { trackConflicts: true },
      );
      expect(staleRes.applied).toBe(0);
      expect(staleRes.conflicts).toHaveLength(1);
      expect(staleRes.conflicts[0]?.resource).toBe("hallDuties");
      expect(staleRes.conflicts[0]?.key).toBe("2026-12-28:cleaning");
      expect(mock.tables.hall_bridge_duties).toHaveLength(1);

      const equalRes = await applyBridgeBatchToDb(
        mock.system,
        "hall_riverside",
        {
          hallDuties: [
            {
              weekStart: "2026-12-28",
              duty: "cleaning",
              holderPeerId: null,
              rowVersion: 2,
              updatedAt: "2026-12-20T10:30:00Z",
            },
          ],
        },
        { trackConflicts: true },
      );
      expect(equalRes).toEqual({ applied: 0, skipped: 1, conflicts: [] });
      expect(mock.tables.hall_bridge_duties).toHaveLength(1);

      const newerRes = await applyBridgeBatchToDb(
        mock.system,
        "hall_riverside",
        {
          hallDuties: [
            {
              weekStart: "2026-12-28",
              duty: "cleaning",
              holderPeerId: null,
              rowVersion: 3,
              updatedAt: "2026-12-20T11:00:00Z",
            },
          ],
        },
        { trackConflicts: true },
      );
      expect(newerRes).toEqual({ applied: 1, skipped: 0, conflicts: [] });
      expect(mock.tables.hall_bridge_duties).toHaveLength(0);
    });

    it("coalesces same-batch assign->tombstone (new & existing) and tombstone->assign cleanly", async () => {
      const mock = createMockDb({
        hall_bridge_duties: [
          {
            id: 7004,
            dutyKey: "2026-12-28:cleaning",
            hallUid: "hall_riverside",
            weekStart: "2026-12-28",
            duty: "cleaning",
            holderPeerId: "riverside",
            localGroupLabel: null,
            rowVersion: 1,
            updatedAtIso: "2026-12-20T09:00:00Z",
          },
          {
            id: 7005,
            dutyKey: "2027-01-04:gardening",
            hallUid: "hall_riverside",
            weekStart: "2027-01-04",
            duty: "gardening",
            holderPeerId: "riverside",
            localGroupLabel: null,
            rowVersion: 1,
            updatedAtIso: "2026-12-20T09:00:00Z",
          },
        ],
      });

      const sys = mock.system as {
        hall_bridge_duties: {
          create: (data: Record<string, unknown>) => Promise<Row>;
          update: (id: number, patch: Record<string, unknown>) => Promise<Row>;
          purge: (id: number) => Promise<void>;
        };
      };
      const createSpy = vi.spyOn(sys.hall_bridge_duties, "create");
      const updateSpy = vi.spyOn(sys.hall_bridge_duties, "update");
      const purgeSpy = vi.spyOn(sys.hall_bridge_duties, "purge");

      const res = await applyBridgeBatchToDb(
        mock.system,
        "hall_riverside",
        {
          hallDuties: [
            // New assign -> tombstone (net 0 DB writes)
            {
              weekStart: "2027-01-11",
              duty: "cleaning",
              holderPeerId: "lakeside-south",
              rowVersion: 1,
              updatedAt: "2026-12-20T10:00:00Z",
            },
            {
              weekStart: "2027-01-11",
              duty: "cleaning",
              holderPeerId: null,
              rowVersion: 2,
              updatedAt: "2026-12-20T10:05:00Z",
            },
            // Existing assign -> tombstone (purges id 7004, no update)
            {
              weekStart: "2026-12-28",
              duty: "cleaning",
              holderPeerId: "lakeside-south",
              rowVersion: 2,
              updatedAt: "2026-12-20T10:00:00Z",
            },
            {
              weekStart: "2026-12-28",
              duty: "cleaning",
              holderPeerId: null,
              rowVersion: 3,
              updatedAt: "2026-12-20T10:05:00Z",
            },
            // Existing tombstone -> assign (restores id 7005, updates instead of duplicate create, no purge)
            {
              weekStart: "2027-01-04",
              duty: "gardening",
              holderPeerId: null,
              rowVersion: 2,
              updatedAt: "2026-12-20T10:00:00Z",
            },
            {
              weekStart: "2027-01-04",
              duty: "gardening",
              holderPeerId: "lakeside-south",
              rowVersion: 3,
              updatedAt: "2026-12-20T10:05:00Z",
            },
          ],
        },
        { trackConflicts: true },
      );

      expect(res).toEqual({ applied: 6, skipped: 0, conflicts: [] });
      expect(createSpy).toHaveBeenCalledTimes(0);
      expect(purgeSpy).toHaveBeenCalledTimes(1);
      expect(purgeSpy).toHaveBeenCalledWith(7004);
      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(updateSpy).toHaveBeenCalledWith(7005, {
        holderPeerId: "lakeside-south",
        rowVersion: 3,
        updatedAtIso: "2026-12-20T10:05:00Z",
      });
      expect(mock.tables.hall_bridge_duties).toHaveLength(1);
      expect(mock.tables.hall_bridge_duties[0]?.id).toBe(7005);
      expect(mock.tables.hall_bridge_duties[0]?.holderPeerId).toBe("lakeside-south");
    });

    it("forbids partner tombstones and cross-hall host tombstones with clm_bridge_forbidden", async () => {
      const mock = createMockDb({
        hall_bridge_duties: [
          {
            id: 7006,
            dutyKey: "2026-12-28:cleaning",
            hallUid: "hall_other",
            weekStart: "2026-12-28",
            duty: "cleaning",
            holderPeerId: "lakeside-south",
            localGroupLabel: null,
            rowVersion: 1,
            updatedAtIso: "2026-12-20T09:00:00Z",
          },
        ],
      });

      const partnerRes = await applyBridgeBatchToDb(
        mock.system,
        "hall_other",
        {
          hallDuties: [
            {
              weekStart: "2026-12-28",
              duty: "cleaning",
              holderPeerId: null,
              rowVersion: 2,
              updatedAt: "2026-12-20T10:00:00Z",
            },
          ],
        },
        {
          trackConflicts: true,
          actor: { role: "partner", peerId: "riverside" },
        },
      );
      expect(partnerRes.forbidden?.code).toBe("clm_bridge_forbidden");
      expect(mock.tables.hall_bridge_duties).toHaveLength(1);

      const crossHallHostRes = await applyBridgeBatchToDb(
        mock.system,
        "hall_riverside",
        {
          hallDuties: [
            {
              weekStart: "2026-12-28",
              duty: "cleaning",
              holderPeerId: null,
              rowVersion: 2,
              updatedAt: "2026-12-20T10:00:00Z",
            },
          ],
        },
        {
          trackConflicts: true,
          actor: { role: "host", peerId: "riverside" },
        },
      );
      expect(crossHallHostRes.forbidden?.code).toBe("clm_bridge_forbidden");
      expect(mock.tables.hall_bridge_duties).toHaveLength(1);
    });
  });
});

import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import type { Db, RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PUT as putAssignmentSlots } from "../sp/app/clm-mobile/v1/assignment-slots/route";
import { GET as getAssignments } from "../sp/app/clm-mobile/v1/assignments/route";
import { POST as postDeviceRevoke } from "../sp/app/clm-mobile/v1/devices/[id]/revoke/route";
import { GET as getDevices } from "../sp/app/clm-mobile/v1/devices/route";
import { POST as postDisconnect } from "../sp/app/clm-mobile/v1/disconnect/route";
import { GET as getHallDuties, PUT as putHallDuties } from "../sp/app/clm-mobile/v1/hall-duties/route";
import { POST as postInboxRead } from "../sp/app/clm-mobile/v1/inbox/[id]/read/route";
import { POST as postInboxReadAll } from "../sp/app/clm-mobile/v1/inbox/read-all/route";
import { GET as getInbox } from "../sp/app/clm-mobile/v1/inbox/route";
import { POST as postInboxVersion } from "../sp/app/clm-mobile/v1/inbox/version/route";
import { POST as postMaintenanceChecklist } from "../sp/app/clm-mobile/v1/maintenance/assignments/[id]/checklist/route";
import { POST as postMaintenanceComplete } from "../sp/app/clm-mobile/v1/maintenance/assignments/[id]/complete/route";
import { GET as getMaintenance } from "../sp/app/clm-mobile/v1/maintenance/route";
import { GET as getMe } from "../sp/app/clm-mobile/v1/me/route";
import { GET as getPartCandidates } from "../sp/app/clm-mobile/v1/parts/[id]/candidates/route";
import { POST as postPrivacyAck } from "../sp/app/clm-mobile/v1/privacy-notice/acknowledgement/route";
import { GET as getSchedule } from "../sp/app/clm-mobile/v1/schedule/route";
import { POST as postTokenRefresh } from "../sp/app/clm-mobile/v1/token/refresh/route";
import {
  MOBILE_NEVER_EXPIRES_ISO,
  buildCanonicalRequest,
  defaultPlanForParticipant,
  deriveInboxVersionToken,
  generateMobileToken,
  hashInboxVersionToken,
  hashMobileSecret,
} from "../sp/lib/mobile-auth";
import {
  MOBILE_SECURITY_HEADERS,
  authenticateMobileRequest,
} from "../sp/lib/mobile-http";

type Row = Record<string, unknown> & { id: number };

function matchesWhere(row: Row, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    if (key === "OR" && Array.isArray(cond)) {
      if (!cond.some((sub) => matchesWhere(row, sub as Record<string, unknown>))) {
        return false;
      }
      continue;
    }
    const val = row[key];
    if (cond !== null && typeof cond === "object" && !Array.isArray(cond)) {
      const ops = cond as Record<string, unknown>;
      if ("in" in ops && Array.isArray(ops.in) && !ops.in.includes(val)) return false;
      if ("gte" in ops && !(String(val ?? "") >= String(ops.gte ?? ""))) return false;
      if ("lte" in ops && !(String(val ?? "") <= String(ops.lte ?? ""))) return false;
      if ("lt" in ops && !(String(val ?? "") < String(ops.lt ?? ""))) return false;
      if (ops.isNull === true && val !== null && val !== undefined) return false;
      if (ops.isNotNull === true && (val === null || val === undefined)) return false;
    } else if (val !== cond) {
      return false;
    }
  }
  return true;
}

function makeMockDb(seed: Partial<Record<string, Row[]>>) {
  const tables: Record<string, Row[]> = {
    workspace_settings: [...(seed.workspace_settings ?? [])],
    participants: [...(seed.participants ?? [])],
    mobile_devices: [...(seed.mobile_devices ?? [])],
    mobile_request_nonces: [...(seed.mobile_request_nonces ?? [])],
    meeting_weeks: [...(seed.meeting_weeks ?? [])],
    meeting_parts: [...(seed.meeting_parts ?? [])],
    mobile_notifications: [...(seed.mobile_notifications ?? [])],
    hall_bridge_cards: [...(seed.hall_bridge_cards ?? [])],
    hall_bridge_duties: [...(seed.hall_bridge_duties ?? [])],
    hall_bridge_assignments: [...(seed.hall_bridge_assignments ?? [])],
    hall_bridge_peers: [...(seed.hall_bridge_peers ?? [])],
    special_events: [...(seed.special_events ?? [])],
    notices: [...(seed.notices ?? [])],
    attendance_entries: [...(seed.attendance_entries ?? [])],
    memorial_attendance: [...(seed.memorial_attendance ?? [])],
    audit_events: [...(seed.audit_events ?? [])],
  };
  let nextId = 1000;
  let workspaceSettingsListCalls = 0;

  function makeTable(name: string) {
    return {
      async list(opts?: {
        where?: Record<string, unknown>;
        orderBy?: Record<string, "asc" | "desc">;
        limit?: number;
      }) {
        if (name === "workspace_settings") {
          workspaceSettingsListCalls += 1;
        }
        let rows = (tables[name] ?? []).filter((r) => matchesWhere(r, opts?.where));
        if (opts?.orderBy) {
          const [field, dir] = Object.entries(opts.orderBy)[0] ?? [];
          if (field) {
            rows = [...rows].sort((a, b) => {
              const av = String(a[field] ?? "");
              const bv = String(b[field] ?? "");
              return dir === "desc" ? bv.localeCompare(av) : av.localeCompare(bv);
            });
          }
        }
        if (opts?.limit !== undefined) {
          rows = rows.slice(0, opts.limit);
        }
        return rows.map((r) => ({ ...r }));
      },
      async get(id: number) {
        const found = (tables[name] ?? []).find((r) => r.id === id);
        return found ? { ...found } : null;
      },
      async create(data: Record<string, unknown>) {
        const row: Row = { id: ++nextId, ...data };
        if (!tables[name]) tables[name] = [];
        tables[name].push(row);
        return { ...row };
      },
      async update(id: number, patch: Record<string, unknown>) {
        const list = tables[name] ?? [];
        const idx = list.findIndex((r) => r.id === id);
        if (idx === -1) throw new Error(`Missing row ${id} in ${name}`);
        const next: Row = { ...list[idx], ...patch, id };
        list[idx] = next;
        return { ...next };
      },
      async purge(id: number) {
        const list = tables[name] ?? [];
        const idx = list.findIndex((r) => r.id === id);
        if (idx >= 0) list.splice(idx, 1);
      },
    };
  }

  const system: Record<string, ReturnType<typeof makeTable>> = {};
  for (const name of Object.keys(tables)) {
    system[name] = makeTable(name);
  }

  return {
    db: { system } as unknown as Db,
    ctx: { db: { system } } as unknown as RouteCtx,
    tables,
    getWorkspaceSettingsListCalls: () => workspaceSettingsListCalls,
  };
}

function makeSignedRequest(opts: {
  method: string;
  routePath: string;
  deviceUid: string;
  token: string;
  privateKey: KeyObject;
  query?: Record<string, string>;
  body?: string;
  params?: Record<string, string>;
}): RouteRequest {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString("hex");
  const body = opts.body ?? "";
  const queryEntries = Object.entries(opts.query ?? {});
  const queryRecord = Object.fromEntries(queryEntries);
  const canonical = buildCanonicalRequest({
    method: opts.method,
    route: opts.routePath,
    query: queryRecord,
    body,
    timestamp,
    nonce,
    token: opts.token,
  });
  const signer = createSign("sha256");
  signer.update(canonical, "utf8");
  const signature = signer.sign(opts.privateKey).toString("base64url");

  return {
    method: opts.method,
    headers: {
      authorization: `Bearer ${opts.token}`,
      "x-clm-device-id": opts.deviceUid,
      "x-clm-timestamp": timestamp,
      "x-clm-nonce": nonce,
      "x-clm-signature": signature,
    },
    query: {
      entries: () => queryEntries,
      get: (key: string) => queryRecord[key] ?? null,
    },
    params: opts.params ?? {},
    body,
  } as unknown as RouteRequest;
}

function parseJson(res: RouteResponse): Record<string, unknown> {
  if (!("body" in res) || typeof res.body !== "string") {
    throw new Error("Expected JSON RouteResponse");
  }
  return JSON.parse(res.body) as Record<string, unknown>;
}

describe("mobile privacy notice server-side enforcement", () => {
  const prevDataKey = process.env.CLM_DATA_KEY;
  const prevTokenKey = process.env.CLM_TOKEN_KEY;
  const dataKey = randomBytes(32);
  const tokenKey = randomBytes(32);

  beforeEach(() => {
    process.env.CLM_DATA_KEY = dataKey.toString("hex");
    process.env.CLM_TOKEN_KEY = tokenKey.toString("hex");
  });

  afterEach(() => {
    if (prevDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = prevDataKey;
    if (prevTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = prevTokenKey;
  });

  function buildScenario(overrides?: {
    privacyNoticeEnabled?: boolean;
    privacyNoticeRevision?: number;
    privacyNoticeText?: string | null;
    privacyNoticeRevisionAck?: number;
    participantActive?: boolean;
  }) {
    const keyPair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pubB64 = keyPair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
    const accessToken = generateMobileToken();
    const refreshToken = generateMobileToken();
    const deviceUid = "dev_privacy_001";
    const versionToken = deriveInboxVersionToken(deviceUid, tokenKey);
    const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    const mock = makeMockDb({
      workspace_settings: [
        {
          id: 1,
          singletonKey: "default",
          congregationName: "Test Congregation",
          timezone: "UTC",
          midweekMeetingDay: "thursday",
          weekendMeetingDay: "sunday",
          publicTalkLabel: "Public talk",
          privacyNoticeEnabled: overrides?.privacyNoticeEnabled ?? true,
          privacyNoticeRevision: overrides?.privacyNoticeRevision ?? 2,
          privacyNoticeText:
            overrides && "privacyNoticeText" in overrides
              ? overrides.privacyNoticeText
              : "Congregation privacy policy",
          privacyNoticeButtonLabel: "I understand",
        },
      ],
      participants: [
        {
          id: 1,
          participantUid: "part_priv_001",
          displayName: "Pat Coordinator",
          groupLabel: "Group 1",
          roleKind: "coordinator",
          active: overrides?.participantActive ?? true,
          privacyNoticeRevisionAck: overrides?.privacyNoticeRevisionAck ?? 0,
        },
      ],
      mobile_devices: [
        {
          id: 10,
          deviceUid,
          participantId: 1,
          mode: "admin",
          platform: "android",
          deviceName: "Pixel 9",
          appVersion: "1.0.0",
          publicKeySpkiB64: pubB64,
          scopesJson: JSON.stringify(defaultPlanForParticipant("coordinator", "android").scopes),
          accessTokenHash: hashMobileSecret("mobile.access", accessToken, tokenKey),
          accessExpiresAt: futureIso,
          refreshTokenHash: hashMobileSecret("mobile.refresh", refreshToken, tokenKey),
          refreshExpiresAt: MOBILE_NEVER_EXPIRES_ISO,
          inboxVersionTokenHash: hashInboxVersionToken(versionToken, tokenKey),
          revokedAt: null,
          lastSeenAt: new Date().toISOString(),
        },
      ],
      meeting_weeks: [
        {
          id: 100,
          weekUid: "week_2027_01_04",
          meetingDate: "2027-01-07",
          weekendDate: "2027-01-10",
          cancelled: false,
          archived: false,
          rowVersion: "rv_1",
        },
      ],
      meeting_parts: [
        {
          id: 200,
          partUid: "mpart_priv_01",
          weekId: 100,
          section: "treasures",
          title: "Opening Comments",
          partType: "openingComments",
          requiresAssistant: false,
          assignedParticipantId: 1,
          assistantParticipantId: null,
        },
      ],
      mobile_notifications: [
        {
          id: 300,
          notificationUid: "notif_priv_01",
          participantId: 1,
          kind: "assignment_assigned",
          category: "assignment",
          title: "New assignment",
          body: "Opening Comments",
          targetTab: "assignments",
          occurrenceDate: "2027-01-07",
          readAt: null,
          createdAt: "2026-12-28T10:00:00.000Z",
        },
      ],
    });

    return {
      mock,
      keyPair,
      accessToken,
      refreshToken,
      deviceUid,
      versionToken,
    };
  }

  it("blocks all protected mobile routes with 403 clm_privacy_notice_required until acknowledged, while keeping lifecycle routes accessible", async () => {
    const { mock, keyPair, accessToken, refreshToken, deviceUid, versionToken } = buildScenario({
      privacyNoticeEnabled: true,
      privacyNoticeRevision: 2,
      privacyNoticeText: "Congregation privacy policy",
      privacyNoticeRevisionAck: 0,
    });

    // 1. GET /clm-mobile/v1/me succeeds with pending privacyNotice revision 2
    const meRes = await getMe(
      makeSignedRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/me",
        deviceUid,
        token: accessToken,
        privateKey: keyPair.privateKey,
      }),
      mock.ctx,
    );
    expect(meRes.status).toBe(200);
    expect(parseJson(meRes).privacyNotice).toEqual({
      revision: 2,
      text: "Congregation privacy policy",
      buttonLabel: "I understand",
    });

    // 2. All 13 protected data & mutation routes (14 handlers) fail closed with 403 clm_privacy_notice_required
    const protectedCalls: { name: string; run: () => Promise<RouteResponse> }[] = [
      {
        name: "GET /assignments",
        run: () =>
          getAssignments(
            makeSignedRequest({
              method: "GET",
              routePath: "/clm-mobile/v1/assignments",
              query: { from: "2027-01-01", to: "2027-02-01" },
              deviceUid,
              token: accessToken,
              privateKey: keyPair.privateKey,
            }),
            mock.ctx,
          ),
      },
      {
        name: "GET /schedule",
        run: () =>
          getSchedule(
            makeSignedRequest({
              method: "GET",
              routePath: "/clm-mobile/v1/schedule",
              query: { from: "2027-01-01", to: "2027-02-01" },
              deviceUid,
              token: accessToken,
              privateKey: keyPair.privateKey,
            }),
            mock.ctx,
          ),
      },
      {
        name: "GET /inbox",
        run: () =>
          getInbox(
            makeSignedRequest({
              method: "GET",
              routePath: "/clm-mobile/v1/inbox",
              deviceUid,
              token: accessToken,
              privateKey: keyPair.privateKey,
            }),
            mock.ctx,
          ),
      },
      {
        name: "POST /inbox/read-all",
        run: () =>
          postInboxReadAll(
            makeSignedRequest({
              method: "POST",
              routePath: "/clm-mobile/v1/inbox/read-all",
              deviceUid,
              token: accessToken,
              privateKey: keyPair.privateKey,
            }),
            mock.ctx,
          ),
      },
      {
        name: "POST /inbox/[id]/read",
        run: () =>
          postInboxRead(
            makeSignedRequest({
              method: "POST",
              routePath: "/clm-mobile/v1/inbox/notif_priv_01/read",
              params: { id: "notif_priv_01" },
              deviceUid,
              token: accessToken,
              privateKey: keyPair.privateKey,
            }),
            mock.ctx,
          ),
      },
      {
        name: "GET /parts/[id]/candidates",
        run: () =>
          getPartCandidates(
            makeSignedRequest({
              method: "GET",
              routePath: "/clm-mobile/v1/parts/mpart_priv_01/candidates",
              params: { id: "mpart_priv_01" },
              deviceUid,
              token: accessToken,
              privateKey: keyPair.privateKey,
            }),
            mock.ctx,
          ),
      },
      {
        name: "PUT /assignment-slots",
        run: () =>
          putAssignmentSlots(
            makeSignedRequest({
              method: "PUT",
              routePath: "/clm-mobile/v1/assignment-slots",
              body: JSON.stringify({
                meetingPartId: "mpart_priv_01",
                role: "assignee",
                participantId: "part_priv_001",
              }),
              deviceUid,
              token: accessToken,
              privateKey: keyPair.privateKey,
            }),
            mock.ctx,
          ),
      },
      {
        name: "GET /devices",
        run: () =>
          getDevices(
            makeSignedRequest({
              method: "GET",
              routePath: "/clm-mobile/v1/devices",
              deviceUid,
              token: accessToken,
              privateKey: keyPair.privateKey,
            }),
            mock.ctx,
          ),
      },
      {
        name: "POST /devices/[id]/revoke",
        run: () =>
          postDeviceRevoke(
            makeSignedRequest({
              method: "POST",
              routePath: "/clm-mobile/v1/devices/dev_other/revoke",
              params: { id: "dev_other" },
              deviceUid,
              token: accessToken,
              privateKey: keyPair.privateKey,
            }),
            mock.ctx,
          ),
      },
      {
        name: "GET /hall-duties",
        run: () =>
          getHallDuties(
            makeSignedRequest({
              method: "GET",
              routePath: "/clm-mobile/v1/hall-duties",
              deviceUid,
              token: accessToken,
              privateKey: keyPair.privateKey,
            }),
            mock.ctx,
          ),
      },
      {
        name: "PUT /hall-duties",
        run: () =>
          putHallDuties(
            makeSignedRequest({
              method: "PUT",
              routePath: "/clm-mobile/v1/hall-duties",
              body: "{}",
              deviceUid,
              token: accessToken,
              privateKey: keyPair.privateKey,
            }),
            mock.ctx,
          ),
      },
      {
        name: "GET /maintenance",
        run: () =>
          getMaintenance(
            makeSignedRequest({
              method: "GET",
              routePath: "/clm-mobile/v1/maintenance",
              deviceUid,
              token: accessToken,
              privateKey: keyPair.privateKey,
            }),
            mock.ctx,
          ),
      },
      {
        name: "POST /maintenance/assignments/[id]/checklist",
        run: () =>
          postMaintenanceChecklist(
            makeSignedRequest({
              method: "POST",
              routePath: "/clm-mobile/v1/maintenance/assignments/asgn_1/checklist",
              params: { id: "asgn_1" },
              body: "{}",
              deviceUid,
              token: accessToken,
              privateKey: keyPair.privateKey,
            }),
            mock.ctx,
          ),
      },
      {
        name: "POST /maintenance/assignments/[id]/complete",
        run: () =>
          postMaintenanceComplete(
            makeSignedRequest({
              method: "POST",
              routePath: "/clm-mobile/v1/maintenance/assignments/asgn_1/complete",
              params: { id: "asgn_1" },
              body: "{}",
              deviceUid,
              token: accessToken,
              privateKey: keyPair.privateKey,
            }),
            mock.ctx,
          ),
      },
    ];

    for (const entry of protectedCalls) {
      const res = await entry.run();
      expect(res.status, entry.name).toBe(403);
      expect(res.headers, entry.name).toEqual(MOBILE_SECURITY_HEADERS);
      expect(parseJson(res), entry.name).toEqual({
        code: "clm_privacy_notice_required",
        message: "You must acknowledge the congregation privacy notice before accessing this data.",
        data: { status: 403 },
      });
    }

    // 3. POST /clm-mobile/v1/inbox/version returns { version: "" } while acknowledgement is pending
    const pendingVersionRes = await postInboxVersion(
      {
        headers: { "content-type": "application/json" },
        query: { entries: () => [] as [string, string][] },
        body: JSON.stringify({ token: versionToken }),
      } as unknown as RouteRequest,
      mock.ctx,
    );
    expect(pendingVersionRes.status).toBe(200);
    expect(parseJson(pendingVersionRes)).toEqual({ version: "" });

    // 4. POST /clm-mobile/v1/token/refresh remains accessible while notice is pending
    const refreshRes = await postTokenRefresh(
      makeSignedRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/token/refresh",
        deviceUid,
        token: refreshToken,
        privateKey: keyPair.privateKey,
      }),
      mock.ctx,
    );
    expect(refreshRes.status).toBe(200);
    const refreshedBody = parseJson(refreshRes);
    const nextAccessToken = String(refreshedBody.accessToken);
    expect(nextAccessToken.length).toBeGreaterThan(10);

    // 5. POST /clm-mobile/v1/privacy-notice/acknowledgement succeeds and updates participant ack revision
    const ackRes = await postPrivacyAck(
      makeSignedRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/privacy-notice/acknowledgement",
        body: JSON.stringify({ revision: 2 }),
        deviceUid,
        token: nextAccessToken,
        privateKey: keyPair.privateKey,
      }),
      mock.ctx,
    );
    expect(ackRes.status).toBe(200);
    expect(parseJson(ackRes)).toEqual({ acknowledged: true, revision: 2 });
    expect(mock.tables.participants[0]?.privacyNoticeRevisionAck).toBe(2);

    // 6. Subsequent GET /clm-mobile/v1/assignments succeeds with HTTP 200 and returns assignments
    const assignAfterAck = await getAssignments(
      makeSignedRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/assignments",
        query: { from: "2027-01-01", to: "2027-02-01" },
        deviceUid,
        token: nextAccessToken,
        privateKey: keyPair.privateKey,
      }),
      mock.ctx,
    );
    expect(assignAfterAck.status).toBe(200);
    const assignPayload = parseJson(assignAfterAck);
    expect(Array.isArray(assignPayload.assignments)).toBe(true);
    expect((assignPayload.assignments as unknown[]).length).toBe(1);

    // 7. Subsequent POST /clm-mobile/v1/inbox/version now returns the real 32-char version hash
    const activeVersionRes = await postInboxVersion(
      {
        headers: { "content-type": "application/json" },
        query: { entries: () => [] as [string, string][] },
        body: JSON.stringify({ token: versionToken }),
      } as unknown as RouteRequest,
      mock.ctx,
    );
    expect(activeVersionRes.status).toBe(200);
    expect(String(parseJson(activeVersionRes).version)).toHaveLength(32);
  });

  it("allows POST /clm-mobile/v1/disconnect while privacy notice acknowledgement is pending", async () => {
    const { mock, keyPair, accessToken, deviceUid } = buildScenario({
      privacyNoticeEnabled: true,
      privacyNoticeRevision: 2,
      privacyNoticeText: "Congregation privacy policy",
      privacyNoticeRevisionAck: 0,
    });

    const disconnectRes = await postDisconnect(
      makeSignedRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/disconnect",
        deviceUid,
        token: accessToken,
        privateKey: keyPair.privateKey,
      }),
      mock.ctx,
    );
    expect(disconnectRes.status).toBe(200);
    expect(parseJson(disconnectRes)).toEqual({ success: true });
    expect(mock.tables.mobile_devices[0]?.revokedAt).not.toBeNull();
  });

  it("does not block when privacyNoticeEnabled is false or privacyNoticeText is blank/whitespace", async () => {
    for (const cfg of [
      { privacyNoticeEnabled: false, privacyNoticeText: "Congregation privacy policy" },
      { privacyNoticeEnabled: true, privacyNoticeText: "" },
      { privacyNoticeEnabled: true, privacyNoticeText: "   \n\t  " },
      { privacyNoticeEnabled: true, privacyNoticeText: null },
    ]) {
      const { mock, keyPair, accessToken, deviceUid } = buildScenario({
        privacyNoticeEnabled: cfg.privacyNoticeEnabled,
        privacyNoticeRevision: 2,
        privacyNoticeText: cfg.privacyNoticeText,
        privacyNoticeRevisionAck: 0,
      });

      const assignRes = await getAssignments(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/assignments",
          query: { from: "2027-01-01", to: "2027-02-01" },
          deviceUid,
          token: accessToken,
          privateKey: keyPair.privateKey,
        }),
        mock.ctx,
      );
      expect(assignRes.status).toBe(200);
    }
  });

  it("skips workspace_settings lookup when allowUnacknowledgedPrivacyNotice is true", async () => {
    const { mock, keyPair, accessToken, deviceUid } = buildScenario({
      privacyNoticeEnabled: true,
      privacyNoticeRevision: 2,
      privacyNoticeText: "Congregation privacy policy",
      privacyNoticeRevisionAck: 0,
    });

    const req = makeSignedRequest({
      method: "GET",
      routePath: "/clm-mobile/v1/me",
      deviceUid,
      token: accessToken,
      privateKey: keyPair.privateKey,
    });

    const result = await authenticateMobileRequest({
      method: "GET",
      routePath: "/clm-mobile/v1/me",
      headers: req.headers,
      query: req.query,
      body: req.body,
      db: mock.db,
      requiredScopes: [],
      allowUnacknowledgedPrivacyNotice: true,
    });

    expect(result.ok).toBe(true);
    expect(mock.getWorkspaceSettingsListCalls()).toBe(0);
  });

  it("returns empty version from POST /clm-mobile/v1/inbox/version when participant is inactive", async () => {
    const { mock, versionToken } = buildScenario({
      privacyNoticeEnabled: false,
      participantActive: false,
    });

    const res = await postInboxVersion(
      {
        headers: { "content-type": "application/json" },
        query: { entries: () => [] as [string, string][] },
        body: JSON.stringify({ token: versionToken }),
      } as unknown as RouteRequest,
      mock.ctx,
    );
    expect(res.status).toBe(200);
    expect(parseJson(res)).toEqual({ version: "" });
  });
});

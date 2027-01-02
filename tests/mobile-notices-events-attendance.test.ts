import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCanonicalRequest, hashMobileSecret } from "../sp/lib/mobile-auth";
import {
  buildServiceYearAttendance,
  computeMeetingSlotsForMonth,
  currentServiceYearFor,
} from "../sp/lib/mobile-attendance";
import {
  canSeeNoticeAudience,
  computeNoticeBoardVersion,
} from "../sp/lib/mobile-notices";
import {
  CLOSING_SONG_MAX,
  CO_NAME_MAX_CHARS,
  LABEL_MAX_CHARS,
  NOTES_MAX_CHARS,
  TALK_TITLE_MAX_CHARS,
  buildSpecialEventWritePayload,
  canManageSpecialEvents,
  checkCircuitVisitConflict,
  filterOverviewEvents,
  filterPublicEventsForRange,
  isCircuitVisitSpanValid,
  normalizeSpecialEventCancellations,
  parseSpecialEventOptionalFields,
  readOptionalSong,
  readOptionalText,
} from "../sp/lib/mobile-special-events";
import { GET as getMessages, POST as postMessages } from "../sp/app/clm-mobile/v1/messages/route";
import { GET as getMessagesVersion } from "../sp/app/clm-mobile/v1/messages/version/route";
import { PATCH as patchMessage } from "../sp/app/clm-mobile/v1/messages/[id]/route";
import { POST as pinMessage } from "../sp/app/clm-mobile/v1/messages/[id]/pin/route";
import { POST as turnOffMessage } from "../sp/app/clm-mobile/v1/messages/[id]/turn-off/route";
import {
  GET as getSpecialEvents,
  POST as postSpecialEvent,
} from "../sp/app/clm-mobile/v1/special-events/route";
import { PUT as putSpecialEvent } from "../sp/app/clm-mobile/v1/special-events/[id]/route";
import { POST as deleteSpecialEvent } from "../sp/app/clm-mobile/v1/special-events/[id]/delete/route";
import { GET as getAssignments } from "../sp/app/clm-mobile/v1/assignments/route";
import { GET as getSchedule } from "../sp/app/clm-mobile/v1/schedule/route";
import {
  GET as getAttendance,
  PUT as putAttendance,
} from "../sp/app/clm-mobile/v1/attendance/route";
import { GET as getServiceYear } from "../sp/app/clm-mobile/v1/attendance/service-year/route";
import { GET as getRecentAttendance } from "../sp/app/clm-mobile/v1/attendance/recent/route";
import {
  GET as getMemorial,
  PUT as putMemorial,
} from "../sp/app/clm-mobile/v1/attendance/memorial/route";
import { GET as getMe } from "../sp/app/clm-mobile/v1/me/route";

type Row = Record<string, unknown> & { id: number };

interface ListOpts {
  where?: Record<string, unknown>;
  orderBy?: Record<string, "asc" | "desc">;
  limit?: number;
}

function matchesWhere(row: Row, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    const val = row[key];
    if (cond !== null && typeof cond === "object" && !Array.isArray(cond)) {
      const ops = cond as Record<string, unknown>;
      if ("in" in ops && Array.isArray(ops.in) && !ops.in.includes(val)) return false;
      if ("gte" in ops && !(String(val ?? "") >= String(ops.gte ?? ""))) return false;
      if ("lte" in ops && !(String(val ?? "") <= String(ops.lte ?? ""))) return false;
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
    meeting_weeks: [...(seed?.meeting_weeks ?? [])],
    meeting_parts: [...(seed?.meeting_parts ?? [])],
    hall_bridge_cards: [...(seed?.hall_bridge_cards ?? [])],
    notices: [...(seed?.notices ?? [])],
    special_events: [...(seed?.special_events ?? [])],
    attendance_records: [...(seed?.attendance_records ?? [])],
    memorial_attendance: [...(seed?.memorial_attendance ?? [])],
  };
  let nextId = 800;
  const listCalls: { table: string; opts?: ListOpts }[] = [];

  function makeTable(name: string) {
    return {
      list: async (opts?: ListOpts) => {
        listCalls.push({ table: name, opts });
        let rows = (tables[name] ?? []).filter((r) => matchesWhere(r, opts?.where));
        if (opts?.orderBy) {
          const [field, dir] = Object.entries(opts.orderBy)[0] ?? [];
          if (field) {
            rows = [...rows].sort((a, b) => {
              const av = String(a[field] ?? "");
              const bv = String(b[field] ?? "");
              if (av < bv) return dir === "desc" ? 1 : -1;
              if (av > bv) return dir === "desc" ? -1 : 1;
              return 0;
            });
          }
        }
        return rows.slice(0, opts?.limit ?? rows.length);
      },
      get: async (id: number) => {
        return (tables[name] ?? []).find((r) => r.id === id) ?? null;
      },
      create: async (data: Record<string, unknown>) => {
        const row: Row = { id: ++nextId, ...data };
        if (!tables[name]) tables[name] = [];
        tables[name].push(row);
        return row;
      },
      update: async (id: number, patch: Record<string, unknown>) => {
        const list = tables[name] ?? [];
        const idx = list.findIndex((r) => r.id === id);
        if (idx < 0) throw new Error(`Missing row ${name}#${id}`);
        const updated = { ...list[idx], ...patch } as Row;
        list[idx] = updated;
        return updated;
      },
      purge: async (id: number) => {
        const list = tables[name] ?? [];
        const idx = list.findIndex((r) => r.id === id);
        if (idx >= 0) list.splice(idx, 1);
      },
    };
  }

  return {
    tables,
    listCalls,
    system: new Proxy(
      {},
      {
        get: (_target, prop: string) => makeTable(prop),
      },
    ),
  };
}

function makeQuery(entries: Record<string, string> = {}) {
  const pairs = Object.entries(entries);
  return {
    get: (name: string) => (Object.hasOwn(entries, name) ? entries[name] : null),
    entries: () => pairs as [string, string][],
  };
}

function signRequest(opts: {
  method: string;
  routePath: string;
  deviceId: string;
  token: string;
  privateKey: KeyObject;
  query?: Record<string, string>;
  body?: string;
  params?: Record<string, string>;
}) {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(12).toString("hex");
  const body = opts.body ?? "";
  const canonical = buildCanonicalRequest({
    method: opts.method,
    route: opts.routePath,
    query: opts.query ?? {},
    body,
    timestamp: ts,
    nonce,
    token: opts.token,
  });
  const signer = createSign("SHA256");
  signer.update(canonical);
  signer.end();
  const signature = signer.sign(opts.privateKey).toString("base64url");
  return {
    method: opts.method,
    path: opts.routePath,
    params: opts.params ?? {},
    query: makeQuery(opts.query),
    body,
    headers: {
      authorization: `Bearer ${opts.token}`,
      "x-clm-device-id": opts.deviceId,
      "x-clm-timestamp": ts,
      "x-clm-nonce": nonce,
      "x-clm-signature": signature,
    },
  };
}

function jsonBody(res: unknown): Record<string, unknown> {
  const r = res as { body?: string };
  return JSON.parse(r.body ?? "{}") as Record<string, unknown>;
}

describe("notices, special events, and attendance mobile routes", () => {
  const dataKeyHex = randomBytes(32).toString("hex");
  const tokenKeyHex = randomBytes(32).toString("hex");
  const tokenKeyBuf = Buffer.from(tokenKeyHex, "hex");
  const prevDataKey = process.env.CLM_DATA_KEY;
  const prevTokenKey = process.env.CLM_TOKEN_KEY;

  beforeEach(() => {
    process.env.CLM_DATA_KEY = dataKeyHex;
    process.env.CLM_TOKEN_KEY = tokenKeyHex;
  });

  afterEach(() => {
    if (prevDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = prevDataKey;
    if (prevTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = prevTokenKey;
  });

  function setupActors() {
    const coordKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const elderKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pubKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });

    const coordToken = randomBytes(24).toString("hex");
    const elderToken = randomBytes(24).toString("hex");
    const pubToken = randomBytes(24).toString("hex");

    const farFuture = "2030-01-01 00:00:00";

    const db = createMockDb({
      workspace_settings: [
        {
          id: 1,
          singletonKey: "default",
          congregationName: "Riverside Congregation",
          timezone: "UTC",
          midweekMeetingDay: "thursday",
          weekendMeetingDay: "sunday",
          publicTalkLabel: "Public talk",
          privacyNoticeEnabled: false,
          privacyNoticeRevision: 0,
        },
      ],
      participants: [
        {
          id: 10,
          participantUid: "p_coord",
          displayName: "Alex Morgan",
          groupLabel: "Group 1",
          roleKind: "coordinator",
          active: true,
          privacyAckRev: 0,
        },
        {
          id: 11,
          participantUid: "p_elder",
          displayName: "Jordan Lee",
          groupLabel: "Group 1",
          roleKind: "elder",
          active: true,
          privacyAckRev: 0,
        },
        {
          id: 12,
          participantUid: "p_pub",
          displayName: "Sam Taylor",
          groupLabel: "Group 2",
          roleKind: "publisher",
          active: true,
          privacyAckRev: 0,
        },
      ],
      mobile_devices: [
        {
          id: 100,
          deviceUid: "dev_coord",
          participantId: 10,
          mode: "admin",
          platform: "android",
          scopesJson: JSON.stringify([
            "schedule:read",
            "assignments:self",
            "attendance:read",
            "attendance:write",
          ]),
          accessTokenHash: hashMobileSecret("mobile.access", coordToken, tokenKeyBuf),
          refreshTokenHash: hashMobileSecret("mobile.refresh", randomBytes(24).toString("hex"), tokenKeyBuf),
          publicKeySpkiB64: coordKeys.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
          accessExpiresAt: farFuture,
          refreshExpiresAt: farFuture,
          revokedAt: null,
          lastSeenAt: null,
        },
        {
          id: 101,
          deviceUid: "dev_elder",
          participantId: 11,
          mode: "participant",
          platform: "android",
          scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
          accessTokenHash: hashMobileSecret("mobile.access", elderToken, tokenKeyBuf),
          refreshTokenHash: hashMobileSecret("mobile.refresh", randomBytes(24).toString("hex"), tokenKeyBuf),
          publicKeySpkiB64: elderKeys.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
          accessExpiresAt: farFuture,
          refreshExpiresAt: farFuture,
          revokedAt: null,
          lastSeenAt: null,
        },
        {
          id: 102,
          deviceUid: "dev_pub",
          participantId: 12,
          mode: "participant",
          platform: "android",
          scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
          accessTokenHash: hashMobileSecret("mobile.access", pubToken, tokenKeyBuf),
          refreshTokenHash: hashMobileSecret("mobile.refresh", randomBytes(24).toString("hex"), tokenKeyBuf),
          publicKeySpkiB64: pubKeys.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
          accessExpiresAt: farFuture,
          refreshExpiresAt: farFuture,
          revokedAt: null,
          lastSeenAt: null,
        },
      ],
    });

    return { db, coordKeys, elderKeys, pubKeys, coordToken, elderToken, pubToken };
  }

  it("handles Notice Board lifecycle, audience filtering, optimistic revision, and unsigned version check", async () => {
    const { db, coordKeys, pubKeys, coordToken, pubToken } = setupActors();
    const ctx = { db } as never;

    // Unsigned version endpoint works
    const v0 = await getMessagesVersion({ query: makeQuery() } as never, ctx);
    expect(v0.status).toBe(200);
    expect(typeof jsonBody(v0).version).toBe("string");

    // Publisher cannot post
    const forbidden = await postMessages(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/messages",
        deviceId: "dev_pub",
        token: pubToken,
        privateKey: pubKeys.privateKey,
        body: JSON.stringify({ title: "Nope", body: "Not allowed" }),
      }) as never,
      ctx,
    );
    expect(forbidden.status).toBe(403);

    // Coordinator posts an elders-only notice and a public notice
    const eldersPost = await postMessages(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/messages",
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        query: { board: "1" },
        body: JSON.stringify({
          title: "Elders Meeting",
          body: "Meet on Sunday after the meeting.",
          audienceType: "elders",
        }),
      }) as never,
      ctx,
    );
    expect(eldersPost.status).toBe(201);

    const allPost = await postMessages(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/messages",
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        query: { board: "1" },
        body: JSON.stringify({
          title: "Cleaning Reminder",
          body: "Group 2 is on cleaning duty.",
          audienceType: "all",
          category: "schedules",
        }),
      }) as never,
      ctx,
    );
    expect(allPost.status).toBe(201);
    const createdAll = jsonBody(allPost);
    const noticeId = String(createdAll.id);
    const initialRev = String(createdAll.revision);

    // Publisher sees only the public notice
    const pubList = await getMessages(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/messages",
        deviceId: "dev_pub",
        token: pubToken,
        privateKey: pubKeys.privateKey,
        query: { board: "1" },
      }) as never,
      ctx,
    );
    expect(pubList.status).toBe(200);
    const pubData = jsonBody(pubList);
    expect(pubData.canSend).toBe(false);
    expect((pubData.messages as unknown[]).length).toBe(1);

    // Coordinator sees both
    const adminList = await getMessages(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/messages",
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        query: { board: "1" },
      }) as never,
      ctx,
    );
    expect((jsonBody(adminList).messages as unknown[]).length).toBe(2);

    // Stale revision rejected with 409 clm_stale_row
    const stale = await patchMessage(
      signRequest({
        method: "PATCH",
        routePath: `/clm-mobile/v1/messages/${noticeId}`,
        params: { id: noticeId },
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        body: JSON.stringify({ title: "Edited", revision: "wrong_rev" }),
      }) as never,
      ctx,
    );
    expect(stale.status).toBe(409);
    expect(jsonBody(stale).code).toBe("clm_stale_row");

    // Valid edit + pin + turn off
    const edited = await patchMessage(
      signRequest({
        method: "PATCH",
        routePath: `/clm-mobile/v1/messages/${noticeId}`,
        params: { id: noticeId },
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        body: JSON.stringify({ title: "Updated Cleaning", revision: initialRev }),
      }) as never,
      ctx,
    );
    expect(edited.status).toBe(200);
    expect(jsonBody(edited).title).toBe("Updated Cleaning");

    const pinned = await pinMessage(
      signRequest({
        method: "POST",
        routePath: `/clm-mobile/v1/messages/${noticeId}/pin`,
        params: { id: noticeId },
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        body: JSON.stringify({ pinned: true }),
      }) as never,
      ctx,
    );
    expect(pinned.status).toBe(200);
    expect(jsonBody(pinned).isPinned).toBe(true);

    const turnedOff = await turnOffMessage(
      signRequest({
        method: "POST",
        routePath: `/clm-mobile/v1/messages/${noticeId}/turn-off`,
        params: { id: noticeId },
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        body: "{}",
      }) as never,
      ctx,
    );
    expect(turnedOff.status).toBe(200);
  });

  it("filters active notices in SQL beyond 150 turned-off rows and defers participant fetches when groups are unused", async () => {
    const { db, coordKeys, pubKeys, coordToken, pubToken } = setupActors();
    const ctx = { db } as never;

    for (let i = 0; i < 155; i += 1) {
      db.tables.notices.push({
        id: 2000 + i,
        noticeUid: `notice_off_${String(i).padStart(3, "0")}`,
        title: `Archived ${i}`,
        body: "Old notice body",
        category: "general",
        isPinned: false,
        isStanding: false,
        audienceType: "all",
        audienceGroupLabel: null,
        authorParticipantId: 10,
        authorName: "Alex Morgan",
        expiresAt: "2099-01-01 00:00:00",
        turnedOffAt: "2027-01-10T00:00:00.000Z",
        revision: `rev_off_${i}`,
        createdAt: `2027-01-${String(10 + Math.floor(i / 24)).padStart(2, "0")}T${String(i % 24).padStart(2, "0")}:00:00.000Z`,
        updatedAt: "2027-01-10T00:00:00.000Z",
      });
    }
    db.tables.notices.push({
      id: 1999,
      noticeUid: "notice_active_old",
      title: "Older Active Notice",
      body: "Still active despite 155 newer turned-off rows.",
      category: "general",
      isPinned: false,
      isStanding: true,
      audienceType: "all",
      audienceGroupLabel: null,
      authorParticipantId: 10,
      authorName: "Alex Morgan",
      expiresAt: "9999-12-31 23:59:59",
      turnedOffAt: null,
      revision: "rev_active_old",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    // 1. Non-admin board GET without group notices filters in SQL and skips participants query
    db.listCalls.length = 0;
    const pubBoardRes = await getMessages(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/messages",
        deviceId: "dev_pub",
        token: pubToken,
        privateKey: pubKeys.privateKey,
        query: { board: "1" },
      }) as never,
      ctx,
    );
    expect(pubBoardRes.status).toBe(200);
    const pubBoardBody = jsonBody(pubBoardRes);
    const pubBoardMsgs = pubBoardBody.messages as Record<string, unknown>[];
    expect(pubBoardMsgs).toHaveLength(1);
    expect(pubBoardMsgs[0]?.id).toBe("notice_active_old");
    expect(db.listCalls.find((c) => c.table === "notices")?.opts).toEqual({
      where: { turnedOffAt: { isNull: true } },
      orderBy: { createdAt: "desc" },
      limit: 150,
    });
    expect(db.listCalls.filter((c) => c.table === "participants")).toHaveLength(0);

    // 2. Legacy GET (!isBoard) skips participants query even for admin
    db.listCalls.length = 0;
    const legacyAdminRes = await getMessages(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/messages",
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
      }) as never,
      ctx,
    );
    expect(legacyAdminRes.status).toBe(200);
    expect((jsonBody(legacyAdminRes).messages as unknown[])).toHaveLength(1);
    expect(db.listCalls.filter((c) => c.table === "participants")).toHaveLength(0);

    // 3. Admin board GET fetches participants for groups and matches unsigned version hash
    db.listCalls.length = 0;
    const adminBoardRes = await getMessages(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/messages",
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        query: { board: "1" },
      }) as never,
      ctx,
    );
    expect(adminBoardRes.status).toBe(200);
    const adminBoardBody = jsonBody(adminBoardRes);
    expect((adminBoardBody.groups as unknown[]).length).toBe(2);
    expect(db.listCalls.filter((c) => c.table === "participants")).toHaveLength(1);

    // 4. GET /messages/version filters turnedOffAt isNull and produces identical version hash
    db.listCalls.length = 0;
    const versionRes = await getMessagesVersion({ query: makeQuery() } as never, ctx);
    expect(versionRes.status).toBe(200);
    expect(jsonBody(versionRes).version).toBe(adminBoardBody.version);
    expect(db.listCalls.find((c) => c.table === "notices")?.opts?.where).toEqual({
      turnedOffAt: { isNull: true },
    });

    // 5. POST /messages with audienceType !== "group" skips participants query
    db.listCalls.length = 0;
    const postAllRes = await postMessages(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/messages",
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        query: { board: "1" },
        body: JSON.stringify({ title: "General", body: "No groups needed", audienceType: "all" }),
      }) as never,
      ctx,
    );
    expect(postAllRes.status).toBe(201);
    expect(db.listCalls.filter((c) => c.table === "participants")).toHaveLength(0);

    // 6. POST /messages with audienceType === "group" fetches participants and resolves group
    db.listCalls.length = 0;
    const postGroupRes = await postMessages(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/messages",
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        query: { board: "1" },
        body: JSON.stringify({
          title: "Group 2 Note",
          body: "Meet at Hall B",
          audienceType: "group",
          audienceGroupId: 2,
        }),
      }) as never,
      ctx,
    );
    expect(postGroupRes.status).toBe(201);
    expect(jsonBody(postGroupRes).audienceGroupId).toBe(2);
    expect(jsonBody(postGroupRes).audienceLabel).toBe("Group 2");
    expect(db.listCalls.filter((c) => c.table === "participants")).toHaveLength(1);

    // 7. Non-admin board GET fetches participants only when a visible group notice exists
    db.listCalls.length = 0;
    const pubGroupBoardRes = await getMessages(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/messages",
        deviceId: "dev_pub",
        token: pubToken,
        privateKey: pubKeys.privateKey,
        query: { board: "1" },
      }) as never,
      ctx,
    );
    expect(pubGroupBoardRes.status).toBe(200);
    const pubGroupMsgs = jsonBody(pubGroupBoardRes).messages as Record<string, unknown>[];
    expect(pubGroupMsgs.find((m) => m.audienceType === "group")?.audienceGroupId).toBe(2);
    expect(db.listCalls.filter((c) => c.table === "participants")).toHaveLength(1);

    // 8. POST /messages/[id]/turn-off filters turnedOffAt isNull and matches /messages/version
    db.listCalls.length = 0;
    const turnOffRes = await turnOffMessage(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/messages/notice_active_old/turn-off",
        params: { id: "notice_active_old" },
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        body: "{}",
      }) as never,
      ctx,
    );
    expect(turnOffRes.status).toBe(200);
    const versionListCall = db.listCalls
      .filter((c) => c.table === "notices")
      .find((c) => c.opts?.limit === 150);
    expect(versionListCall?.opts?.where).toEqual({ turnedOffAt: { isNull: true } });

    const versionAfterRes = await getMessagesVersion({ query: makeQuery() } as never, ctx);
    expect(jsonBody(turnOffRes).version).toBe(jsonBody(versionAfterRes).version);
  });

  it("enforces Coordinator access on special events and projects public fields without notes", async () => {
    const { db, coordKeys, elderKeys, pubKeys, coordToken, elderToken, pubToken } = setupActors();
    const ctx = { db } as never;

    const today = new Date().toISOString().slice(0, 10);
    const futureDate = "2027-01-12";
    const futureEnd = "2027-01-17";

    // Non-coordinator elder gets 403
    const denied = await getSpecialEvents(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/special-events",
        deviceId: "dev_elder",
        token: elderToken,
        privateKey: elderKeys.privateKey,
      }) as never,
      ctx,
    );
    expect(denied.status).toBe(403);
    expect(jsonBody(denied).code).toBe("clm_special_events_forbidden");

    // Coordinator creates a circuit visit with private notes
    const createdRes = await postSpecialEvent(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/special-events",
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        body: JSON.stringify({
          type: "circuit-visit",
          label: "CO Visit — Br. Demo",
          startDate: futureDate,
          endDate: futureEnd,
          notes: "PRIVATE hospitality note",
          circuitOverseerName: "Demo Visitor",
          serviceTalkTitle: "Stay Strong",
          closingSongNumber: 120,
        }),
      }) as never,
      ctx,
    );
    expect(createdRes.status).toBe(201);
    const eventId = String(jsonBody(createdRes).id);
    expect(jsonBody(createdRes).notes).toBe("PRIVATE hospitality note");

    // Overlapping circuit visit fails with 409
    const conflictRes = await postSpecialEvent(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/special-events",
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        body: JSON.stringify({
          type: "circuit-visit",
          label: "Duplicate CO Visit",
          startDate: "2027-01-14",
          endDate: "2027-01-15",
        }),
      }) as never,
      ctx,
    );
    expect(conflictRes.status).toBe(409);
    expect(jsonBody(conflictRes).code).toBe("clm_circuit_visit_week_conflict");

    // GET /assignments exposes public projection with no notes
    const assignRes = await getAssignments(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/assignments",
        deviceId: "dev_pub",
        token: pubToken,
        privateKey: pubKeys.privateKey,
        query: { from: today, to: "2027-02-01" },
      }) as never,
      ctx,
    );
    expect(assignRes.status).toBe(200);
    const events = jsonBody(assignRes).specialEvents as Record<string, unknown>[];
    expect(events.length).toBe(1);
    expect(events[0]?.label).toBe("CO Visit — Br. Demo");
    expect("notes" in (events[0] ?? {})).toBe(false);

    // GET /schedule exposes canManageSpecialEvents
    const schedCoord = await getSchedule(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/schedule",
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        query: { from: "2027-01-01", to: "2027-01-31" },
      }) as never,
      ctx,
    );
    expect(jsonBody(schedCoord).canManageSpecialEvents).toBe(true);
    expect((jsonBody(schedCoord).specialEvents as unknown[]).length).toBe(1);

    // Update and delete
    const updatedRes = await putSpecialEvent(
      signRequest({
        method: "PUT",
        routePath: `/clm-mobile/v1/special-events/${eventId}`,
        params: { id: eventId },
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        body: JSON.stringify({ label: "Updated CO Visit" }),
      }) as never,
      ctx,
    );
    expect(updatedRes.status).toBe(200);
    expect(jsonBody(updatedRes).label).toBe("Updated CO Visit");

    const delRes = await deleteSpecialEvent(
      signRequest({
        method: "POST",
        routePath: `/clm-mobile/v1/special-events/${eventId}/delete`,
        params: { id: eventId },
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        body: "{}",
      }) as never,
      ctx,
    );
    expect(delRes.status).toBe(200);
    expect(jsonBody(delRes).success).toBe(true);
  });

  it("handles attendance counts, optimistic conflicts, graphs, and Memorial partakers permissions", async () => {
    const { db, coordKeys, elderKeys, coordToken, elderToken } = setupActors();
    const ctx = { db } as never;

    // Seed a convention that auto-skips 2026-11-19 and 2026-11-22
    db.tables.special_events.push({
      id: 20,
      eventUid: "ev_conv",
      eventType: "convention",
      label: "Regional convention",
      startDate: "2026-11-19",
      endDate: "2026-11-22",
      notes: null,
      circuitOverseerName: null,
      serviceTalkTitle: null,
      closingSongNumber: null,
      publicTalkTitle: null,
      concludingTalkTitle: null,
      weekendClosingSongNumber: null,
      cancelsMidweek: true,
      cancelsWeekend: true,
      createdAt: "2026-10-01T00:00:00Z",
      updatedAt: "2026-10-01T00:00:00Z",
    });

    const meRes = await getMe(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/me",
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
      }) as never,
      ctx,
    );
    expect(jsonBody(meRes).canViewAttendance).toBe(true);
    expect(jsonBody(meRes).canEditAttendance).toBe(true);

    const monthRes = await getAttendance(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/attendance",
        deviceId: "dev_elder",
        token: elderToken,
        privateKey: elderKeys.privateKey,
        query: { month: "11", year: "2026" },
      }) as never,
      ctx,
    );
    expect(monthRes.status).toBe(200);
    const monthData = jsonBody(monthRes);
    expect(monthData.graphs).toBe(true);
    expect(monthData.split).toBe(true);
    const slots = monthData.meetings as Record<string, unknown>[];
    const convSlot = slots.find((s) => s.date === "2026-11-19");
    expect(convSlot?.automaticSkip).toBe(true);
    expect(convSlot?.automaticReason).toBe("Regional convention");

    // Save attendance
    const saveRes = await putAttendance(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/attendance",
        deviceId: "dev_elder",
        token: elderToken,
        privateKey: elderKeys.privateKey,
        body: JSON.stringify({
          month: 11,
          year: 2026,
          meetings: [
            {
              kind: "midweek",
              weekStart: "2026-11-02",
              attendance: 80,
              inPersonAttendance: 71,
              onlineAttendance: 9,
              skipped: false,
              skipReason: null,
              expected: {
                attendance: null,
                inPersonAttendance: null,
                onlineAttendance: null,
                skipped: false,
                skipReason: null,
              },
            },
          ],
        }),
      }) as never,
      ctx,
    );
    expect(saveRes.status).toBe(200);

    // Stale expected triggers 409 clm_attendance_changed
    const conflictRes = await putAttendance(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/attendance",
        deviceId: "dev_elder",
        token: elderToken,
        privateKey: elderKeys.privateKey,
        body: JSON.stringify({
          month: 11,
          year: 2026,
          meetings: [
            {
              kind: "midweek",
              weekStart: "2026-11-02",
              inPersonAttendance: 72,
              onlineAttendance: 8,
              skipped: false,
              expected: { attendance: null },
            },
          ],
        }),
      }) as never,
      ctx,
    );
    expect(conflictRes.status).toBe(409);
    expect(jsonBody(conflictRes).code).toBe("clm_attendance_changed");

    // Service year & recent endpoints
    const syRes = await getServiceYear(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/attendance/service-year",
        deviceId: "dev_elder",
        token: elderToken,
        privateKey: elderKeys.privateKey,
        query: { year: "2027" },
      }) as never,
      ctx,
    );
    expect(syRes.status).toBe(200);
    expect((jsonBody(syRes).months as unknown[]).length).toBe(12);
    expect((jsonBody(syRes).averageAttendanceMonth as Record<string, unknown>).midweek).toBe(80);

    const recentRes = await getRecentAttendance(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/attendance/recent",
        deviceId: "dev_elder",
        token: elderToken,
        privateKey: elderKeys.privateKey,
      }) as never,
      ctx,
    );
    expect(recentRes.status).toBe(200);

    // Memorial: elder cannot write partakers
    const elderMemGet = await getMemorial(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/attendance/memorial",
        deviceId: "dev_elder",
        token: elderToken,
        privateKey: elderKeys.privateKey,
        query: { year: "2026" },
      }) as never,
      ctx,
    );
    expect(jsonBody(elderMemGet).canWritePartakers).toBe(false);

    const elderMemForbidden = await putMemorial(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/attendance/memorial",
        deviceId: "dev_elder",
        token: elderToken,
        privateKey: elderKeys.privateKey,
        body: JSON.stringify({
          year: 2026,
          date: "2026-04-02",
          inPersonAttendance: 120,
          onlineAttendance: 15,
          partakers: 1,
        }),
      }) as never,
      ctx,
    );
    expect(elderMemForbidden.status).toBe(403);
    expect(jsonBody(elderMemForbidden).code).toBe("clm_memorial_partakers_forbidden");

    // Coordinator can write partakers
    const coordMemSave = await putMemorial(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/attendance/memorial",
        deviceId: "dev_coord",
        token: coordToken,
        privateKey: coordKeys.privateKey,
        body: JSON.stringify({
          year: 2026,
          date: "2026-04-02",
          inPersonAttendance: 120,
          onlineAttendance: 15,
          partakers: 1,
        }),
      }) as never,
      ctx,
    );
    expect(coordMemSave.status).toBe(200);
    expect(jsonBody(coordMemSave).attendance).toBe(135);
    expect(jsonBody(coordMemSave).partakers).toBe(1);
    expect(jsonBody(coordMemSave).canWritePartakers).toBe(true);
  });

  it("updates existing attendance records and returns matching GET and PUT shapes with memorial hint", async () => {
    const { db, elderKeys, elderToken } = setupActors();
    const ctx = { db } as never;

    db.tables.memorial_attendance.push({
      id: 1,
      year: 2025,
      eventDate: "2025-04-12",
      inPersonAttendance: 110,
      onlineAttendance: 12,
      attendance: 122,
      partakers: 0,
      createdAt: "2025-04-12T20:00:00Z",
      updatedAt: "2025-04-12T20:00:00Z",
    });

    // Initial create via PUT
    const createRes = await putAttendance(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/attendance",
        deviceId: "dev_elder",
        token: elderToken,
        privateKey: elderKeys.privateKey,
        body: JSON.stringify({
          month: 4,
          year: 2025,
          meetings: [
            {
              kind: "midweek",
              weekStart: "2025-04-07",
              inPersonAttendance: 60,
              onlineAttendance: 10,
              skipped: false,
              skipReason: null,
            },
          ],
        }),
      }) as never,
      ctx,
    );
    expect(createRes.status).toBe(200);

    // Update existing record via PUT with matching expected values
    const updateRes = await putAttendance(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/attendance",
        deviceId: "dev_elder",
        token: elderToken,
        privateKey: elderKeys.privateKey,
        body: JSON.stringify({
          month: 4,
          year: 2025,
          meetings: [
            {
              kind: "midweek",
              weekStart: "2025-04-07",
              inPersonAttendance: 65,
              onlineAttendance: 12,
              skipped: false,
              skipReason: null,
              expected: {
                attendance: 70,
                inPersonAttendance: 60,
                onlineAttendance: 10,
                skipped: false,
                skipReason: null,
              },
            },
          ],
        }),
      }) as never,
      ctx,
    );
    expect(updateRes.status).toBe(200);
    const putData = jsonBody(updateRes);
    expect(putData.memorial).toEqual({ year: 2025, date: "2025-04-12" });
    const putSlot = (putData.meetings as Record<string, unknown>[]).find(
      (s) => s.weekStart === "2025-04-07" && s.kind === "midweek",
    );
    expect(putSlot?.attendance).toBe(77);
    expect(putSlot?.inPersonAttendance).toBe(65);
    expect(putSlot?.onlineAttendance).toBe(12);

    // Subsequent GET returns the exact same shape and values as PUT
    const getRes = await getAttendance(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/attendance",
        deviceId: "dev_elder",
        token: elderToken,
        privateKey: elderKeys.privateKey,
        query: { month: "4", year: "2025" },
      }) as never,
      ctx,
    );
    expect(getRes.status).toBe(200);
    const getData = jsonBody(getRes);
    expect(getData).toEqual(putData);
  });

  it("validates pure helpers for notices, special events, and attendance", () => {
    expect(currentServiceYearFor("2026-09-01")).toBe(2027);
    expect(currentServiceYearFor("2026-08-31")).toBe(2026);
    expect(
      canSeeNoticeAudience(
        { audienceType: "group", audienceGroupLabel: "Group 1" },
        { roleKind: "publisher", groupLabel: "Group 1", isAdmin: false },
      ),
    ).toBe(true);
    expect(
      canSeeNoticeAudience(
        { audienceType: "group", audienceGroupLabel: "Group 1" },
        { roleKind: "publisher", groupLabel: "Group 2", isAdmin: false },
      ),
    ).toBe(false);
    expect(computeNoticeBoardVersion([])).toHaveLength(32);

    const events = [
      {
        eventUid: "ev1",
        eventType: "assembly" as const,
        label: "Assembly",
        startDate: "2027-01-20",
        endDate: "2027-01-20",
        notes: "secret",
        circuitOverseerName: null,
        serviceTalkTitle: null,
        closingSongNumber: null,
        publicTalkTitle: null,
        concludingTalkTitle: null,
        weekendClosingSongNumber: null,
        cancelsMidweek: false,
        cancelsWeekend: true,
        createdAt: "2026-12-01 09:00:00",
        updatedAt: "2026-12-01 09:00:00",
      },
    ];
    expect(filterOverviewEvents(events, "2027-01-01").length).toBe(1);
    expect("notes" in (filterPublicEventsForRange(events, "2027-01-01", "2027-01-31", 10)[0] ?? {})).toBe(false);

    const slots = computeMeetingSlotsForMonth({
      month: 11,
      year: 2026,
      midweekDay: "thursday",
      weekendDay: "sunday",
      events: [],
      records: [],
    });
    expect(slots.length).toBe(9);
    const sy = buildServiceYearAttendance(2027, [], "2026-11-15");
    expect(sy.months.length).toBe(12);
    expect(sy.currentServiceYear).toBe(2027);
  });

  it("validates shared special event validation, conflict, payload, and role helpers", async () => {
    // Field limit constants
    expect(LABEL_MAX_CHARS).toBe(190);
    expect(NOTES_MAX_CHARS).toBe(2000);
    expect(CO_NAME_MAX_CHARS).toBe(190);
    expect(TALK_TITLE_MAX_CHARS).toBe(500);
    expect(CLOSING_SONG_MAX).toBe(999);

    // Coordinator authorization guard
    expect(canManageSpecialEvents("admin", "coordinator")).toBe(true);
    expect(canManageSpecialEvents("participant", "coordinator")).toBe(false);
    expect(canManageSpecialEvents("admin", "elder")).toBe(false);
    expect(canManageSpecialEvents("participant", "publisher")).toBe(false);

    // Optional text and song parsers: create defaults vs update fallbacks & null clearing
    expect(readOptionalText({}, "notes", NOTES_MAX_CHARS)).toEqual({ ok: true, value: null });
    expect(readOptionalText({}, "notes", NOTES_MAX_CHARS, "Existing note")).toEqual({
      ok: true,
      value: "Existing note",
    });
    expect(readOptionalText({ notes: null }, "notes", NOTES_MAX_CHARS, "Existing note")).toEqual({
      ok: true,
      value: null,
    });
    expect(readOptionalText({ notes: "   " }, "notes", NOTES_MAX_CHARS, "Existing note")).toEqual({
      ok: true,
      value: null,
    });
    expect(readOptionalText({ notes: "  Trimmed  " }, "notes", NOTES_MAX_CHARS)).toEqual({
      ok: true,
      value: "Trimmed",
    });
    expect(readOptionalText({ notes: 42 }, "notes", NOTES_MAX_CHARS)).toEqual({
      ok: false,
      value: null,
    });
    expect(readOptionalText({ notes: "x".repeat(NOTES_MAX_CHARS + 1) }, "notes", NOTES_MAX_CHARS)).toEqual({
      ok: false,
      value: null,
    });

    expect(readOptionalSong({}, "closingSongNumber")).toEqual({ ok: true, value: null });
    expect(readOptionalSong({}, "closingSongNumber", 88)).toEqual({ ok: true, value: 88 });
    expect(readOptionalSong({ closingSongNumber: null }, "closingSongNumber", 88)).toEqual({
      ok: true,
      value: null,
    });
    expect(readOptionalSong({ closingSongNumber: 120 }, "closingSongNumber")).toEqual({
      ok: true,
      value: 120,
    });
    expect(readOptionalSong({ closingSongNumber: 0 }, "closingSongNumber")).toEqual({
      ok: false,
      value: null,
    });
    expect(readOptionalSong({ closingSongNumber: CLOSING_SONG_MAX + 1 }, "closingSongNumber")).toEqual({
      ok: false,
      value: null,
    });
    expect(readOptionalSong({ closingSongNumber: 12.5 }, "closingSongNumber")).toEqual({
      ok: false,
      value: null,
    });

    // Combined optional fields parser: create defaults & update fallbacks
    const createdFields = parseSpecialEventOptionalFields({
      notes: "  Hospitality  ",
      circuitOverseerName: "Br. Smith",
      closingSongNumber: 55,
    });
    expect(createdFields).toEqual({
      ok: true,
      fields: {
        notes: "Hospitality",
        circuitOverseerName: "Br. Smith",
        serviceTalkTitle: null,
        closingSongNumber: 55,
        publicTalkTitle: null,
        concludingTalkTitle: null,
        weekendClosingSongNumber: null,
      },
    });

    const existingFields = {
      notes: "Keep note",
      circuitOverseerName: "Br. Existing",
      serviceTalkTitle: "Old Service Talk",
      closingSongNumber: 40,
      publicTalkTitle: "Old Public Talk",
      concludingTalkTitle: "Old Concluding",
      weekendClosingSongNumber: 90,
    };
    const updatedFields = parseSpecialEventOptionalFields(
      { notes: null, closingSongNumber: null, serviceTalkTitle: "New Service Talk" },
      existingFields,
    );
    expect(updatedFields).toEqual({
      ok: true,
      fields: {
        notes: null,
        circuitOverseerName: "Br. Existing",
        serviceTalkTitle: "New Service Talk",
        closingSongNumber: null,
        publicTalkTitle: "Old Public Talk",
        concludingTalkTitle: "Old Concluding",
        weekendClosingSongNumber: 90,
      },
    });
    expect(parseSpecialEventOptionalFields({ weekendClosingSongNumber: "not-a-number" }).ok).toBe(false);

    // Cancellation normalization: create defaults vs update fallbacks vs circuit-visit override
    expect(normalizeSpecialEventCancellations("assembly", {})).toEqual({
      cancelsMidweek: true,
      cancelsWeekend: true,
    });
    expect(normalizeSpecialEventCancellations("convention", { cancelsMidweek: false })).toEqual({
      cancelsMidweek: false,
      cancelsWeekend: true,
    });
    expect(normalizeSpecialEventCancellations("memorial", {})).toEqual({
      cancelsMidweek: false,
      cancelsWeekend: false,
    });
    expect(
      normalizeSpecialEventCancellations("circuit-visit", {
        cancelsMidweek: true,
        cancelsWeekend: true,
      }),
    ).toEqual({
      cancelsMidweek: false,
      cancelsWeekend: false,
    });
    expect(
      normalizeSpecialEventCancellations("assembly", {}, { cancelsMidweek: false, cancelsWeekend: true }),
    ).toEqual({
      cancelsMidweek: false,
      cancelsWeekend: true,
    });
    expect(
      normalizeSpecialEventCancellations(
        "circuit-visit",
        {},
        { cancelsMidweek: true, cancelsWeekend: true },
      ),
    ).toEqual({
      cancelsMidweek: false,
      cancelsWeekend: false,
    });

    // Circuit-visit span and overlap checks
    expect(isCircuitVisitSpanValid("2027-02-02", "2027-02-08")).toBe(true);
    expect(isCircuitVisitSpanValid("2027-02-02", "2027-02-09")).toBe(false);

    const db = createMockDb({
      special_events: [
        {
          id: 50,
          eventUid: "ev_co_1",
          eventType: "circuit-visit",
          label: "CO Visit 1",
          startDate: "2027-03-02",
          endDate: "2027-03-07",
          notes: null,
          circuitOverseerName: null,
          serviceTalkTitle: null,
          closingSongNumber: null,
          publicTalkTitle: null,
          concludingTalkTitle: null,
          weekendClosingSongNumber: null,
          cancelsMidweek: false,
          cancelsWeekend: false,
          createdAt: "2027-01-01T00:00:00Z",
          updatedAt: "2027-01-01T00:00:00Z",
        },
      ],
    });

    const nonCoCheck = await checkCircuitVisitConflict(
      db as never,
      "convention",
      "2027-03-01",
      "2027-03-15",
    );
    expect(nonCoCheck).toEqual({ ok: true });

    const spanCheck = await checkCircuitVisitConflict(
      db as never,
      "circuit-visit",
      "2027-04-01",
      "2027-04-08",
    );
    expect(spanCheck).toEqual({
      ok: false,
      code: "circuit_visit_week_span",
      message: "A circuit visit must fall within a single meeting week.",
    });

    const conflictCheck = await checkCircuitVisitConflict(
      db as never,
      "circuit-visit",
      "2027-03-05",
      "2027-03-08",
    );
    expect(conflictCheck).toEqual({
      ok: false,
      code: "circuit_visit_week_conflict",
      message: "Another circuit visit is already scheduled for those dates.",
    });

    const selfExcludedCheck = await checkCircuitVisitConflict(
      db as never,
      "circuit-visit",
      "2027-03-05",
      "2027-03-08",
      "ev_co_1",
    );
    expect(selfExcludedCheck).toEqual({ ok: true });

    // Write payload assembly & null-stripping for non-circuit-visit events
    const coPayload = buildSpecialEventWritePayload({
      eventType: "circuit-visit",
      label: "CO Visit",
      startDate: "2027-05-04",
      endDate: "2027-05-09",
      optionalFields: existingFields,
      cancelsMidweek: true,
      cancelsWeekend: true,
      updatedAt: "2027-01-02T00:00:00Z",
    });
    expect(coPayload).toEqual({
      eventType: "circuit-visit",
      label: "CO Visit",
      startDate: "2027-05-04",
      endDate: "2027-05-09",
      notes: "Keep note",
      circuitOverseerName: "Br. Existing",
      serviceTalkTitle: "Old Service Talk",
      closingSongNumber: 40,
      publicTalkTitle: "Old Public Talk",
      concludingTalkTitle: "Old Concluding",
      weekendClosingSongNumber: 90,
      cancelsMidweek: false,
      cancelsWeekend: false,
      updatedAt: "2027-01-02T00:00:00Z",
    });

    const strippedPayload = buildSpecialEventWritePayload({
      eventType: "assembly",
      label: "Circuit Assembly",
      startDate: "2027-05-15",
      endDate: "2027-05-15",
      optionalFields: existingFields,
      cancelsMidweek: false,
      cancelsWeekend: true,
      updatedAt: "2027-01-02T00:00:00Z",
    });
    expect(strippedPayload).toEqual({
      eventType: "assembly",
      label: "Circuit Assembly",
      startDate: "2027-05-15",
      endDate: "2027-05-15",
      notes: "Keep note",
      circuitOverseerName: null,
      serviceTalkTitle: null,
      closingSongNumber: null,
      publicTalkTitle: null,
      concludingTalkTitle: null,
      weekendClosingSongNumber: null,
      cancelsMidweek: false,
      cancelsWeekend: true,
      updatedAt: "2027-01-02T00:00:00Z",
    });
  });
});

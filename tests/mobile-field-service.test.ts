import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCanonicalRequest, hashMobileSecret } from "../sp/lib/mobile-auth";
import {
  buildBranchReportSummary,
  computeMonthlyS1Totals,
  hoursToTenths,
  isOpenReportMonth,
  splitDisplayName,
} from "../sp/lib/mobile-field-service";
import { GET as getMe } from "../sp/app/clm-mobile/v1/me/route";
import { GET as getReports, PUT as putReports } from "../sp/app/clm-mobile/v1/reports/route";
import {
  GET as getFieldService,
  PUT as putFieldService,
} from "../sp/app/clm-mobile/v1/field-service/route";
import { POST as postCarryForward } from "../sp/app/clm-mobile/v1/pioneer-hours/carry-forward/route";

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
    hall_bridge_cards: [...(seed?.hall_bridge_cards ?? [])],
    service_reports: [...(seed?.service_reports ?? [])],
    pioneer_hour_entries: [...(seed?.pioneer_hour_entries ?? [])],
    branch_report_submissions: [...(seed?.branch_report_submissions ?? [])],
  };
  let nextId = 900;

  function makeTable(name: string) {
    return {
      list: async (opts?: ListOpts) => {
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
      get: async (id: number) => (tables[name] ?? []).find((r) => r.id === id) ?? null,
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
    system: new Proxy({}, { get: (_t, prop: string) => makeTable(prop) }),
  };
}

function makeQuery(entries: Record<string, string> = {}) {
  const pairs = Object.entries(entries);
  return {
    get: (name: string) => (Object.hasOwn(entries, name) ? entries[name] : null),
    getAll: (name: string) => (Object.hasOwn(entries, name) ? [entries[name]!] : []),
    has: (name: string) => Object.hasOwn(entries, name),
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
  return {
    method: opts.method,
    path: opts.routePath,
    params: {},
    query: makeQuery(opts.query),
    body,
    headers: {
      authorization: `Bearer ${opts.token}`,
      "x-clm-device-id": opts.deviceId,
      "x-clm-timestamp": ts,
      "x-clm-nonce": nonce,
      "x-clm-signature": signer.sign(opts.privateKey).toString("base64url"),
    },
  };
}

function jsonBody(res: unknown): Record<string, unknown> {
  return JSON.parse((res as { body?: string }).body ?? "{}") as Record<string, unknown>;
}

describe("field service reports, group leader, and S-1 branch report", () => {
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
    const secKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const leadKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pubKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });

    const secToken = randomBytes(24).toString("hex");
    const leadToken = randomBytes(24).toString("hex");
    const pubToken = randomBytes(24).toString("hex");
    const farFuture = "2030-01-01 00:00:00";

    const db = createMockDb({
      workspace_settings: [
        {
          id: 1,
          singletonKey: "default",
          congregationName: "Riverside Congregation",
          privacyNoticeEnabled: false,
          privacyNoticeRevision: 0,
          privacyNoticeText: "",
          privacyNoticeButtonLabel: "OK",
        },
      ],
      participants: [
        { id: 10, participantUid: "p_sec", displayName: "Alex Morgan", groupLabel: "Group 1", roleKind: "secretary", active: true, privacyNoticeRevisionAck: 0 },
        { id: 11, participantUid: "p_lead", displayName: "Jordan Lee", groupLabel: "Group 1", roleKind: "group_overseer", active: true, privacyNoticeRevisionAck: 0 },
        { id: 12, participantUid: "p_pub1", displayName: "Sam Taylor", groupLabel: "Group 1", roleKind: "publisher", active: true, privacyNoticeRevisionAck: 0 },
        { id: 13, participantUid: "p_pub2", displayName: "Chris Reed", groupLabel: "Group 2", roleKind: "publisher", active: true, privacyNoticeRevisionAck: 0 },
      ],
      mobile_devices: [
        {
          id: 100,
          deviceUid: "dev_sec",
          participantId: 10,
          mode: "admin",
          platform: "android",
          scopesJson: JSON.stringify(["schedule:read", "assignments:self", "field-service:read", "field-service:write"]),
          accessTokenHash: hashMobileSecret("mobile.access", secToken, tokenKeyBuf),
          refreshTokenHash: hashMobileSecret("mobile.refresh", randomBytes(24).toString("hex"), tokenKeyBuf),
          publicKeySpkiB64: secKeys.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
          accessExpiresAt: farFuture,
          refreshExpiresAt: farFuture,
          revokedAt: null,
          lastSeenAt: null,
        },
        {
          id: 101,
          deviceUid: "dev_lead",
          participantId: 11,
          mode: "participant",
          platform: "android",
          scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
          accessTokenHash: hashMobileSecret("mobile.access", leadToken, tokenKeyBuf),
          refreshTokenHash: hashMobileSecret("mobile.refresh", randomBytes(24).toString("hex"), tokenKeyBuf),
          publicKeySpkiB64: leadKeys.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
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

    return { db, secKeys, leadKeys, pubKeys, secToken, leadToken, pubToken };
  }

  it("supports self-report GET/PUT with validation and creditHours preservation", async () => {
    const { db, pubKeys, pubToken } = setupActors();
    const ctx = { db } as never;
    const today = new Date().toISOString().slice(0, 10);
    const year = Number(today.slice(0, 4));
    const month = Number(today.slice(5, 7));

    const getRes = await getReports(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/reports", deviceId: "dev_pub", token: pubToken, privateKey: pubKeys.privateKey }) as never,
      ctx,
    );
    expect(getRes.status).toBe(200);
    expect((jsonBody(getRes).periods as unknown[]).length).toBe(2);

    // Reject hours without auxiliary pioneer
    const badHours = await putReports(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/reports",
        deviceId: "dev_pub",
        token: pubToken,
        privateKey: pubKeys.privateKey,
        body: JSON.stringify({ month, year, sharedInMinistry: true, auxiliaryPioneer: false, hours: 15 }),
      }) as never,
      ctx,
    );
    expect(badHours.status).toBe(400);
    expect(jsonBody(badHours).code).toBe("clm_hours_not_reported");

    // Save auxiliary pioneer report with creditHours
    const saved1 = await putReports(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/reports",
        deviceId: "dev_pub",
        token: pubToken,
        privateKey: pubKeys.privateKey,
        body: JSON.stringify({ month, year, sharedInMinistry: true, auxiliaryPioneer: true, bibleStudies: 2, hours: 30.5, creditHours: 4.5, remarks: "Great month" }),
      }) as never,
      ctx,
    );
    expect(saved1.status).toBe(200);
    expect((jsonBody(saved1).report as Record<string, unknown>).hours).toBe(30.5);
    expect((jsonBody(saved1).report as Record<string, unknown>).creditHours).toBe(4.5);

    // Omitting creditHours preserves 4.5
    const saved2 = await putReports(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/reports",
        deviceId: "dev_pub",
        token: pubToken,
        privateKey: pubKeys.privateKey,
        body: JSON.stringify({ month, year, sharedInMinistry: true, auxiliaryPioneer: true, bibleStudies: 3, hours: 32 }),
      }) as never,
      ctx,
    );
    expect(saved2.status).toBe(200);
    expect((jsonBody(saved2).report as Record<string, unknown>).creditHours).toBe(4.5);
  });

  it("enforces live group overseer access, remarks ban, and S-1 branch report note", async () => {
    const { db, secKeys, leadKeys, pubKeys, secToken, leadToken, pubToken } = setupActors();
    const ctx = { db } as never;
    const today = new Date().toISOString().slice(0, 10);
    const year = Number(today.slice(0, 4));
    const month = Number(today.slice(5, 7));

    // /me includes groupLeader only for active participant-mode overseer
    const leadMe = await getMe(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/me", deviceId: "dev_lead", token: leadToken, privateKey: leadKeys.privateKey }) as never,
      ctx,
    );
    expect(jsonBody(leadMe).groupLeader).toBeTruthy();

    const pubMe = await getMe(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/me", deviceId: "dev_pub", token: pubToken, privateKey: pubKeys.privateKey }) as never,
      ctx,
    );
    expect("groupLeader" in jsonBody(pubMe)).toBe(false);

    // Regular publisher denied field-service
    const pubDenied = await getFieldService(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/field-service", deviceId: "dev_pub", token: pubToken, privateKey: pubKeys.privateKey }) as never,
      ctx,
    );
    expect(pubDenied.status).toBe(403);
    expect(jsonBody(pubDenied).code).toBe("clm_group_leader_required");

    // Leader sees only Group 1
    const leadList = await getFieldService(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/field-service", deviceId: "dev_lead", token: leadToken, privateKey: leadKeys.privateKey, query: { month: String(month), year: String(year) } }) as never,
      ctx,
    );
    expect(leadList.status).toBe(200);
    expect(jsonBody(leadList).groupLeaderAccess).toBe(true);
    expect(jsonBody(leadList).canManageFieldServiceMeetings).toBe(false);
    const leadReports = jsonBody(leadList).reports as Record<string, unknown>[];
    expect(leadReports.every((r) => r.participantId !== "p_pub2")).toBe(true);

    // Leader blocked from filling in remarks
    const badRemark = await putFieldService(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/field-service",
        deviceId: "dev_lead",
        token: leadToken,
        privateKey: leadKeys.privateKey,
        body: JSON.stringify({
          month,
          year,
          reports: [{ participantId: "p_pub1", ministry: true, bibleStudies: 0, hours: null, pioneerAux: false, remarks: "No notes allowed" }],
        }),
      }) as never,
      ctx,
    );
    expect(badRemark.status).toBe(400);
    expect(jsonBody(badRemark).code).toBe("clm_remarks_not_allowed");

    // Leader fills in missing report for Group 1 publisher
    const leadSave = await putFieldService(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/field-service",
        deviceId: "dev_lead",
        token: leadToken,
        privateKey: leadKeys.privateKey,
        body: JSON.stringify({
          month,
          year,
          reports: [{ participantId: "p_pub1", ministry: true, bibleStudies: 1, hours: null, pioneerAux: false, remarks: "" }],
        }),
      }) as never,
      ctx,
    );
    expect(leadSave.status).toBe(200);

    // Leader cannot overwrite already-sent report with different values
    const conflict = await putFieldService(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/field-service",
        deviceId: "dev_lead",
        token: leadToken,
        privateKey: leadKeys.privateKey,
        body: JSON.stringify({
          month,
          year,
          reports: [{ participantId: "p_pub1", ministry: true, bibleStudies: 3, hours: null, pioneerAux: false, remarks: "" }],
        }),
      }) as never,
      ctx,
    );
    expect(conflict.status).toBe(409);
    expect(jsonBody(conflict).code).toBe("clm_report_already_sent");

    // Seed S-1 sent state and confirm secretary sees branchReport note
    db.tables.branch_report_submissions.push({
      id: 1,
      periodKey: `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`,
      month,
      year,
      state: "sent",
      sentAt: "2030-04-05T10:00:00.000Z",
      sentReportCount: 5,
      lateReportCount: 1,
    });
    const secList = await getFieldService(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/field-service", deviceId: "dev_sec", token: secToken, privateKey: secKeys.privateKey, query: { month: String(month), year: String(year) } }) as never,
      ctx,
    );
    expect(secList.status).toBe(200);
    expect((jsonBody(secList).branchReport as Record<string, unknown>).state).toBe("sent");
    expect((jsonBody(secList).reports as unknown[]).length).toBe(4);
  });

  it("validates pure field service helpers", () => {
    expect(hoursToTenths(50.5)).toEqual({ ok: true, value: 505 });
    expect(hoursToTenths(800).ok).toBe(false);
    expect(isOpenReportMonth(2026, 11, "2026-12-05")).toBe(true);
    expect(isOpenReportMonth(2026, 9, "2026-12-05")).toBe(false);
    expect(splitDisplayName("Alex Morgan")).toEqual({ firstName: "Alex", lastName: "Morgan" });

    const note = buildBranchReportSummary(null, 1, 0, 1);
    expect(note?.state).toBe("running");
    expect(note?.note).toContain("1 late report");

    const totals = computeMonthlyS1Totals([
      {
        id: 1,
        reportKey: "p1:2026-11",
        participantId: 1,
        participantUid: "p1",
        month: 11,
        year: 2026,
        sharedInMinistry: true,
        bibleStudies: 2,
        auxiliaryPioneer: true,
        hoursTenths: 305,
        creditHoursTenths: 50,
        remarks: null,
        submittedBy: "self",
        submittedByParticipantId: 1,
        locked: false,
        createdAt: "",
        updatedAt: "",
      },
    ]);
    expect(totals.publishersReporting).toBe(1);
    expect(totals.auxiliaryPioneers).toBe(1);
    expect(totals.totalHours).toBe(31);
    expect(totals.totalBibleStudies).toBe(2);
  });

  it("blocks pioneer carry-forward on locked congregation reports and closed months while keeping remarks hidden", async () => {
    const { db, secKeys, leadKeys, pubKeys, secToken, leadToken, pubToken } = setupActors();
    const ctx = { db } as never;
    const today = new Date().toISOString().slice(0, 10);
    const curYear = Number(today.slice(0, 4));
    const curMonth = Number(today.slice(5, 7));
    const curMonthStr = String(curMonth).padStart(2, "0");
    // 3 months prior is always outside the open (current + previous) report window
    const closedDate = new Date(Date.UTC(curYear, curMonth - 4, 15));
    const closedYear = closedDate.getUTCFullYear();
    const closedMonth = closedDate.getUTCMonth() + 1;
    const closedMonthStr = String(closedMonth).padStart(2, "0");
    const canaryRemark = "INTERNAL_CONGREGATION_REMARK_CANARY";

    // Seed pioneer hour entries for both the open current month and a closed historical month
    db.tables.pioneer_hour_entries.push(
      {
        id: 501,
        entryKey: `p_pub1|${curYear}-${curMonthStr}-02`,
        participantId: 12,
        entryDate: `${curYear}-${curMonthStr}-02`,
        minutes: 180,
        creditMinutes: 60,
        creditKind: "ldc",
        note: "Open month entry",
      },
      {
        id: 502,
        entryKey: `p_pub1|${closedYear}-${closedMonthStr}-02`,
        participantId: 12,
        entryDate: `${closedYear}-${closedMonthStr}-02`,
        minutes: 240,
        creditMinutes: 0,
        creditKind: null,
        note: "Closed month entry",
      },
    );

    // 1. Admin records locked congregation reports with internal remarks for both months
    const adminOpenRes = await putFieldService(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/field-service",
        deviceId: "dev_sec",
        token: secToken,
        privateKey: secKeys.privateKey,
        body: JSON.stringify({
          month: curMonth,
          year: curYear,
          reports: [
            {
              participantId: "p_pub1",
              ministry: true,
              bibleStudies: 2,
              hours: 50,
              pioneerAux: true,
              remarks: canaryRemark,
            },
          ],
        }),
      }) as never,
      ctx,
    );
    expect(adminOpenRes.status).toBe(200);

    const adminClosedRes = await putFieldService(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/field-service",
        deviceId: "dev_sec",
        token: secToken,
        privateKey: secKeys.privateKey,
        body: JSON.stringify({
          month: closedMonth,
          year: closedYear,
          reports: [
            {
              participantId: "p_pub1",
              ministry: true,
              bibleStudies: 1,
              hours: 40,
              pioneerAux: true,
              remarks: canaryRemark,
            },
          ],
        }),
      }) as never,
      ctx,
    );
    expect(adminClosedRes.status).toBe(200);

    // 2. Publisher carry-forward against locked open-month congregation report must fail with 409 clm_report_locked
    const cfOpenRes = await postCarryForward(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/pioneer-hours/carry-forward",
        deviceId: "dev_pub",
        token: pubToken,
        privateKey: pubKeys.privateKey,
        body: JSON.stringify({ year: curYear, month: curMonth, separateCredit: true }),
      }) as never,
      ctx,
    );
    expect(cfOpenRes.status).toBe(409);
    expect(jsonBody(cfOpenRes).code).toBe("clm_report_locked");

    // 3. Publisher carry-forward against closed historical month must fail with 409 clm_report_month_closed
    const cfClosedRes = await postCarryForward(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/pioneer-hours/carry-forward",
        deviceId: "dev_pub",
        token: pubToken,
        privateKey: pubKeys.privateKey,
        body: JSON.stringify({ year: closedYear, month: closedMonth }),
      }) as never,
      ctx,
    );
    expect(cfClosedRes.status).toBe(409);
    expect(jsonBody(cfClosedRes).code).toBe("clm_report_month_closed");

    // Verify both DB rows remain completely unchanged
    const openRow = db.tables.service_reports.find((r) => r.year === curYear && r.month === curMonth);
    expect(openRow?.hoursTenths).toBe(500);
    expect(openRow?.submittedBy).toBe("congregation");
    expect(openRow?.locked).toBe(true);
    expect(openRow?.remarks).toBe(canaryRemark);

    const closedRow = db.tables.service_reports.find((r) => r.year === closedYear && r.month === closedMonth);
    expect(closedRow?.hoursTenths).toBe(400);
    expect(closedRow?.submittedBy).toBe("congregation");
    expect(closedRow?.locked).toBe(true);
    expect(closedRow?.remarks).toBe(canaryRemark);

    // 4. Publisher GET /reports sees 50h, sentBy: "congregation", locked: true, and remarks: null
    const pubReportsRes = await getReports(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/reports",
        deviceId: "dev_pub",
        token: pubToken,
        privateKey: pubKeys.privateKey,
      }) as never,
      ctx,
    );
    expect(pubReportsRes.status).toBe(200);
    const pubPeople = jsonBody(pubReportsRes).people as { reports: { year: number; month: number; report: Record<string, unknown> | null }[] }[];
    const curSelfReport = pubPeople[0]?.reports.find((r) => r.year === curYear && r.month === curMonth)?.report;
    expect(curSelfReport?.hours).toBe(50);
    expect(curSelfReport?.sentBy).toBe("congregation");
    expect(curSelfReport?.locked).toBe(true);
    expect(curSelfReport?.remarks).toBeNull();

    // 5. Group leader GET /field-service sees remarks: null, while admin still sees the congregation remark
    const leadFsRes = await getFieldService(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/field-service",
        deviceId: "dev_lead",
        token: leadToken,
        privateKey: leadKeys.privateKey,
        query: { month: String(curMonth), year: String(curYear) },
      }) as never,
      ctx,
    );
    expect(leadFsRes.status).toBe(200);
    const leadPubEntry = (jsonBody(leadFsRes).reports as Record<string, unknown>[]).find((r) => r.participantId === "p_pub1");
    expect(leadPubEntry?.hours).toBe(50);
    expect(leadPubEntry?.submittedBy).toBe("congregation");
    expect(leadPubEntry?.remarks).toBeNull();

    const adminFsRes = await getFieldService(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/field-service",
        deviceId: "dev_sec",
        token: secToken,
        privateKey: secKeys.privateKey,
        query: { month: String(curMonth), year: String(curYear) },
      }) as never,
      ctx,
    );
    expect(adminFsRes.status).toBe(200);
    const adminPubEntry = (jsonBody(adminFsRes).reports as Record<string, unknown>[]).find((r) => r.participantId === "p_pub1");
    expect(adminPubEntry?.remarks).toBe(canaryRemark);

    // 6. Defense in depth: even if a locked row had submittedBy: "self", remarks stay hidden from publisher and group leader
    if (openRow) {
      openRow.submittedBy = "self";
    }
    const pubReportsDefense = await getReports(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/reports",
        deviceId: "dev_pub",
        token: pubToken,
        privateKey: pubKeys.privateKey,
      }) as never,
      ctx,
    );
    const defenseSelf = (jsonBody(pubReportsDefense).people as { reports: { year: number; month: number; report: Record<string, unknown> | null }[] }[])[0]
      ?.reports.find((r) => r.year === curYear && r.month === curMonth)?.report;
    expect(defenseSelf?.remarks).toBeNull();

    const leadFsDefense = await getFieldService(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/field-service",
        deviceId: "dev_lead",
        token: leadToken,
        privateKey: leadKeys.privateKey,
        query: { month: String(curMonth), year: String(curYear) },
      }) as never,
      ctx,
    );
    const defenseLead = (jsonBody(leadFsDefense).reports as Record<string, unknown>[]).find((r) => r.participantId === "p_pub1");
    expect(defenseLead?.remarks).toBeNull();
  });

  it("allows pioneer carry-forward on unlocked open months and sets createdAt on new rows", async () => {
    const { db, pubKeys, pubToken } = setupActors();
    const ctx = { db } as never;
    const today = new Date().toISOString().slice(0, 10);
    const curYear = Number(today.slice(0, 4));
    const curMonth = Number(today.slice(5, 7));
    const curMonthStr = String(curMonth).padStart(2, "0");

    db.tables.pioneer_hour_entries.push({
      id: 601,
      entryKey: `p_pub1|${curYear}-${curMonthStr}-03`,
      participantId: 12,
      entryDate: `${curYear}-${curMonthStr}-03`,
      minutes: 150,
      creditMinutes: 30,
      creditKind: "ldc",
      note: "Service",
    });

    const createRes = await postCarryForward(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/pioneer-hours/carry-forward",
        deviceId: "dev_pub",
        token: pubToken,
        privateKey: pubKeys.privateKey,
        body: JSON.stringify({ year: curYear, month: curMonth, separateCredit: true }),
      }) as never,
      ctx,
    );
    expect(createRes.status).toBe(200);
    expect(jsonBody(createRes)).toEqual({
      year: curYear,
      month: curMonth,
      hours: 2.5,
      creditHours: 0.5,
      carriedForward: true,
    });
    expect(db.tables.service_reports.length).toBe(1);
    expect(typeof db.tables.service_reports[0]?.createdAt).toBe("string");
    expect(db.tables.service_reports[0]?.locked).toBe(false);
    expect(db.tables.service_reports[0]?.submittedBy).toBe("self");

    // Add another entry and carry forward again into the unlocked self report
    db.tables.pioneer_hour_entries.push({
      id: 602,
      entryKey: `p_pub1|${curYear}-${curMonthStr}-04`,
      participantId: 12,
      entryDate: `${curYear}-${curMonthStr}-04`,
      minutes: 90,
      creditMinutes: 0,
      creditKind: null,
      note: "More service",
    });

    const updateRes = await postCarryForward(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/pioneer-hours/carry-forward",
        deviceId: "dev_pub",
        token: pubToken,
        privateKey: pubKeys.privateKey,
        body: JSON.stringify({ year: curYear, month: curMonth, separateCredit: true }),
      }) as never,
      ctx,
    );
    expect(updateRes.status).toBe(200);
    expect(jsonBody(updateRes).hours).toBe(4);
    expect(db.tables.service_reports.length).toBe(1);
    expect(db.tables.service_reports[0]?.hoursTenths).toBe(40);
  });
});

import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCanonicalRequest, hashMobileSecret } from "../sp/lib/mobile-auth";
import { monthDateBounds } from "../sp/lib/mobile-pioneers";
import { GET as getAdminOverview } from "../sp/app/clm-mobile/v1/overview/admin/route";
import { GET as getPioneerHours } from "../sp/app/clm-mobile/v1/pioneer-hours/route";
import {
  DELETE as deletePioneerEntry,
  PUT as putPioneerEntry,
} from "../sp/app/clm-mobile/v1/pioneer-hours/[date]/route";
import { PUT as putPioneerGoal } from "../sp/app/clm-mobile/v1/pioneer-hours/goal/[period]/route";
import { POST as postCarryForward } from "../sp/app/clm-mobile/v1/pioneer-hours/carry-forward/route";
import {
  GET as getAuxForm,
  POST as postAuxApply,
} from "../sp/app/clm-mobile/v1/auxiliary-pioneer/route";
import { POST as postAuxApprove } from "../sp/app/clm-mobile/v1/auxiliary-pioneer/applications/[id]/approve/route";
import {
  GET as getProposals,
  POST as postProposal,
} from "../sp/app/clm-mobile/v1/messages/proposals/route";
import { POST as postProposalApprove } from "../sp/app/clm-mobile/v1/messages/proposals/[id]/approve/route";
import {
  GET as getAssignmentNotices,
  POST as postAssignmentNotice,
} from "../sp/app/clm-mobile/v1/assignment-notices/route";
import { POST as postAssignmentNoticeHandled } from "../sp/app/clm-mobile/v1/assignment-notices/[id]/handled/route";
import {
  GET as getAwayDates,
  POST as postAwayDate,
} from "../sp/app/clm-mobile/v1/away-dates/route";
import { POST as postAwayDateRemove } from "../sp/app/clm-mobile/v1/away-dates/remove/route";
import { GET as getFsm } from "../sp/app/clm-mobile/v1/field-service-meetings/route";
import { PUT as putFsmArrangement } from "../sp/app/clm-mobile/v1/field-service-meetings/arrangements/route";
import { POST as postGroupVisitsGenerate } from "../sp/app/clm-mobile/v1/group-visits/generate/route";
import {
  GET as getPublicTalks,
  POST as postPublicTalk,
} from "../sp/app/clm-mobile/v1/public-talks/route";
import { GET as getPublicTalkProgramme } from "../sp/app/clm-mobile/v1/public-talk-programme/route";
import { POST as postHospitality } from "../sp/app/clm-mobile/v1/public-talks/[id]/hospitality/route";
import {
  GET as getShepherding,
  PUT as putShepherding,
} from "../sp/app/clm-mobile/v1/shepherding-calls/route";
import { GET as getShepherdingOverview } from "../sp/app/clm-mobile/v1/shepherding-calls/overview/route";
import { GET as getWitnessing } from "../sp/app/clm-mobile/v1/public-witnessing/route";
import { POST as postBookShift } from "../sp/app/clm-mobile/v1/public-witnessing/shifts/[id]/book/route";
import { POST as postCancelShift } from "../sp/app/clm-mobile/v1/public-witnessing/shifts/[id]/cancel/route";
import { GET as getMyTerritories } from "../sp/app/clm-mobile/v1/my-territories/route";
import { POST as postIssueTerritory } from "../sp/app/clm-mobile/v1/territory-servant/cards/[id]/issue/route";
import { POST as postReturnTerritory } from "../sp/app/clm-mobile/v1/my-territories/[id]/return/route";
import {
  GET as getSelfEmergency,
  PUT as putSelfEmergency,
} from "../sp/app/clm-mobile/v1/self-emergency-info/route";
import {
  GET as getEmergencyFamilies,
  POST as postEmergencyFamily,
} from "../sp/app/clm-mobile/v1/emergency-families/route";
import { GET as getEmergencyFamilyDetail } from "../sp/app/clm-mobile/v1/emergency-families/[id]/route";

type Row = Record<string, unknown> & { id: number };

function createMockDb(seed?: Partial<Record<string, Row[]>>) {
  const tables: Record<string, Row[]> = {
    workspace_settings: [...(seed?.workspace_settings ?? [])],
    participants: [...(seed?.participants ?? [])],
    pioneer_profiles: [...(seed?.pioneer_profiles ?? [])],
    mobile_devices: [...(seed?.mobile_devices ?? [])],
    mobile_request_nonces: [...(seed?.mobile_request_nonces ?? [])],
    pioneer_hour_entries: [...(seed?.pioneer_hour_entries ?? [])],
    pioneer_hour_goals: [...(seed?.pioneer_hour_goals ?? [])],
    service_reports: [...(seed?.service_reports ?? [])],
    auxiliary_pioneer_applications: [...(seed?.auxiliary_pioneer_applications ?? [])],
    notice_proposals: [...(seed?.notice_proposals ?? [])],
    notices: [...(seed?.notices ?? [])],
    special_events: [...(seed?.special_events ?? [])],
    assignment_notices: [...(seed?.assignment_notices ?? [])],
    away_dates: [...(seed?.away_dates ?? [])],
    field_service_arrangements: [...(seed?.field_service_arrangements ?? [])],
    field_service_dates: [...(seed?.field_service_dates ?? [])],
    group_visits: [...(seed?.group_visits ?? [])],
    public_talks: [...(seed?.public_talks ?? [])],
    away_talks: [...(seed?.away_talks ?? [])],
    shepherding_calls: [...(seed?.shepherding_calls ?? [])],
    public_witnessing_shifts: [...(seed?.public_witnessing_shifts ?? [])],
    public_witnessing_bookings: [...(seed?.public_witnessing_bookings ?? [])],
    territories: [...(seed?.territories ?? [])],
    territory_requests: [...(seed?.territory_requests ?? [])],
    emergency_families: [...(seed?.emergency_families ?? [])],
    emergency_deletion_requests: [...(seed?.emergency_deletion_requests ?? [])],
  };
  let nextId = 1000;
  const queryLog: { table: string; method: string; opts?: unknown }[] = [];
  const listCalls: {
    table: string;
    opts?: {
      where?: Record<string, unknown>;
      orderBy?: Record<string, "asc" | "desc">;
      limit?: number;
      columns?: Record<string, boolean>;
    };
    returnedCount: number;
  }[] = [];
  const projQueryLog: Array<{
    table: string;
    op: "list" | "get";
    columns?: Record<string, boolean>;
    bytes: number;
  }> = [];

  function matchesWhere(row: Row, where?: Record<string, unknown>): boolean {
    if (!where) return true;
    return Object.entries(where).every(([k, v]) => {
      if (v !== null && typeof v === "object" && !Array.isArray(v)) {
        const ops = v as Record<string, unknown>;
        if ("isNull" in ops && ops.isNull === true) {
          return row[k] === null || row[k] === undefined;
        }
        if ("in" in ops && Array.isArray(ops.in) && !ops.in.includes(row[k])) return false;
        if ("gte" in ops && !(String(row[k] ?? "") >= String(ops.gte ?? ""))) return false;
        if ("lte" in ops && !(String(row[k] ?? "") <= String(ops.lte ?? ""))) return false;
        return true;
      }
      return row[k] === v;
    });
  }

  function projectRow(row: Row, columns?: Record<string, boolean>): Row {
    if (!columns) return { ...row };
    const entries = Object.entries(columns);
    const hasTrue = entries.some(([, v]) => v === true);
    const out: Record<string, unknown> = {};
    if (hasTrue) {
      for (const [k, v] of entries) {
        if (v === true && k in row) out[k] = row[k];
      }
    } else {
      for (const [k, v] of Object.entries(row)) {
        if (columns[k] !== false) out[k] = v;
      }
    }
    return out as Row;
  }

  function makeTable(name: string) {
    return {
      list: async (opts?: {
        where?: Record<string, unknown>;
        orderBy?: Record<string, "asc" | "desc">;
        limit?: number;
        columns?: Record<string, boolean>;
      }) => {
        queryLog.push({ table: name, method: "list", opts });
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
        const projected = rows
          .slice(0, opts?.limit ?? rows.length)
          .map((r) => projectRow(r, opts?.columns));
        listCalls.push({ table: name, opts, returnedCount: projected.length });
        projQueryLog.push({
          table: name,
          op: "list",
          columns: opts?.columns,
          bytes: Buffer.byteLength(JSON.stringify(projected), "utf8"),
        });
        return projected;
      },
      count: async (opts?: { where?: Record<string, unknown> }) => {
        queryLog.push({ table: name, method: "count", opts });
        return (tables[name] ?? []).filter((r) => matchesWhere(r, opts?.where)).length;
      },
      get: async (id: number, opts?: { columns?: Record<string, boolean> }) => {
        const found = (tables[name] ?? []).find((r) => r.id === id) ?? null;
        const projected = found ? projectRow(found, opts?.columns) : null;
        projQueryLog.push({
          table: name,
          op: "get",
          columns: opts?.columns,
          bytes: Buffer.byteLength(JSON.stringify(projected), "utf8"),
        });
        return projected;
      },
      create: async (data: Record<string, unknown>) => {
        if (name === "public_witnessing_bookings") {
          const existing = tables[name] ?? [];
          const duplicateSlot = existing.some(
            (r) => r.shiftUid === data.shiftUid && r.slotIndex === data.slotIndex,
          );
          const duplicateParticipant = existing.some(
            (r) => r.shiftUid === data.shiftUid && r.participantUid === data.participantUid,
          );
          if (duplicateSlot || duplicateParticipant) {
            throw Object.assign(new Error("Unique constraint violation"), {
              status: 409,
              code: "unique_violation",
            });
          }
        }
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
    queryLog,
    listCalls,
    projQueryLog,
    system: new Proxy({} as Record<string, ReturnType<typeof makeTable>>, {
      get: (_t, prop: string) => makeTable(prop),
    }),
  };
}

function parseBody(res: unknown) {
  return JSON.parse((res as { body: string }).body);
}

function makeQuery(entries: [string, string][] = []) {
  const map = new Map(entries);
  return {
    get: (k: string) => map.get(k) ?? null,
    getAll: (k: string) => (map.has(k) ? [map.get(k)!] : []),
    has: (k: string) => map.has(k),
    entries: () => entries,
  };
}

function makeKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spkiB64 = (publicKey.export({ type: "spki", format: "der" }) as Buffer).toString("base64");
  return { privateKey, spkiB64 };
}

function signRequest(opts: {
  method: string;
  routePath: string;
  deviceId: string;
  token: string;
  privateKey: KeyObject;
  params?: Record<string, string>;
  query?: [string, string][];
  body?: string;
}) {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(12).toString("hex");
  const body = opts.body ?? "";
  const queryObj: Record<string, string> = {};
  for (const [k, v] of opts.query ?? []) queryObj[k] = v;
  const canonical = buildCanonicalRequest({
    method: opts.method,
    route: opts.routePath,
    query: queryObj,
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
    params: opts.params ?? {},
    query: makeQuery(opts.query ?? []),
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

function setupEnvAndDevices() {
  const dataKey = randomBytes(32).toString("hex");
  const tokenKeyHex = randomBytes(32).toString("hex");
  const tokenKeyBuf = Buffer.from(tokenKeyHex, "hex");
  process.env.CLM_DATA_KEY = dataKey;
  process.env.CLM_TOKEN_KEY = tokenKeyHex;

  const coordKeys = makeKeypair();
  const pubKeys = makeKeypair();
  const coordToken = randomBytes(24).toString("base64url");
  const pubToken = randomBytes(24).toString("base64url");
  const futureExp = "2099-01-01T00:00:00.000Z";

  const db = createMockDb({
    workspace_settings: [{ id: 1, singletonKey: "default", congregationName: "Riverside" }],
    participants: [
      { id: 1, participantUid: "part-coord", displayName: "Alex Coordinator", roleKind: "coordinator", active: true, privacyNoticeRevisionAck: 0 },
      { id: 2, participantUid: "part-pub", displayName: "Sam Publisher", roleKind: "publisher", active: true, privacyNoticeRevisionAck: 0 },
    ],
    mobile_devices: [
      {
        id: 10,
        deviceUid: "dev-coord",
        participantId: 1,
        mode: "admin",
        platform: "android",
        scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
        publicKeySpkiB64: coordKeys.spkiB64,
        accessTokenHash: hashMobileSecret("mobile.access", coordToken, tokenKeyBuf),
        accessExpiresAt: futureExp,
        refreshExpiresAt: futureExp,
        revokedAt: null,
      },
      {
        id: 11,
        deviceUid: "dev-pub",
        participantId: 2,
        mode: "participant",
        platform: "android",
        scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
        publicKeySpkiB64: pubKeys.spkiB64,
        accessTokenHash: hashMobileSecret("mobile.access", pubToken, tokenKeyBuf),
        accessExpiresAt: futureExp,
        refreshExpiresAt: futureExp,
        revokedAt: null,
      },
    ],
  });

  return {
    db,
    coord: { deviceId: "dev-coord", token: coordToken, privateKey: coordKeys.privateKey },
    pub: { deviceId: "dev-pub", token: pubToken, privateKey: pubKeys.privateKey },
  };
}

describe("Cluster 1 mobile parity modules", () => {
  const origData = process.env.CLM_DATA_KEY;
  const origToken = process.env.CLM_TOKEN_KEY;

  beforeEach(() => {
    delete process.env.CLM_DATA_KEY;
    delete process.env.CLM_TOKEN_KEY;
  });

  afterEach(() => {
    if (origData !== undefined) process.env.CLM_DATA_KEY = origData;
    else delete process.env.CLM_DATA_KEY;
    if (origToken !== undefined) process.env.CLM_TOKEN_KEY = origToken;
    else delete process.env.CLM_TOKEN_KEY;
  });

  it("supports overview, pioneer hours, carry-forward, and auxiliary pioneer S-205b rules", async () => {
    const { db, coord, pub } = setupEnvAndDevices();
    const ctx = { db } as never;

    // Overview forbidden for publisher, allowed for coordinator
    const pubOv = await getAdminOverview(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/overview/admin", ...pub }) as never,
      ctx,
    );
    expect(pubOv.status).toBe(403);
    const coordOv = await getAdminOverview(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/overview/admin", ...coord }) as never,
      ctx,
    );
    expect(coordOv.status).toBe(200);

    // Pioneer hours PUT -> GET -> goal -> carry-forward -> DELETE
    const putEntry = await putPioneerEntry(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/pioneer-hours/2026-12-10",
        params: { date: "2026-12-10" },
        body: JSON.stringify({ minutes: 150, creditMinutes: 30, creditKind: "ldc", note: "Maintenance" }),
        ...pub,
      }) as never,
      ctx,
    );
    expect(putEntry.status).toBe(200);

    const goalRes = await putPioneerGoal(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/pioneer-hours/goal/2026-12",
        params: { period: "2026-12" },
        body: JSON.stringify({ goalHours: 50 }),
        ...pub,
      }) as never,
      ctx,
    );
    expect(goalRes.status).toBe(200);

    const getHours = await getPioneerHours(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/pioneer-hours",
        query: [["serviceYear", "2027"]],
        ...pub,
      }) as never,
      ctx,
    );
    expect(getHours.status).toBe(200);
    expect(parseBody(getHours).totals.totalMinutes).toBe(150);

    const cfRes = await postCarryForward(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/pioneer-hours/carry-forward",
        body: JSON.stringify({ year: 2026, month: 12, separateCredit: true }),
        ...pub,
      }) as never,
      ctx,
    );
    expect(cfRes.status).toBe(200);
    expect(db.tables.service_reports.length).toBe(1);
    expect(db.tables.service_reports[0]?.sharedInMinistry).toBe(true);

    const delEntry = await deletePioneerEntry(
      signRequest({
        method: "DELETE",
        routePath: "/clm-mobile/v1/pioneer-hours/2026-12-10",
        params: { date: "2026-12-10" },
        ...pub,
      }) as never,
      ctx,
    );
    expect(delEntry.status).toBe(200);

    // Auxiliary pioneer: publisher applies for next open month, coordinator approves
    const formRes = await getAuxForm(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/auxiliary-pioneer", ...pub }) as never,
      ctx,
    );
    const formJson = parseBody(formRes);
    const nextMonth = formJson.openMonths[formJson.openMonths.length - 1];
    const applyRes = await postAuxApply(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/auxiliary-pioneer",
        body: JSON.stringify({ year: nextMonth.year, month: nextMonth.month, continuous: true, declared: true }),
        ...pub,
      }) as never,
      ctx,
    );
    expect(applyRes.status).toBe(201);
    const appId = parseBody(applyRes).id;
    const approveRes = await postAuxApprove(
      signRequest({
        method: "POST",
        routePath: `/clm-mobile/v1/auxiliary-pioneer/applications/${appId}/approve`,
        params: { id: appId },
        ...coord,
      }) as never,
      ctx,
    );
    expect(approveRes.status).toBe(200);
    expect(parseBody(approveRes).continuousPending).toBe(true);
  });

  it("supports notice proposals, assignment notices, away dates, ministry meetings, group visits, and public talks", async () => {
    const { db, coord, pub } = setupEnvAndDevices();
    const ctx = { db } as never;

    // Coordinator proposes a notice (admin mode can propose) and approves it into live notices table
    const propRes = await postProposal(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/messages/proposals",
        body: JSON.stringify({ title: "Cleaning Saturday", body: "Please bring gloves.", category: "schedules" }),
        ...coord,
      }) as never,
      ctx,
    );
    expect(propRes.status).toBe(201);
    const propId = parseBody(propRes).id;
    const listProp = await getProposals(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/messages/proposals", ...coord }) as never,
      ctx,
    );
    expect(parseBody(listProp).waiting.length).toBe(1);
    const approveProp = await postProposalApprove(
      signRequest({
        method: "POST",
        routePath: `/clm-mobile/v1/messages/proposals/${propId}/approve`,
        params: { id: propId },
        ...coord,
      }) as never,
      ctx,
    );
    expect(approveProp.status).toBe(200);
    expect(db.tables.notices.length).toBe(1);

    // Assignment notice & handling
    const anRes = await postAssignmentNotice(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/assignment-notices",
        body: JSON.stringify({ kind: "midweek", target: "meeting:part-1", reason: "Away" }),
        ...pub,
      }) as never,
      ctx,
    );
    expect(anRes.status).toBe(201);
    const anId = parseBody(anRes).id;
    const anList = await getAssignmentNotices(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/assignment-notices", ...coord }) as never,
      ctx,
    );
    expect(parseBody(anList).publisherNotices.length).toBe(1);
    const handled = await postAssignmentNoticeHandled(
      signRequest({
        method: "POST",
        routePath: `/clm-mobile/v1/assignment-notices/${anId}/handled`,
        params: { id: anId },
        ...coord,
      }) as never,
      ctx,
    );
    expect(handled.status).toBe(200);

    // Away dates
    const awayAdd = await postAwayDate(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/away-dates",
        body: JSON.stringify({ start: "2027-02-01", end: "2027-02-05", note: "Travel" }),
        ...pub,
      }) as never,
      ctx,
    );
    expect(awayAdd.status).toBe(201);
    const awayKey = parseBody(awayAdd).key;
    expect(parseBody(await getAwayDates(signRequest({ method: "GET", routePath: "/clm-mobile/v1/away-dates", ...pub }) as never, ctx)).awayDates.length).toBe(1);
    await postAwayDateRemove(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/away-dates/remove",
        body: JSON.stringify({ key: awayKey }),
        ...pub,
      }) as never,
      ctx,
    );
    expect(db.tables.away_dates.length).toBe(0);

    // Field service meeting arrangement & group visits generate
    const fsmPut = await putFsmArrangement(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/field-service-meetings/arrangements",
        body: JSON.stringify({ groupLabel: "Group 1", weekday: 6, startTime: "09:00", locationLabel: "Hall" }),
        ...coord,
      }) as never,
      ctx,
    );
    expect(fsmPut.status).toBe(200);
    expect(parseBody(await getFsm(signRequest({ method: "GET", routePath: "/clm-mobile/v1/field-service-meetings", ...pub }) as never, ctx)).arrangements.length).toBe(1);

    const gvGen = await postGroupVisitsGenerate(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/group-visits/generate",
        body: JSON.stringify({ startDate: "2027-01-05", groups: ["Group 1", "Group 2"] }),
        ...coord,
      }) as never,
      ctx,
    );
    expect(gvGen.status).toBe(201);
    expect(db.tables.group_visits.length).toBe(2);

    // Public talk draft hidden from publisher (including hospitality), published hospitality offer works
    const talkRes = await postPublicTalk(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/public-talks",
        body: JSON.stringify({ date: "2027-01-10", title: "Sample Talk", speakerName: "Guest", isDraft: true }),
        ...coord,
      }) as never,
      ctx,
    );
    expect(talkRes.status).toBe(201);
    const talkId = parseBody(talkRes).id;
    expect(parseBody(await getPublicTalks(signRequest({ method: "GET", routePath: "/clm-mobile/v1/public-talks", ...pub }) as never, ctx)).talks.length).toBe(0);
    expect(parseBody(await getPublicTalks(signRequest({ method: "GET", routePath: "/clm-mobile/v1/public-talks", ...coord }) as never, ctx)).talks.length).toBe(1);
    const draftHospRes = await postHospitality(
      signRequest({
        method: "POST",
        routePath: `/clm-mobile/v1/public-talks/${talkId}/hospitality`,
        params: { id: talkId },
        body: JSON.stringify({ action: "offer" }),
        ...pub,
      }) as never,
      ctx,
    );
    expect(draftHospRes.status).toBe(404);

    const publishedTalkRes = await postPublicTalk(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/public-talks",
        body: JSON.stringify({ date: "2027-01-17", title: "Published Talk", speakerName: "Guest 2", isDraft: false }),
        ...coord,
      }) as never,
      ctx,
    );
    expect(publishedTalkRes.status).toBe(201);
    const publishedTalkId = parseBody(publishedTalkRes).id;
    const hospRes = await postHospitality(
      signRequest({
        method: "POST",
        routePath: `/clm-mobile/v1/public-talks/${publishedTalkId}/hospitality`,
        params: { id: publishedTalkId },
        body: JSON.stringify({ action: "offer" }),
        ...pub,
      }) as never,
      ctx,
    );
    expect(hospRes.status).toBe(200);
    expect(parseBody(hospRes).hospitalityHostName).toBe("Sam Publisher");
  });

  it("enforces encryption and strict access control on shepherding, witnessing, territories, and emergency", async () => {
    const { db, coord, pub } = setupEnvAndDevices();
    db.tables.public_witnessing_shifts.push({
      id: 200,
      shiftUid: "shift-1",
      shiftDate: "2027-01-12",
      startTime: "09:00",
      endTime: "11:00",
      locationLabel: "Main Square",
      capacity: 1,
      bookedJson: "[]",
      active: true,
    });
    db.tables.territories.push({
      id: 300,
      territoryUid: "terr-1",
      code: "T-01",
      label: "Riverside East",
      category: "residential",
    });
    const ctx = { db } as never;

    // Shepherding: publisher blocked, coordinator writes envelope-encrypted note
    expect(
      (await getShepherding(signRequest({ method: "GET", routePath: "/clm-mobile/v1/shepherding-calls", ...pub }) as never, ctx)).status,
    ).toBe(403);
    const putShep = await putShepherding(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/shepherding-calls",
        body: JSON.stringify({ scheduledDate: "2027-01-15", groupLabel: "Group 1", notes: "Confidential encouragement" }),
        ...coord,
      }) as never,
      ctx,
    );
    expect(putShep.status).toBe(200);
    // Stored ciphertext must NOT contain plaintext
    expect(String(db.tables.shepherding_calls[0]?.notesEncrypted ?? "")).not.toContain("Confidential");
    const getShep = await getShepherding(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/shepherding-calls", ...coord }) as never,
      ctx,
    );
    expect(parseBody(getShep).calls[0].notes).toBe("Confidential encouragement");

    // Witnessing booking respects capacity
    expect(
      (await postBookShift(signRequest({ method: "POST", routePath: "/clm-mobile/v1/public-witnessing/shifts/shift-1/book", params: { id: "shift-1" }, ...pub }) as never, ctx)).status,
    ).toBe(200);
    expect(
      (await postBookShift(signRequest({ method: "POST", routePath: "/clm-mobile/v1/public-witnessing/shifts/shift-1/book", params: { id: "shift-1" }, ...coord }) as never, ctx)).status,
    ).toBe(409);
    expect(parseBody(await getWitnessing(signRequest({ method: "GET", routePath: "/clm-mobile/v1/public-witnessing", ...pub }) as never, ctx)).shifts[0].youBooked).toBe(true);
    await postCancelShift(signRequest({ method: "POST", routePath: "/clm-mobile/v1/public-witnessing/shifts/shift-1/cancel", params: { id: "shift-1" }, ...pub }) as never, ctx);

    // Territories issue & self-return
    expect(
      (await postIssueTerritory(
        signRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/territory-servant/cards/terr-1/issue",
          params: { id: "terr-1" },
          body: JSON.stringify({ participantId: "part-pub" }),
          ...coord,
        }) as never,
        ctx,
      )).status,
    ).toBe(200);
    expect(parseBody(await getMyTerritories(signRequest({ method: "GET", routePath: "/clm-mobile/v1/my-territories", ...pub }) as never, ctx)).territories.length).toBe(1);
    expect(
      (await postReturnTerritory(signRequest({ method: "POST", routePath: "/clm-mobile/v1/my-territories/terr-1/return", params: { id: "terr-1" }, ...pub }) as never, ctx)).status,
    ).toBe(200);

    // Emergency management: publisher blocked from family directory, self-info encrypted
    expect(
      (await getEmergencyFamilies(signRequest({ method: "GET", routePath: "/clm-mobile/v1/emergency-families", ...pub }) as never, ctx)).status,
    ).toBe(403);
    const famRes = await postEmergencyFamily(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/emergency-families",
        body: JSON.stringify({ name: "Example household", groupLabel: "Group 1", memberParticipantIds: ["part-pub"] }),
        ...coord,
      }) as never,
      ctx,
    );
    expect(famRes.status).toBe(201);
    const famId = parseBody(famRes).id;
    const putSelf = await putSelfEmergency(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/self-emergency-info",
        body: JSON.stringify({ payload: { contactName: "Kin Example", phone: "000-0100" } }),
        ...pub,
      }) as never,
      ctx,
    );
    expect(putSelf.status).toBe(200);
    expect(String(db.tables.emergency_families[0]?.recordEncrypted ?? "")).not.toContain("Kin Example");
    const getSelf = await getSelfEmergency(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/self-emergency-info", ...pub }) as never,
      ctx,
    );
    expect(parseBody(getSelf).record.contactName).toBe("Kin Example");
    const getFamDetail = await getEmergencyFamilyDetail(
      signRequest({ method: "GET", routePath: `/clm-mobile/v1/emergency-families/${famId}`, params: { id: famId }, ...coord }) as never,
      ctx,
    );
    expect(parseBody(getFamDetail).record.phone).toBe("000-0100");

    // Fails closed without CLM_DATA_KEY
    delete process.env.CLM_DATA_KEY;
    const failClosed = await getSelfEmergency(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/self-emergency-info", ...pub }) as never,
      ctx,
    );
    expect(failClosed.status).toBe(503);
  });

  it("uses count queries, column projections, and permission gating on admin overview", async () => {
    const { db, coord } = setupEnvAndDevices();
    const tokenKeyBuf = Buffer.from(process.env.CLM_TOKEN_KEY!, "hex");
    const elderKeys = makeKeypair();
    const elderToken = randomBytes(24).toString("base64url");
    db.tables.participants.push({
      id: 3,
      participantUid: "part-elder",
      displayName: "Jordan Elder",
      roleKind: "elder",
      active: true,
      privacyNoticeRevisionAck: 0,
    });
    db.tables.mobile_devices.push({
      id: 12,
      deviceUid: "dev-elder",
      participantId: 3,
      mode: "participant",
      platform: "android",
      scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
      publicKeySpkiB64: elderKeys.spkiB64,
      accessTokenHash: hashMobileSecret("mobile.access", elderToken, tokenKeyBuf),
      accessExpiresAt: "2099-01-01T00:00:00.000Z",
      refreshExpiresAt: "2099-01-01T00:00:00.000Z",
      revokedAt: null,
    });
    const elder = { deviceId: "dev-elder", token: elderToken, privateKey: elderKeys.privateKey };

    // Seed rows including >100 turned-off notices and large text blobs on special_events/notices
    db.tables.assignment_notices.push(
      { id: 101, status: "open", reason: "x".repeat(1000) },
      { id: 102, status: "open", reason: "y".repeat(1000) },
      { id: 103, status: "handled", reason: "done" },
    );
    db.tables.notice_proposals.push(
      { id: 201, status: "waiting", body: "b".repeat(4000) },
      { id: 202, status: "approved", body: "old" },
    );
    db.tables.auxiliary_pioneer_applications.push(
      { id: 301, status: "open" },
      { id: 302, status: "open" },
      { id: 303, status: "approved" },
    );
    db.tables.territory_requests.push(
      { id: 401, status: "open", note: "n".repeat(500) },
      { id: 402, status: "closed", note: "done" },
    );
    db.tables.emergency_deletion_requests.push(
      { id: 501, status: "open", reason: "r".repeat(500) },
      { id: 502, status: "open", reason: "r".repeat(500) },
      { id: 503, status: "resolved", reason: "done" },
    );
    for (let i = 0; i < 105; i += 1) {
      db.tables.notices.push({
        id: 600 + i,
        noticeUid: `notice-off-${i}`,
        body: "z".repeat(4000),
        turnedOffAt: "2026-01-01T00:00:00.000Z",
      });
    }
    db.tables.notices.push(
      { id: 801, noticeUid: "notice-active-1", body: "a".repeat(4000), turnedOffAt: null },
      { id: 802, noticeUid: "notice-active-2", body: "a".repeat(4000), turnedOffAt: undefined },
    );
    db.tables.special_events.push(
      {
        id: 901,
        eventUid: "ev-upcoming",
        eventType: "assembly",
        label: "Circuit Assembly",
        startDate: "2099-05-01",
        endDate: "2099-05-02",
        notes: "Large notes ".repeat(150),
        publicTalkTitle: "Long talk title ".repeat(20),
      },
      {
        id: 902,
        eventUid: "ev-past",
        eventType: "other",
        label: "Past Event",
        startDate: "2020-01-01",
        endDate: "2020-01-02",
        notes: "Past notes",
      },
    );

    const ctx = { db } as never;

    // 1. Coordinator gets all counts via count() and projected special_events.list()
    db.queryLog.length = 0;
    const coordRes = await getAdminOverview(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/overview/admin", ...coord }) as never,
      ctx,
    );
    expect(coordRes.status).toBe(200);
    const coordBody = parseBody(coordRes);
    expect(coordBody.counts).toEqual({
      publisherRequests: 2,
      noticeProposals: 1,
      auxiliaryPioneerApplications: 2,
      territoryRequests: 1,
      emergencyDeletionRequests: 2,
      activeNotices: 2,
      upcomingEvents: 1,
    });
    expect(coordBody.upcomingEvents).toEqual([
      {
        id: "ev-upcoming",
        type: "assembly",
        label: "Circuit Assembly",
        startDate: "2099-05-01",
        endDate: "2099-05-02",
      },
    ]);
    expect(coordBody.capabilities).toEqual({
      canDecideAuxiliaryPioneer: true,
      canDecideNoticeProposals: true,
      canManageEmergency: true,
    });

    const coordQueries = db.queryLog.filter(
      (q) => !["mobile_devices", "mobile_request_nonces", "participants"].includes(q.table),
    );
    expect(coordQueries.filter((q) => q.method === "count").map((q) => q.table).sort()).toEqual([
      "assignment_notices",
      "auxiliary_pioneer_applications",
      "emergency_deletion_requests",
      "notice_proposals",
      "notices",
      "territory_requests",
    ]);
    expect(coordQueries.find((q) => q.table === "notices")).toEqual({
      table: "notices",
      method: "count",
      opts: { where: { turnedOffAt: { isNull: true } } },
    });
    const eventsQuery = coordQueries.find((q) => q.table === "special_events");
    expect(eventsQuery?.method).toBe("list");
    expect((eventsQuery?.opts as { columns?: Record<string, boolean>; limit?: number })?.limit).toBe(20);
    expect((eventsQuery?.opts as { columns?: Record<string, boolean> })?.columns).toEqual({
      eventUid: true,
      eventType: true,
      label: true,
      startDate: true,
      endDate: true,
    });

    // 2. Elder in participant mode can access overview but skips unauthorized table queries
    db.queryLog.length = 0;
    const elderRes = await getAdminOverview(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/overview/admin", ...elder }) as never,
      ctx,
    );
    expect(elderRes.status).toBe(200);
    const elderBody = parseBody(elderRes);
    expect(elderBody.counts).toEqual({
      publisherRequests: 2,
      noticeProposals: 0,
      auxiliaryPioneerApplications: 0,
      territoryRequests: 1,
      emergencyDeletionRequests: 0,
      activeNotices: 2,
      upcomingEvents: 1,
    });
    expect(elderBody.capabilities).toEqual({
      canDecideAuxiliaryPioneer: false,
      canDecideNoticeProposals: false,
      canManageEmergency: false,
    });

    const elderQueriedTables = db.queryLog.map((q) => q.table);
    expect(elderQueriedTables).not.toContain("notice_proposals");
    expect(elderQueriedTables).not.toContain("auxiliary_pioneer_applications");
    expect(elderQueriedTables).not.toContain("emergency_deletion_requests");
  });

  it("runs all 7 admin overview queries in a single concurrent wave", async () => {
    const { db, coord } = setupEnvAndDevices();
    db.tables.assignment_notices.push({ id: 1, status: "open" });
    db.tables.notice_proposals.push({ id: 2, status: "waiting" });
    db.tables.auxiliary_pioneer_applications.push({ id: 3, status: "open" });
    db.tables.territory_requests.push({ id: 4, status: "open" });
    db.tables.emergency_deletion_requests.push({ id: 5, status: "open" });
    db.tables.notices.push({ id: 6, turnedOffAt: null });
    db.tables.special_events.push({
      id: 7,
      eventUid: "ev-wave",
      eventType: "assembly",
      label: "Wave Test",
      startDate: "2099-05-01",
      endDate: "2099-05-02",
    });

    const overviewTables = new Set([
      "assignment_notices",
      "notice_proposals",
      "auxiliary_pioneer_applications",
      "territory_requests",
      "emergency_deletion_requests",
      "special_events",
      "notices",
    ]);

    let releaseFirstWave!: () => void;
    const firstWaveGate = new Promise<void>((resolve) => {
      releaseFirstWave = resolve;
    });
    let markFirstWaveStarted!: () => void;
    const firstWaveStarted = new Promise<void>((resolve) => {
      markFirstWaveStarted = resolve;
    });

    const startedBeforeRelease: string[] = [];
    let released = false;
    let inFlight = 0;
    let waves = 0;

    const wrappedDb = {
      ...db,
      system: new Proxy(db.system, {
        get(target, prop: string) {
          const table = target[prop];
          if (!overviewTables.has(prop)) return table;
          return {
            ...table,
            count: async (opts?: { where?: Record<string, unknown> }) => {
              if (inFlight === 0) waves += 1;
              inFlight += 1;
              if (!released) startedBeforeRelease.push(prop);
              try {
                if (prop === "assignment_notices") {
                  markFirstWaveStarted();
                  await firstWaveGate;
                }
                return await table.count(opts);
              } finally {
                inFlight -= 1;
              }
            },
            list: async (opts?: {
              where?: Record<string, unknown>;
              orderBy?: Record<string, "asc" | "desc">;
              limit?: number;
              columns?: Record<string, boolean>;
            }) => {
              if (inFlight === 0) waves += 1;
              inFlight += 1;
              if (!released) startedBeforeRelease.push(prop);
              try {
                return await table.list(opts);
              } finally {
                inFlight -= 1;
              }
            },
          };
        },
      }),
    };

    const resPromise = getAdminOverview(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/overview/admin", ...coord }) as never,
      { db: wrappedDb } as never,
    );

    try {
      await firstWaveStarted;
      await Promise.resolve();
      expect(startedBeforeRelease).toContain("emergency_deletion_requests");
      expect(startedBeforeRelease).toContain("special_events");
      expect(startedBeforeRelease).toContain("notices");
      expect(startedBeforeRelease.length).toBe(7);
    } finally {
      released = true;
      releaseFirstWave();
    }

    const res = await resPromise;
    expect(res.status).toBe(200);
    expect(waves).toBe(1);
    expect(parseBody(res).counts).toEqual({
      publisherRequests: 1,
      noticeProposals: 1,
      auxiliaryPioneerApplications: 1,
      territoryRequests: 1,
      emergencyDeletionRequests: 1,
      activeNotices: 1,
      upcomingEvents: 1,
    });
  });

  it("projects only status on shepherding-calls overview and preserves tally fallback", async () => {
    const { db, coord, pub } = setupEnvAndDevices();
    db.tables.shepherding_calls.push(
      { id: 1, status: "planned", notesEncrypted: "c".repeat(4000) },
      { id: 2, status: "completed", notesEncrypted: "c".repeat(4000) },
      { id: 3, status: "completed", notesEncrypted: "c".repeat(4000) },
      { id: 4, status: "skipped", notesEncrypted: "c".repeat(4000) },
      { id: 5, status: "unexpected_value", notesEncrypted: "c".repeat(4000) },
      { id: 6, notesEncrypted: "c".repeat(4000) },
    );
    const ctx = { db } as never;

    const pubRes = await getShepherdingOverview(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/shepherding-calls/overview", ...pub }) as never,
      ctx,
    );
    expect(pubRes.status).toBe(403);

    db.queryLog.length = 0;
    const coordRes = await getShepherdingOverview(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/shepherding-calls/overview", ...coord }) as never,
      ctx,
    );
    expect(coordRes.status).toBe(200);
    expect(parseBody(coordRes)).toEqual({
      contractVersion: 1,
      totals: { total: 6, planned: 3, completed: 2, skipped: 1 },
    });

    const shepQuery = db.queryLog.find((q) => q.table === "shepherding_calls");
    expect(shepQuery).toEqual({
      table: "shepherding_calls",
      method: "list",
      opts: { limit: 500, columns: { status: true } },
    });
  });

  it("computes exact calendar month bounds including leap years", () => {
    expect(monthDateBounds(2026, 1)).toEqual({ from: "2026-01-01", to: "2026-01-31" });
    expect(monthDateBounds(2026, 4)).toEqual({ from: "2026-04-01", to: "2026-04-30" });
    expect(monthDateBounds(2026, 2)).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(monthDateBounds(2028, 2)).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(monthDateBounds(2100, 2)).toEqual({ from: "2100-02-01", to: "2100-02-28" });
  });

  it("pushes entryDate range filters to pioneer hours and carry-forward without truncating after 1,000 rows", async () => {
    const { db, pub } = setupEnvAndDevices();
    const ctx = { db } as never;

    // Seed 1,050 historical daily entries prior to service year 2028 (2027-09-01..2028-08-31)
    const startMs = Date.UTC(2024, 0, 1);
    for (let i = 0; i < 1050; i += 1) {
      const iso = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);
      db.tables.pioneer_hour_entries.push({
        id: 2000 + i,
        entryKey: `part-pub|${iso}`,
        participantId: 2,
        entryDate: iso,
        minutes: 60,
        creditMinutes: 0,
        creditKind: null,
        note: "",
      });
    }

    // Add boundary rows immediately before/after service year 2028 and inside service year 2028 (including leap day)
    const extraEntries: { date: string; minutes: number; creditMinutes: number }[] = [
      { date: "2027-08-31", minutes: 90, creditMinutes: 0 }, // day before SY2028
      { date: "2027-09-01", minutes: 120, creditMinutes: 30 }, // first day of SY2028
      { date: "2028-02-29", minutes: 180, creditMinutes: 60 }, // leap day in Feb 2028
      { date: "2028-02-01", minutes: 90, creditMinutes: 30 }, // first day of Feb 2028 (intentionally inserted after 02-29)
      { date: "2028-03-01", minutes: 75, creditMinutes: 0 }, // day after Feb 2028
      { date: "2028-08-31", minutes: 45, creditMinutes: 0 }, // last day of SY2028
      { date: "2028-09-01", minutes: 100, creditMinutes: 0 }, // day after SY2028
    ];
    for (let i = 0; i < extraEntries.length; i += 1) {
      const item = extraEntries[i]!;
      db.tables.pioneer_hour_entries.push({
        id: 5000 + i,
        entryKey: `part-pub|${item.date}`,
        participantId: 2,
        entryDate: item.date,
        minutes: item.minutes,
        creditMinutes: item.creditMinutes,
        creditKind: item.creditMinutes > 0 ? "ldc" : null,
        note: "",
      });
    }

    // Baseline comparison: an unfiltered limit: 1000 query would read 1,000 historical rows and drop all SY2028 rows
    const unfilteredBaseline = await db.system.pioneer_hour_entries.list({
      where: { participantId: 2 },
      limit: 1000,
    });
    expect(unfilteredBaseline.length).toBe(1000);
    expect(
      unfilteredBaseline.filter((r: Record<string, unknown>) => String(r.entryDate) >= "2027-09-01").length,
    ).toBe(0);

    db.listCalls.length = 0;

    // 1) GET /clm-mobile/v1/pioneer-hours?serviceYear=2028
    const getRes = await getPioneerHours(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/pioneer-hours",
        query: [["serviceYear", "2028"]],
        ...pub,
      }) as never,
      ctx,
    );
    expect(getRes.status).toBe(200);
    const getBody = parseBody(getRes);
    expect(getBody.entries.map((e: { date: string }) => e.date)).toEqual([
      "2027-09-01",
      "2028-02-01",
      "2028-02-29",
      "2028-03-01",
      "2028-08-31",
    ]);
    expect(getBody.totals.totalMinutes).toBe(120 + 90 + 180 + 75 + 45);
    expect(getBody.totals.totalCreditMinutes).toBe(30 + 30 + 60);

    const getEntryQuery = db.listCalls.find((c) => c.table === "pioneer_hour_entries");
    expect(getEntryQuery?.opts).toEqual({
      where: {
        participantId: 2,
        entryDate: { gte: "2027-09-01", lte: "2028-08-31" },
      },
      orderBy: { entryDate: "asc" },
      limit: 400,
    });
    expect(getEntryQuery?.returnedCount).toBe(5);
    expect(getEntryQuery!.returnedCount).toBeLessThan(unfilteredBaseline.length);

    db.listCalls.length = 0;

    // 2) POST /clm-mobile/v1/pioneer-hours/carry-forward for leap February 2028
    const cfRes = await postCarryForward(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/pioneer-hours/carry-forward",
        body: JSON.stringify({ year: 2028, month: 2, separateCredit: true }),
        ...pub,
      }) as never,
      ctx,
    );
    expect(cfRes.status).toBe(200);
    const cfBody = parseBody(cfRes);
    expect(cfBody).toEqual({
      year: 2028,
      month: 2,
      hours: 4.5,
      creditHours: 1.5,
      carriedForward: true,
    });

    const cfEntryQuery = db.listCalls.find((c) => c.table === "pioneer_hour_entries");
    expect(cfEntryQuery?.opts).toEqual({
      where: {
        participantId: 2,
        entryDate: { gte: "2028-02-01", lte: "2028-02-29" },
      },
      orderBy: { entryDate: "asc" },
      limit: 35,
    });
    expect(cfEntryQuery?.returnedCount).toBe(2);
    expect(cfEntryQuery!.returnedCount).toBeLessThan(unfilteredBaseline.length);
  });

  it("projects emergency_families list queries to omit recordEncrypted, cuts transfer >98% on 300 rows, and handles concurrent delete", async () => {
    const { db, coord, pub } = setupEnvAndDevices();
    const ctx = { db } as never;

    // Seed 300 households with ~15 KB ciphertext blobs; index 299 has no record yet
    const largeCiphertext = "e".repeat(15000);
    for (let i = 0; i < 300; i += 1) {
      const hasRec = i < 299;
      db.tables.emergency_families.push({
        id: 5000 + i,
        familyUid: `efam_${i}`,
        groupLabel: `Group ${(i % 5) + 1}`,
        householdName: `Household ${i}`,
        memberParticipantUidsJson: JSON.stringify(i === 150 ? ["part-pub"] : [`part_other_${i}`]),
        recordEncrypted: hasRec ? largeCiphertext : "",
        recordUpdatedAt: hasRec ? "2026-12-01T10:00:00.000Z" : null,
        updatedAt: "2026-12-01T10:00:00.000Z",
      });
    }
    const unprojectedBytes = Buffer.byteLength(
      JSON.stringify(db.tables.emergency_families),
      "utf8",
    );

    // 1) GET /clm-mobile/v1/emergency-families omits recordEncrypted and computes hasRecord from recordUpdatedAt
    db.projQueryLog.length = 0;
    const listRes = await getEmergencyFamilies(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/emergency-families", ...coord }) as never,
      ctx,
    );
    expect(listRes.status).toBe(200);
    const listBody = parseBody(listRes);
    expect(listBody.families).toHaveLength(300);
    expect(listBody.families[0].hasRecord).toBe(true);
    expect(listBody.families[299].hasRecord).toBe(false);

    const famListQueries = db.projQueryLog.filter(
      (q) => q.table === "emergency_families" && q.op === "list",
    );
    expect(famListQueries).toHaveLength(1);
    expect(famListQueries[0]!.columns).toBeDefined();
    expect(famListQueries[0]!.columns?.recordEncrypted).toBeUndefined();
    const listReduction = 1 - famListQueries[0]!.bytes / unprojectedBytes;
    expect(listReduction).toBeGreaterThan(0.98);

    // 2) PUT /clm-mobile/v1/self-emergency-info omits recordEncrypted on list and encrypts payload
    db.projQueryLog.length = 0;
    const putRes = await putSelfEmergency(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/self-emergency-info",
        body: JSON.stringify({ payload: { contactName: "Projected Contact", phone: "555-0199" } }),
        ...pub,
      }) as never,
      ctx,
    );
    expect(putRes.status).toBe(200);
    const putListQueries = db.projQueryLog.filter(
      (q) => q.table === "emergency_families" && q.op === "list",
    );
    expect(putListQueries).toHaveLength(1);
    expect(putListQueries[0]!.columns).toBeDefined();
    expect(putListQueries[0]!.columns?.recordEncrypted).toBeUndefined();
    const putReduction = 1 - putListQueries[0]!.bytes / unprojectedBytes;
    expect(putReduction).toBeGreaterThan(0.98);

    // 3) GET /clm-mobile/v1/self-emergency-info omits recordEncrypted on list, fetches single row via get
    db.projQueryLog.length = 0;
    const getRes = await getSelfEmergency(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/self-emergency-info", ...pub }) as never,
      ctx,
    );
    expect(getRes.status).toBe(200);
    const getBody = parseBody(getRes);
    expect(getBody.hasFamily).toBe(true);
    expect(getBody.familyId).toBe("efam_150");
    expect(getBody.record).toEqual({ contactName: "Projected Contact", phone: "555-0199" });

    const getListQueries = db.projQueryLog.filter(
      (q) => q.table === "emergency_families" && q.op === "list",
    );
    const getRowQueries = db.projQueryLog.filter(
      (q) => q.table === "emergency_families" && q.op === "get",
    );
    expect(getListQueries).toHaveLength(1);
    expect(getListQueries[0]!.columns).toBeDefined();
    expect(getListQueries[0]!.columns?.recordEncrypted).toBeUndefined();
    expect(getRowQueries).toHaveLength(1);
    expect(getRowQueries[0]!.columns).toEqual({ recordEncrypted: true });
    const getTotalBytes = getListQueries[0]!.bytes + getRowQueries[0]!.bytes;
    const getReduction = 1 - getTotalBytes / unprojectedBytes;
    expect(getReduction).toBeGreaterThan(0.98);

    // 4) Concurrent purge between list and get returns hasFamily: false cleanly
    const origSystem = db.system as Record<string, unknown>;
    const concurrentDb = {
      ...db,
      system: new Proxy(origSystem, {
        get(target, prop: string) {
          const table = (target as Record<string, Record<string, unknown>>)[prop];
          if (prop === "emergency_families") {
            return {
              ...table,
              get: async () => null,
            };
          }
          return table;
        },
      }),
    };
    const concurrentRes = await getSelfEmergency(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/self-emergency-info", ...pub }) as never,
      { db: concurrentDb } as never,
    );
    expect(concurrentRes.status).toBe(200);
    expect(parseBody(concurrentRes)).toEqual({
      contractVersion: 1,
      hasFamily: false,
      familyId: null,
      record: null,
    });
  });

  it("enforces atomic capacity and per-participant uniqueness under concurrent shift bookings", async () => {
    const { db, coord, pub } = setupEnvAndDevices();
    db.tables.public_witnessing_shifts.push(
      {
        id: 201,
        shiftUid: "shift-race-1",
        shiftDate: "2027-01-20",
        startTime: "09:00",
        endTime: "11:00",
        locationLabel: "North Plaza",
        capacity: 1,
        bookedJson: "[]",
        active: true,
      },
      {
        id: 202,
        shiftUid: "shift-race-2",
        shiftDate: "2027-01-21",
        startTime: "09:00",
        endTime: "11:00",
        locationLabel: "South Plaza",
        capacity: 2,
        bookedJson: "[]",
        active: true,
      },
      {
        id: 203,
        shiftUid: "shift-zero",
        shiftDate: "2027-01-22",
        startTime: "09:00",
        endTime: "11:00",
        locationLabel: "Closed Cart",
        capacity: 0,
        bookedJson: "[]",
        active: true,
      },
      {
        id: 204,
        shiftUid: "shift-legacy",
        shiftDate: "2027-01-23",
        startTime: "09:00",
        endTime: "11:00",
        locationLabel: "Legacy Square",
        capacity: 1,
        bookedJson: JSON.stringify(["part-pub"]),
        active: true,
      },
    );

    // Wrap db.system with simulated async latency on list/create to expose read-modify-write races.
    const delayedSystem = new Proxy(db.system as Record<string, unknown>, {
      get(target, prop: string) {
        const tbl = target[prop] as Record<string, (...args: unknown[]) => Promise<unknown>>;
        if (prop !== "public_witnessing_bookings" && prop !== "public_witnessing_shifts") {
          return tbl;
        }
        return {
          ...tbl,
          list: async (...args: unknown[]) => {
            await new Promise((resolve) => setTimeout(resolve, 15));
            return tbl.list!(...args);
          },
          create: async (...args: unknown[]) => {
            await new Promise((resolve) => setTimeout(resolve, 10));
            return tbl.create!(...args);
          },
        };
      },
    });
    const ctx = { db: { ...db, system: delayedSystem } } as never;

    // 1. Two distinct devices concurrently book a capacity: 1 shift -> one 200, one 409 shift_full
    const reqAlpha = signRequest({
      method: "POST",
      routePath: "/clm-mobile/v1/public-witnessing/shifts/shift-race-1/book",
      params: { id: "shift-race-1" },
      ...pub,
    }) as never;
    const reqBeta = signRequest({
      method: "POST",
      routePath: "/clm-mobile/v1/public-witnessing/shifts/shift-race-1/book",
      params: { id: "shift-race-1" },
      ...coord,
    }) as never;

    const [resAlpha, resBeta] = await Promise.all([
      postBookShift(reqAlpha, ctx),
      postBookShift(reqBeta, ctx),
    ]);

    const statuses = [resAlpha.status ?? 0, resBeta.status ?? 0].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const winnerParticipantUid = resAlpha.status === 200 ? "part-pub" : "part-coord";
    const loserRes = resAlpha.status === 409 ? resAlpha : resBeta;
    expect(parseBody(loserRes).code).toBe("clm_shift_full");

    const persistedRace1 = db.tables.public_witnessing_bookings.filter(
      (b) => b.shiftUid === "shift-race-1",
    );
    expect(persistedRace1).toHaveLength(1);
    expect(persistedRace1[0]?.participantUid).toBe(winnerParticipantUid);

    // 2. Same participant sends two concurrent book requests on capacity: 2 shift -> both return 200 idempotently
    const [sameRes1, sameRes2] = await Promise.all([
      postBookShift(
        signRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/public-witnessing/shifts/shift-race-2/book",
          params: { id: "shift-race-2" },
          ...pub,
        }) as never,
        ctx,
      ),
      postBookShift(
        signRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/public-witnessing/shifts/shift-race-2/book",
          params: { id: "shift-race-2" },
          ...pub,
        }) as never,
        ctx,
      ),
    ]);
    expect(sameRes1.status).toBe(200);
    expect(sameRes2.status).toBe(200);
    expect(
      db.tables.public_witnessing_bookings.filter((b) => b.shiftUid === "shift-race-2"),
    ).toHaveLength(1);

    // 3. Second distinct participant books the remaining slot while first cancels -> neither drops the other
    const [bookCoordRes, cancelPubRes] = await Promise.all([
      postBookShift(
        signRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/public-witnessing/shifts/shift-race-2/book",
          params: { id: "shift-race-2" },
          ...coord,
        }) as never,
        ctx,
      ),
      postCancelShift(
        signRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/public-witnessing/shifts/shift-race-2/cancel",
          params: { id: "shift-race-2" },
          ...pub,
        }) as never,
        ctx,
      ),
    ]);
    expect(bookCoordRes.status).toBe(200);
    expect(cancelPubRes.status).toBe(200);
    const persistedRace2 = db.tables.public_witnessing_bookings.filter(
      (b) => b.shiftUid === "shift-race-2",
    );
    expect(persistedRace2).toHaveLength(1);
    expect(persistedRace2[0]?.participantUid).toBe("part-coord");

    // 4. capacity <= 0 returns 409 shift_full
    const zeroRes = await postBookShift(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/public-witnessing/shifts/shift-zero/book",
        params: { id: "shift-zero" },
        ...pub,
      }) as never,
      ctx,
    );
    expect(zeroRes.status).toBe(409);

    // 5. Legacy bookedJson shift is read cleanly, blocks over-capacity booking, and migrates on write
    const listBefore = parseBody(
      await getWitnessing(
        signRequest({ method: "GET", routePath: "/clm-mobile/v1/public-witnessing", ...pub }) as never,
        ctx,
      ),
    );
    const legacyBefore = listBefore.shifts.find((s: { id: string }) => s.id === "shift-legacy");
    expect(legacyBefore.bookedCount).toBe(1);
    expect(legacyBefore.youBooked).toBe(true);
    expect(legacyBefore.full).toBe(true);

    const legacyOverbook = await postBookShift(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/public-witnessing/shifts/shift-legacy/book",
        params: { id: "shift-legacy" },
        ...coord,
      }) as never,
      ctx,
    );
    expect(legacyOverbook.status).toBe(409);

    const legacyCancel = await postCancelShift(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/public-witnessing/shifts/shift-legacy/cancel",
        params: { id: "shift-legacy" },
        ...pub,
      }) as never,
      ctx,
    );
    expect(legacyCancel.status).toBe(200);
    expect(parseBody(legacyCancel).bookedCount).toBe(0);
    expect(
      db.tables.public_witnessing_bookings.filter((b) => b.shiftUid === "shift-legacy"),
    ).toHaveLength(0);
  });

  it("orders, filters, and projects public-talks and public-talk-programme beyond 300 historical talks", async () => {
    const { db, coord, pub } = setupEnvAndDevices();
    const ctx = { db } as never;

    // Seed 310 historical published talks + 5 recent published talks + 3 recent drafts
    const startMs = Date.UTC(2020, 0, 5);
    for (let i = 0; i < 310; i += 1) {
      const dateStr = new Date(startMs + i * 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      db.tables.public_talks.push({
        id: i + 1,
        talkUid: `talk-old-${i + 1}`,
        talkDate: dateStr,
        outlineNumber: (i % 190) + 1,
        title: `Old Talk ${i + 1}`,
        songNumber: 42,
        speakerName: `Speaker ${i + 1}`,
        speakerCongregation: "Central",
        notes: "Unused historical notes",
        isDraft: false,
      });
    }
    for (let i = 1; i <= 5; i += 1) {
      db.tables.public_talks.push({
        id: 1000 + i,
        talkUid: `talk-recent-pub-${i}`,
        talkDate: `2027-05-${String(i * 2).padStart(2, "0")}`,
        outlineNumber: 100 + i,
        title: `Recent Published ${i}`,
        songNumber: 10 + i,
        speakerName: `Recent Speaker ${i}`,
        speakerCongregation: "Westside",
        notes: `Note ${i}`,
        isDraft: false,
      });
    }
    for (let i = 1; i <= 3; i += 1) {
      db.tables.public_talks.push({
        id: 2000 + i,
        talkUid: `talk-recent-draft-${i}`,
        talkDate: `2027-06-${String(i * 7).padStart(2, "0")}`,
        outlineNumber: 150 + i,
        title: `Recent Draft ${i}`,
        songNumber: 20 + i,
        speakerName: `Draft Speaker ${i}`,
        speakerCongregation: "Eastside",
        notes: `Draft Note ${i}`,
        isDraft: true,
      });
    }

    // Seed 120 historical away talks + 3 recent away talks
    for (let i = 0; i < 120; i += 1) {
      const dateStr = new Date(startMs + i * 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      db.tables.away_talks.push({
        id: i + 1,
        awayTalkUid: `away-old-${i + 1}`,
        talkDate: dateStr,
        speakerName: `Away Speaker ${i + 1}`,
        hostCongregation: "Southside",
        outlineNumber: 50,
        title: `Old Away ${i + 1}`,
        notes: "Old away note",
      });
    }
    for (let i = 1; i <= 3; i += 1) {
      db.tables.away_talks.push({
        id: 500 + i,
        awayTalkUid: `away-recent-${i}`,
        talkDate: `2027-06-${String(i * 5).padStart(2, "0")}`,
        speakerName: `Recent Away Speaker ${i}`,
        hostCongregation: "Northside",
        outlineNumber: 88,
        title: `Recent Away ${i}`,
        notes: `Away Note ${i}`,
      });
    }

    // 1. Non-manager GET /public-talks: filtered at DB layer, chronological ascending, includes newest published, zero drafts
    db.listCalls.length = 0;
    const pubTalksRes = parseBody(
      await getPublicTalks(
        signRequest({ method: "GET", routePath: "/clm-mobile/v1/public-talks", ...pub }) as never,
        ctx,
      ),
    );
    expect(pubTalksRes.canManage).toBe(false);
    expect(pubTalksRes.talks).toHaveLength(200);
    expect(pubTalksRes.talks.every((t: { isDraft: boolean }) => t.isDraft === false)).toBe(true);
    expect(pubTalksRes.talks[pubTalksRes.talks.length - 1]?.id).toBe("talk-recent-pub-5");
    expect(pubTalksRes.talks[0]?.date < pubTalksRes.talks[pubTalksRes.talks.length - 1]?.date).toBe(true);
    expect(pubTalksRes.awayTalks).toHaveLength(100);
    expect(pubTalksRes.awayTalks[pubTalksRes.awayTalks.length - 1]?.id).toBe("away-recent-3");
    expect(pubTalksRes.awayTalks[0]?.date < pubTalksRes.awayTalks[pubTalksRes.awayTalks.length - 1]?.date).toBe(true);

    const pubTalksQuery = db.listCalls.find((c) => c.table === "public_talks");
    expect(pubTalksQuery?.opts?.where).toEqual({ isDraft: false });
    expect(pubTalksQuery?.opts?.orderBy).toEqual({ talkDate: "desc" });
    expect(pubTalksQuery?.opts?.columns).toBeDefined();

    // 2. Manager GET /public-talks: no isDraft filter, includes recent drafts in ascending order
    db.listCalls.length = 0;
    const mgrTalksRes = parseBody(
      await getPublicTalks(
        signRequest({ method: "GET", routePath: "/clm-mobile/v1/public-talks", ...coord }) as never,
        ctx,
      ),
    );
    expect(mgrTalksRes.canManage).toBe(true);
    expect(mgrTalksRes.talks).toHaveLength(200);
    expect(mgrTalksRes.talks[mgrTalksRes.talks.length - 1]?.id).toBe("talk-recent-draft-3");
    expect(mgrTalksRes.talks.filter((t: { isDraft: boolean }) => t.isDraft).length).toBe(3);

    const mgrTalksQuery = db.listCalls.find((c) => c.table === "public_talks");
    expect(mgrTalksQuery?.opts?.where).toBeUndefined();
    expect(mgrTalksQuery?.opts?.orderBy).toEqual({ talkDate: "desc" });

    // 3. Non-manager GET /public-talk-programme: filtered at DB layer, chronological ascending, projects only programme columns
    db.listCalls.length = 0;
    const pubProgRes = parseBody(
      await getPublicTalkProgramme(
        signRequest({ method: "GET", routePath: "/clm-mobile/v1/public-talk-programme", ...pub }) as never,
        ctx,
      ),
    );
    expect(pubProgRes.talks).toHaveLength(200);
    expect(pubProgRes.talks.every((t: { isDraft: boolean }) => t.isDraft === false)).toBe(true);
    expect(pubProgRes.talks[pubProgRes.talks.length - 1]?.id).toBe("talk-recent-pub-5");
    expect(pubProgRes.awayTalks).toHaveLength(100);
    expect(pubProgRes.awayTalks[pubProgRes.awayTalks.length - 1]?.id).toBe("away-recent-3");

    const pubProgTalkQuery = db.listCalls.find((c) => c.table === "public_talks");
    expect(pubProgTalkQuery?.opts?.where).toEqual({ isDraft: false });
    expect(pubProgTalkQuery?.opts?.orderBy).toEqual({ talkDate: "desc" });
    expect(pubProgTalkQuery?.opts?.columns).toBeDefined();
    expect(pubProgTalkQuery?.opts?.columns?.notes).toBeUndefined();
    expect(pubProgTalkQuery?.opts?.columns?.songNumber).toBeUndefined();

    const pubProgAwayQuery = db.listCalls.find((c) => c.table === "away_talks");
    expect(pubProgAwayQuery?.opts?.orderBy).toEqual({ talkDate: "desc" });
    expect(pubProgAwayQuery?.opts?.columns?.notes).toBeUndefined();

    // 4. Manager GET /public-talk-programme: includes recent drafts in ascending order
    const mgrProgRes = parseBody(
      await getPublicTalkProgramme(
        signRequest({ method: "GET", routePath: "/clm-mobile/v1/public-talk-programme", ...coord }) as never,
        ctx,
      ),
    );
    expect(mgrProgRes.talks).toHaveLength(200);
    expect(mgrProgRes.talks[mgrProgRes.talks.length - 1]?.id).toBe("talk-recent-draft-3");
  });

  it("scopes GET /clm-mobile/v1/public-witnessing bookings to active shifts past 2,000 historical rows and skips booking query when empty", async () => {
    const { db, pub } = setupEnvAndDevices();
    const ctx = { db } as never;

    // 1. No active shifts -> skips public_witnessing_bookings.list completely
    db.tables.public_witnessing_shifts.push({
      id: 1,
      shiftUid: "shift-inactive-only",
      shiftDate: "2026-01-10",
      startTime: "09:00",
      endTime: "11:00",
      locationLabel: "Old Spot",
      capacity: 2,
      bookedJson: "[]",
      active: false,
    });
    const emptyRes = await getWitnessing(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/public-witnessing", ...pub }) as never,
      ctx,
    );
    expect(emptyRes.status).toBe(200);
    expect(parseBody(emptyRes)).toEqual({ contractVersion: 1, shifts: [] });
    expect(
      db.listCalls.filter((c) => c.table === "public_witnessing_bookings"),
    ).toHaveLength(0);

    // 2. Seed >2,000 historical bookings on inactive shifts before active shift bookings
    let bookingId = 10000;
    for (let s = 0; s < 210; s += 1) {
      const oldUid = `shift-hist-${s}`;
      db.tables.public_witnessing_shifts.push({
        id: 2000 + s,
        shiftUid: oldUid,
        shiftDate: "2026-02-01",
        startTime: "09:00",
        endTime: "11:00",
        locationLabel: `Historical ${s}`,
        capacity: 10,
        bookedJson: "[]",
        active: false,
      });
      for (let slot = 0; slot < 10; slot += 1) {
        db.tables.public_witnessing_bookings.push({
          id: bookingId++,
          shiftUid: oldUid,
          slotIndex: slot,
          participantUid: `part-hist-${slot}`,
          bookedAt: "2026-02-01T08:00:00.000Z",
        });
      }
    }

    db.tables.public_witnessing_shifts.push({
      id: 9001,
      shiftUid: "shift-active-after-2000",
      shiftDate: "2027-03-01",
      startTime: "10:00",
      endTime: "12:00",
      locationLabel: "Harbour Gate",
      capacity: 2,
      bookedJson: "[]",
      active: true,
    });
    db.tables.public_witnessing_bookings.push(
      {
        id: bookingId++,
        shiftUid: "shift-active-after-2000",
        slotIndex: 0,
        participantUid: "part-pub",
        bookedAt: "2027-02-20T10:00:00.000Z",
      },
      {
        id: bookingId++,
        shiftUid: "shift-active-after-2000",
        slotIndex: 1,
        participantUid: "part-coord",
        bookedAt: "2027-02-20T10:05:00.000Z",
      },
    );

    const activeRes = await getWitnessing(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/public-witnessing", ...pub }) as never,
      ctx,
    );
    expect(activeRes.status).toBe(200);
    expect(parseBody(activeRes)).toEqual({
      contractVersion: 1,
      shifts: [
        {
          id: "shift-active-after-2000",
          date: "2027-03-01",
          startTime: "10:00",
          endTime: "12:00",
          locationLabel: "Harbour Gate",
          capacity: 2,
          bookedCount: 2,
          youBooked: true,
          full: true,
        },
      ],
    });

    const bookingCalls = db.listCalls.filter((c) => c.table === "public_witnessing_bookings");
    expect(bookingCalls).toHaveLength(1);
    expect(bookingCalls[0]!.opts?.where).toEqual({
      shiftUid: { in: ["shift-active-after-2000"] },
    });
    expect(bookingCalls[0]!.opts?.columns).toEqual({
      shiftUid: true,
      participantUid: true,
    });
    expect(bookingCalls[0]!.returnedCount).toBe(2);
  });

  it("queries notice_proposals with indexed status and author filters and excludes withdrawn rows", async () => {
    const { db, coord } = setupEnvAndDevices();
    const tokenKeyBuf = Buffer.from(process.env.CLM_TOKEN_KEY!, "hex");
    const elderKeys = makeKeypair();
    const elderToken = randomBytes(24).toString("base64url");
    db.tables.participants.push({
      id: 3,
      participantUid: "part-elder",
      displayName: "Jordan Elder",
      roleKind: "elder",
      active: true,
      privacyNoticeRevisionAck: 0,
    });
    db.tables.mobile_devices.push({
      id: 12,
      deviceUid: "dev-elder",
      participantId: 3,
      mode: "participant",
      platform: "android",
      scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
      publicKeySpkiB64: elderKeys.spkiB64,
      accessTokenHash: hashMobileSecret("mobile.access", elderToken, tokenKeyBuf),
      accessExpiresAt: "2099-01-01T00:00:00.000Z",
      refreshExpiresAt: "2099-01-01T00:00:00.000Z",
      revokedAt: null,
    });
    const elder = { deviceId: "dev-elder", token: elderToken, privateKey: elderKeys.privateKey };

    // Seed 205 withdrawn proposals to ensure they never hide waiting or answered rows
    for (let i = 0; i < 205; i += 1) {
      db.tables.notice_proposals.push({
        id: 2000 + i,
        proposalUid: `prop-withdrawn-${i}`,
        authorParticipantId: i % 2 === 0 ? 3 : 1,
        authorName: i % 2 === 0 ? "Jordan Elder" : "Alex Coordinator",
        title: `Withdrawn ${i}`,
        body: "Old withdrawn body",
        category: "general",
        audienceType: "all",
        isStanding: false,
        status: "withdrawn",
        createdAt: `2026-06-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`,
        updatedAt: `2026-06-02T00:00:${String(i % 60).padStart(2, "0")}.000Z`,
      });
    }
    db.tables.notice_proposals.push(
      {
        id: 1901,
        proposalUid: "prop-waiting-elder",
        authorParticipantId: 3,
        authorName: "Jordan Elder",
        title: "Elder Waiting",
        body: "Waiting body 1",
        category: "general",
        audienceType: "all",
        isStanding: false,
        status: "waiting",
        createdAt: "2026-01-02T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
      {
        id: 1902,
        proposalUid: "prop-waiting-coord",
        authorParticipantId: 1,
        authorName: "Alex Coordinator",
        title: "Coord Waiting",
        body: "Waiting body 2",
        category: "schedules",
        audienceType: "all",
        isStanding: false,
        status: "waiting",
        createdAt: "2026-01-03T00:00:00.000Z",
        updatedAt: "2026-01-03T00:00:00.000Z",
      },
      {
        id: 1903,
        proposalUid: "prop-approved-elder",
        authorParticipantId: 3,
        authorName: "Jordan Elder",
        title: "Elder Approved",
        body: "Approved body",
        category: "general",
        audienceType: "all",
        isStanding: false,
        status: "approved",
        decidedByName: "Alex Coordinator",
        decidedAt: "2026-01-04T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-04T00:00:00.000Z",
      },
      {
        id: 1904,
        proposalUid: "prop-declined-coord",
        authorParticipantId: 1,
        authorName: "Alex Coordinator",
        title: "Coord Declined",
        body: "Declined body",
        decisionNote: "Already announced",
        category: "general",
        audienceType: "all",
        isStanding: false,
        status: "declined",
        decidedByName: "Alex Coordinator",
        decidedAt: "2026-01-05T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-05T00:00:00.000Z",
      },
    );

    const ctx = { db } as never;

    // 1. Coordinator (canApprove) runs two indexed queries without author filter
    db.listCalls.length = 0;
    const coordRes = await getProposals(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/messages/proposals", ...coord }) as never,
      ctx,
    );
    expect(coordRes.status).toBe(200);
    const coordBody = parseBody(coordRes);
    expect(coordBody.waiting.map((w: { id: string }) => w.id)).toEqual([
      "prop-waiting-elder",
      "prop-waiting-coord",
    ]);
    expect(coordBody.answered.map((a: { id: string }) => a.id)).toEqual([
      "prop-declined-coord",
      "prop-approved-elder",
    ]);
    expect(coordBody.answered[0].decisionNote).toBe("Already announced");
    expect(coordBody.answered[0].body).toBe("Declined body");
    expect("body" in coordBody.answered[1]).toBe(false);

    const coordQueries = db.listCalls.filter((c) => c.table === "notice_proposals");
    expect(coordQueries).toHaveLength(2);
    expect(coordQueries[0]?.opts).toEqual({
      where: { status: "waiting" },
      orderBy: { createdAt: "asc" },
      limit: 200,
    });
    expect(coordQueries[1]?.opts).toEqual({
      where: { status: { in: ["approved", "declined"] } },
      orderBy: { decidedAt: "desc" },
      limit: 20,
    });

    // 2. Non-approver elder scopes both indexed queries to authorParticipantId
    db.listCalls.length = 0;
    const elderRes = await getProposals(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/messages/proposals", ...elder }) as never,
      ctx,
    );
    expect(elderRes.status).toBe(200);
    const elderBody = parseBody(elderRes);
    expect(elderBody.waiting.map((w: { id: string }) => w.id)).toEqual(["prop-waiting-elder"]);
    expect(elderBody.answered.map((a: { id: string }) => a.id)).toEqual(["prop-approved-elder"]);

    const elderQueries = db.listCalls.filter((c) => c.table === "notice_proposals");
    expect(elderQueries).toHaveLength(2);
    expect(elderQueries[0]?.opts).toEqual({
      where: { status: "waiting", authorParticipantId: 3 },
      orderBy: { createdAt: "asc" },
      limit: 50,
    });
    expect(elderQueries[1]?.opts).toEqual({
      where: { status: { in: ["approved", "declined"] }, authorParticipantId: 3 },
      orderBy: { decidedAt: "desc" },
      limit: 20,
    });
  });

  it("keeps the longest-waiting and the most recently decided proposals in the list", async () => {
    const { db, coord } = setupEnvAndDevices();
    const base = {
      authorParticipantId: 1,
      authorName: "Alex Coordinator",
      body: "Body",
      category: "general",
      audienceType: "all",
      isStanding: false,
    };
    for (let i = 0; i < 55; i += 1) {
      const stamp = `2026-02-01T00:00:${String(i).padStart(2, "0")}.000Z`;
      db.tables.notice_proposals.push({
        ...base, id: 3000 + i, proposalUid: `prop-wait-${i}`, title: `Waiting ${i}`,
        status: "waiting", createdAt: stamp, updatedAt: stamp,
      });
    }
    // Updates never write updatedAt, so it stays at the creation time.
    for (let i = 0; i < 21; i += 1) {
      const old = i === 0;
      db.tables.notice_proposals.push({
        ...base, id: 4000 + i, proposalUid: `prop-done-${i}`, title: `Answered ${i}`,
        status: "declined",
        createdAt: old ? "2026-01-01T00:00:00.000Z" : "2026-03-01T00:00:00.000Z",
        updatedAt: old ? "2026-01-01T00:00:00.000Z" : "2026-03-01T00:00:00.000Z",
        decidedAt: old ? "2026-04-01T00:00:00.000Z" : "2026-03-02T00:00:00.000Z",
      });
    }
    const res = await getProposals(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/messages/proposals", ...coord }) as never,
      { db } as never,
    );
    const body = parseBody(res);
    expect(body.waiting).toHaveLength(55);
    expect(body.waiting[0].id).toBe("prop-wait-0");
    expect(body.answered).toHaveLength(20);
    expect(body.answered[0].id).toBe("prop-done-0");
  });

  it("handles mobile notice proposal updates and 409 conflict responses without audit_events or decisionNote", async () => {
    const { db, coord } = setupEnvAndDevices();
    const ctx = { db } as never;

    db.tables.notices.push(
      {
        id: 201,
        noticeUid: "notice_mob_live",
        title: "Before",
        body: "Before body",
        category: "general",
        audienceType: "all",
        isPinned: false,
        isStanding: false,
        revision: "rev_mob_11111111",
      },
      {
        id: 202,
        noticeUid: "notice_mob_off",
        title: "Off",
        body: "Off body",
        category: "general",
        audienceType: "all",
        isPinned: false,
        isStanding: false,
        revision: "rev_mob_off_1111",
        turnedOffAt: "2027-01-02T00:00:00.000Z",
      },
    );
    db.tables.notice_proposals.push(
      {
        id: 301,
        proposalUid: "prop_mob_edit_ok",
        authorParticipantId: 1,
        authorName: "Coord",
        noticeUid: "notice_mob_live",
        baseRevision: "rev_mob_11111111",
        title: "After mobile edit",
        body: "After body",
        category: "schedules",
        audienceType: "all",
        isStanding: false,
        expiryDays: 14,
        status: "waiting",
      },
      {
        id: 302,
        proposalUid: "prop_mob_edit_stale",
        authorParticipantId: 1,
        authorName: "Coord",
        noticeUid: "notice_mob_live",
        baseRevision: "rev_mob_stale_00",
        title: "Stale",
        body: "Stale",
        category: "general",
        audienceType: "all",
        isStanding: false,
        expiryDays: 14,
        status: "waiting",
      },
      {
        id: 303,
        proposalUid: "prop_mob_edit_off",
        authorParticipantId: 1,
        authorName: "Coord",
        noticeUid: "notice_mob_off",
        baseRevision: "rev_mob_off_1111",
        title: "Inactive",
        body: "Inactive",
        category: "general",
        audienceType: "all",
        isStanding: false,
        expiryDays: 14,
        status: "waiting",
      },
    );

    const okRes = await postProposalApprove(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/messages/proposals/prop_mob_edit_ok/approve",
        params: { id: "prop_mob_edit_ok" },
        ...coord,
      }) as never,
      ctx,
    );
    expect(okRes.status).toBe(200);
    expect(parseBody(okRes)).toEqual({ id: "prop_mob_edit_ok", status: "approved" });
    expect(db.tables.notices.find((n) => n.id === 201)?.title).toBe("After mobile edit");
    expect(db.tables.notice_proposals.find((p) => p.id === 301)?.decisionNote).toBeUndefined();
    expect(db.tables.audit_events ?? []).toHaveLength(0);

    const inactiveRes = await postProposalApprove(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/messages/proposals/prop_mob_edit_off/approve",
        params: { id: "prop_mob_edit_off" },
        ...coord,
      }) as never,
      ctx,
    );
    expect(inactiveRes.status).toBe(409);
    expect(parseBody(inactiveRes)).toEqual({
      code: "clm_proposal_outdated",
      message: "Target notice is no longer active.",
      data: { status: 409 },
    });

    const staleRes = await postProposalApprove(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/messages/proposals/prop_mob_edit_stale/approve",
        params: { id: "prop_mob_edit_stale" },
        ...coord,
      }) as never,
      ctx,
    );
    expect(staleRes.status).toBe(409);
    expect(parseBody(staleRes)).toEqual({
      code: "clm_proposal_outdated",
      message: "Target notice was modified after proposal was submitted.",
      data: { status: 409 },
    });
  });

  it("enforces hospitality ownership, draft visibility, action validation, and manager-only group updates", async () => {
    const { db, coord, pub } = setupEnvAndDevices();
    const ctx = { db } as never;

    // Seed an additional participant (Alice Host, id=10) and talks covering each state
    db.tables.participants.push({
      id: 10,
      participantUid: "part-alice",
      displayName: "Alice Host",
      roleKind: "publisher",
      active: true,
      privacyNoticeRevisionAck: 0,
    });
    db.tables.public_talks.push(
      {
        id: 501,
        talkUid: "talk_unclaimed",
        talkDate: "2027-02-07",
        title: "Unclaimed Talk",
        speakerName: "Speaker A",
        speakerCongregation: "North",
        hospitalityGroup: "Group 1",
        hospitalityHostName: null,
        hospitalityHostParticipantId: null,
        isDraft: false,
      },
      {
        id: 502,
        talkUid: "talk_claimed_by_alice",
        talkDate: "2027-02-14",
        title: "Alice Claimed Talk",
        speakerName: "Speaker B",
        speakerCongregation: "South",
        hospitalityGroup: "Group 1",
        hospitalityHostName: "Alice Host",
        hospitalityHostParticipantId: 10,
        isDraft: false,
      },
      {
        id: 503,
        talkUid: "talk_custom_host",
        talkDate: "2027-02-21",
        title: "Coordinator Custom Host Talk",
        speakerName: "Speaker C",
        speakerCongregation: "East",
        hospitalityGroup: "Group 2",
        hospitalityHostName: "External Family",
        hospitalityHostParticipantId: null,
        isDraft: false,
      },
      {
        id: 504,
        talkUid: "talk_draft",
        talkDate: "2027-02-28",
        title: "Draft Talk",
        speakerName: "Speaker D",
        speakerCongregation: "West",
        hospitalityGroup: "Group 3",
        hospitalityHostName: null,
        hospitalityHostParticipantId: null,
        isDraft: true,
      },
    );

    const callHospitality = (
      talkUid: string,
      actor: typeof pub,
      body: Record<string, unknown>,
    ) =>
      postHospitality(
        signRequest({
          method: "POST",
          routePath: `/clm-mobile/v1/public-talks/${talkUid}/hospitality`,
          params: { id: talkUid },
          body: JSON.stringify(body),
          ...actor,
        }) as never,
        ctx,
      );

    // 1. Non-manager "offer" on an unclaimed published talk succeeds without altering hospitalityGroup
    const claimRes = await callHospitality("talk_unclaimed", pub, {
      action: "offer",
      groupLabel: "Hijacked Group",
      hostName: "Spoofed Name",
    });
    expect(claimRes.status).toBe(200);
    expect(parseBody(claimRes)).toEqual({
      id: "talk_unclaimed",
      hospitalityGroup: "Group 1",
      hospitalityHostName: "Sam Publisher",
    });
    const claimedRow = db.tables.public_talks.find((t) => t.talkUid === "talk_unclaimed")!;
    expect(claimedRow.hospitalityHostParticipantId).toBe(2);
    expect(claimedRow.hospitalityHostName).toBe("Sam Publisher");
    expect(claimedRow.hospitalityGroup).toBe("Group 1");

    // 2. Current host can idempotently re-submit "offer" without modifying hospitalityGroup
    const reofferRes = await callHospitality("talk_unclaimed", pub, {
      action: "offer",
      groupLabel: "Another Group",
    });
    expect(reofferRes.status).toBe(200);
    expect(parseBody(reofferRes)).toEqual({
      id: "talk_unclaimed",
      hospitalityGroup: "Group 1",
      hospitalityHostName: "Sam Publisher",
    });
    expect(claimedRow.hospitalityGroup).toBe("Group 1");

    // Current host can release their own hospitality claim
    const selfReleaseRes = await callHospitality("talk_unclaimed", pub, { action: "release" });
    expect(selfReleaseRes.status).toBe(200);
    expect(parseBody(selfReleaseRes)).toEqual({
      id: "talk_unclaimed",
      hospitalityHostName: null,
    });

    // 3. Non-manager cannot release or overwrite another participant's claimed hospitality
    const directReleaseRes = await callHospitality("talk_claimed_by_alice", pub, {
      action: "release",
    });
    expect(directReleaseRes.status).toBe(403);
    expect(parseBody(directReleaseRes).code).toBe("clm_forbidden");

    const takeoverRes = await callHospitality("talk_claimed_by_alice", pub, {
      action: "offer",
      groupLabel: "Group B",
    });
    expect(takeoverRes.status).toBe(409);
    expect(parseBody(takeoverRes).code).toBe("clm_conflict");

    const aliceRow = db.tables.public_talks.find((t) => t.talkUid === "talk_claimed_by_alice")!;
    expect(aliceRow.hospitalityHostParticipantId).toBe(10);
    expect(aliceRow.hospitalityHostName).toBe("Alice Host");
    expect(aliceRow.hospitalityGroup).toBe("Group 1");

    // Follow-up release by non-manager still fails with 403
    const followupReleaseRes = await callHospitality("talk_claimed_by_alice", pub, {
      action: "release",
    });
    expect(followupReleaseRes.status).toBe(403);

    // 4. Non-manager cannot overwrite coordinator-assigned custom hostName without participantId
    const customTakeoverRes = await callHospitality("talk_custom_host", pub, {
      action: "offer",
      groupLabel: "Group X",
    });
    expect(customTakeoverRes.status).toBe(409);
    expect(parseBody(customTakeoverRes).code).toBe("clm_conflict");
    const customRow = db.tables.public_talks.find((t) => t.talkUid === "talk_custom_host")!;
    expect(customRow.hospitalityHostName).toBe("External Family");
    expect(customRow.hospitalityHostParticipantId).toBeNull();
    expect(customRow.hospitalityGroup).toBe("Group 2");

    // 5. Non-manager cannot mutate draft talks (returns 404 matching GET visibility)
    const draftOfferRes = await callHospitality("talk_draft", pub, { action: "offer" });
    expect(draftOfferRes.status).toBe(404);
    expect(parseBody(draftOfferRes).code).toBe("clm_not_found");
    const draftReleaseRes = await callHospitality("talk_draft", pub, { action: "release" });
    expect(draftReleaseRes.status).toBe(404);
    const draftRow = db.tables.public_talks.find((t) => t.talkUid === "talk_draft")!;
    expect(draftRow.hospitalityHostName).toBeNull();

    // 6. Unknown or non-string action values are rejected with 400
    for (const invalidAction of ["steal", "", 123]) {
      const badActionRes = await callHospitality("talk_unclaimed", pub, {
        action: invalidAction,
      });
      expect(badActionRes.status).toBe(400);
      expect(parseBody(badActionRes).code).toBe("clm_invalid_request");
    }

    // 7. Manager can override host and group on claimed talks, manage draft talks, and release any claim
    const coordOverrideRes = await callHospitality("talk_claimed_by_alice", coord, {
      action: "offer",
      hostName: "Coordinator Assigned Host",
      groupLabel: "Group 4",
    });
    expect(coordOverrideRes.status).toBe(200);
    expect(parseBody(coordOverrideRes)).toEqual({
      id: "talk_claimed_by_alice",
      hospitalityGroup: "Group 4",
      hospitalityHostName: "Coordinator Assigned Host",
    });
    const aliceRowAfterCoord = db.tables.public_talks.find(
      (t) => t.talkUid === "talk_claimed_by_alice",
    )!;
    expect(aliceRowAfterCoord.hospitalityHostParticipantId).toBeUndefined();
    expect(aliceRowAfterCoord.hospitalityHostName).toBe("Coordinator Assigned Host");
    expect(aliceRowAfterCoord.hospitalityGroup).toBe("Group 4");

    const coordDraftRes = await callHospitality("talk_draft", coord, {
      action: "offer",
      hostName: "Draft Host",
      groupLabel: "Group Draft",
    });
    expect(coordDraftRes.status).toBe(200);
    expect(parseBody(coordDraftRes)).toEqual({
      id: "talk_draft",
      hospitalityGroup: "Group Draft",
      hospitalityHostName: "Draft Host",
    });

    const coordReleaseRes = await callHospitality("talk_claimed_by_alice", coord, {
      action: "release",
    });
    expect(coordReleaseRes.status).toBe(200);
    expect(parseBody(coordReleaseRes)).toEqual({
      id: "talk_claimed_by_alice",
      hospitalityHostName: null,
    });
  });
});

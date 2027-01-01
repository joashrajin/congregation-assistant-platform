import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCanonicalRequest, hashMobileSecret } from "../sp/lib/mobile-auth";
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
import { POST as postHospitality } from "../sp/app/clm-mobile/v1/public-talks/[id]/hospitality/route";
import {
  GET as getShepherding,
  PUT as putShepherding,
} from "../sp/app/clm-mobile/v1/shepherding-calls/route";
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
    territories: [...(seed?.territories ?? [])],
    territory_requests: [...(seed?.territory_requests ?? [])],
    emergency_families: [...(seed?.emergency_families ?? [])],
    emergency_deletion_requests: [...(seed?.emergency_deletion_requests ?? [])],
  };
  let nextId = 1000;
  function makeTable(name: string) {
    return {
      list: async (opts?: { where?: Record<string, unknown>; limit?: number }) => {
        const rows = (tables[name] ?? []).filter((r) => {
          if (!opts?.where) return true;
          return Object.entries(opts.where).every(([k, v]) => {
            if (v !== null && typeof v === "object" && !Array.isArray(v)) {
              const ops = v as Record<string, unknown>;
              if ("gte" in ops && typeof ops.gte === "string") {
                return String(r[k] ?? "") >= ops.gte;
              }
            }
            return r[k] === v;
          });
        });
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
  return { tables, system: new Proxy({}, { get: (_t, prop: string) => makeTable(prop) }) };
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
      {
        id: 1,
        participantUid: "part-coord",
        displayName: "Alex Coordinator",
        roleKind: "coordinator",
        active: true,
        privacyNoticeRevisionAck: 0,
      },
      {
        id: 2,
        participantUid: "part-pub",
        displayName: "Sam Publisher",
        roleKind: "publisher",
        active: true,
        privacyNoticeRevisionAck: 0,
      },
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
        body: JSON.stringify({
          minutes: 150,
          creditMinutes: 30,
          creditKind: "ldc",
          note: "Maintenance",
        }),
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
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/auxiliary-pioneer",
        ...pub,
      }) as never,
      ctx,
    );
    const formJson = parseBody(formRes);
    const nextMonth = formJson.openMonths[formJson.openMonths.length - 1];
    const applyRes = await postAuxApply(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/auxiliary-pioneer",
        body: JSON.stringify({
          year: nextMonth.year,
          month: nextMonth.month,
          continuous: true,
          declared: true,
        }),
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
        body: JSON.stringify({
          title: "Cleaning Saturday",
          body: "Please bring gloves.",
          category: "schedules",
        }),
        ...coord,
      }) as never,
      ctx,
    );
    expect(propRes.status).toBe(201);
    const propId = parseBody(propRes).id;
    const listProp = await getProposals(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/messages/proposals",
        ...coord,
      }) as never,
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
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/assignment-notices",
        ...coord,
      }) as never,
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
    expect(
      parseBody(
        await getAwayDates(
          signRequest({ method: "GET", routePath: "/clm-mobile/v1/away-dates", ...pub }) as never,
          ctx,
        ),
      ).awayDates.length,
    ).toBe(1);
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
        body: JSON.stringify({
          groupLabel: "Group 1",
          weekday: 6,
          startTime: "09:00",
          locationLabel: "Hall",
        }),
        ...coord,
      }) as never,
      ctx,
    );
    expect(fsmPut.status).toBe(200);
    expect(
      parseBody(
        await getFsm(
          signRequest({
            method: "GET",
            routePath: "/clm-mobile/v1/field-service-meetings",
            ...pub,
          }) as never,
          ctx,
        ),
      ).arrangements.length,
    ).toBe(1);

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

    // Public talk draft hidden from publisher, hospitality offer works
    const talkRes = await postPublicTalk(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/public-talks",
        body: JSON.stringify({
          date: "2027-01-10",
          title: "Sample Talk",
          speakerName: "Guest",
          isDraft: true,
        }),
        ...coord,
      }) as never,
      ctx,
    );
    expect(talkRes.status).toBe(201);
    const talkId = parseBody(talkRes).id;
    expect(
      parseBody(
        await getPublicTalks(
          signRequest({ method: "GET", routePath: "/clm-mobile/v1/public-talks", ...pub }) as never,
          ctx,
        ),
      ).talks.length,
    ).toBe(0);
    expect(
      parseBody(
        await getPublicTalks(
          signRequest({
            method: "GET",
            routePath: "/clm-mobile/v1/public-talks",
            ...coord,
          }) as never,
          ctx,
        ),
      ).talks.length,
    ).toBe(1);
    const hospRes = await postHospitality(
      signRequest({
        method: "POST",
        routePath: `/clm-mobile/v1/public-talks/${talkId}/hospitality`,
        params: { id: talkId },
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
      (
        await getShepherding(
          signRequest({
            method: "GET",
            routePath: "/clm-mobile/v1/shepherding-calls",
            ...pub,
          }) as never,
          ctx,
        )
      ).status,
    ).toBe(403);
    const putShep = await putShepherding(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/shepherding-calls",
        body: JSON.stringify({
          scheduledDate: "2027-01-15",
          groupLabel: "Group 1",
          notes: "Confidential encouragement",
        }),
        ...coord,
      }) as never,
      ctx,
    );
    expect(putShep.status).toBe(200);
    // Stored ciphertext must NOT contain plaintext
    expect(String(db.tables.shepherding_calls[0]?.notesEncrypted ?? "")).not.toContain(
      "Confidential",
    );
    const getShep = await getShepherding(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/shepherding-calls",
        ...coord,
      }) as never,
      ctx,
    );
    expect(parseBody(getShep).calls[0].notes).toBe("Confidential encouragement");

    // Witnessing booking respects capacity
    expect(
      (
        await postBookShift(
          signRequest({
            method: "POST",
            routePath: "/clm-mobile/v1/public-witnessing/shifts/shift-1/book",
            params: { id: "shift-1" },
            ...pub,
          }) as never,
          ctx,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await postBookShift(
          signRequest({
            method: "POST",
            routePath: "/clm-mobile/v1/public-witnessing/shifts/shift-1/book",
            params: { id: "shift-1" },
            ...coord,
          }) as never,
          ctx,
        )
      ).status,
    ).toBe(409);
    expect(
      parseBody(
        await getWitnessing(
          signRequest({
            method: "GET",
            routePath: "/clm-mobile/v1/public-witnessing",
            ...pub,
          }) as never,
          ctx,
        ),
      ).shifts[0].youBooked,
    ).toBe(true);
    await postCancelShift(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/public-witnessing/shifts/shift-1/cancel",
        params: { id: "shift-1" },
        ...pub,
      }) as never,
      ctx,
    );

    // Territories issue & self-return
    expect(
      (
        await postIssueTerritory(
          signRequest({
            method: "POST",
            routePath: "/clm-mobile/v1/territory-servant/cards/terr-1/issue",
            params: { id: "terr-1" },
            body: JSON.stringify({ participantId: "part-pub" }),
            ...coord,
          }) as never,
          ctx,
        )
      ).status,
    ).toBe(200);
    expect(
      parseBody(
        await getMyTerritories(
          signRequest({
            method: "GET",
            routePath: "/clm-mobile/v1/my-territories",
            ...pub,
          }) as never,
          ctx,
        ),
      ).territories.length,
    ).toBe(1);
    expect(
      (
        await postReturnTerritory(
          signRequest({
            method: "POST",
            routePath: "/clm-mobile/v1/my-territories/terr-1/return",
            params: { id: "terr-1" },
            ...pub,
          }) as never,
          ctx,
        )
      ).status,
    ).toBe(200);

    // Emergency management: publisher blocked from family directory, self-info encrypted
    expect(
      (
        await getEmergencyFamilies(
          signRequest({
            method: "GET",
            routePath: "/clm-mobile/v1/emergency-families",
            ...pub,
          }) as never,
          ctx,
        )
      ).status,
    ).toBe(403);
    const famRes = await postEmergencyFamily(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/emergency-families",
        body: JSON.stringify({
          name: "Example household",
          groupLabel: "Group 1",
          memberParticipantIds: ["part-pub"],
        }),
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
    expect(String(db.tables.emergency_families[0]?.recordEncrypted ?? "")).not.toContain(
      "Kin Example",
    );
    const getSelf = await getSelfEmergency(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/self-emergency-info",
        ...pub,
      }) as never,
      ctx,
    );
    expect(parseBody(getSelf).record.contactName).toBe("Kin Example");
    const getFamDetail = await getEmergencyFamilyDetail(
      signRequest({
        method: "GET",
        routePath: `/clm-mobile/v1/emergency-families/${famId}`,
        params: { id: famId },
        ...coord,
      }) as never,
      ctx,
    );
    expect(parseBody(getFamDetail).record.phone).toBe("000-0100");

    // Fails closed without CLM_DATA_KEY
    delete process.env.CLM_DATA_KEY;
    const failClosed = await getSelfEmergency(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/self-emergency-info",
        ...pub,
      }) as never,
      ctx,
    );
    expect(failClosed.status).toBe(503);
  });
});

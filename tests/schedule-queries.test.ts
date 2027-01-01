import { createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("spacepress/app", () => ({
  Link: (props: Record<string, unknown>) => ({ type: "a", props }),
  useFormState: () => ({ result: null, error: null, pending: false }),
}));

vi.mock("../sp/workspace-actions", () => ({
  addMeetingPart: () => {},
  assignMeetingPart: () => {},
  createMeetingWeek: () => {},
}));

import { GET as getSchedule } from "../sp/app/clm-mobile/v1/schedule/route";
import { GET as getAssignments } from "../sp/app/clm-mobile/v1/assignments/route";
import { GET as getCandidates } from "../sp/app/clm-mobile/v1/parts/[id]/candidates/route";
import WorkspaceSchedulePage from "../sp/app/workspace/schedule/page";
import { buildCanonicalRequest, hashMobileSecret } from "../sp/lib/mobile-auth";
import type { RouteResponse } from "spacepress/server";

function parseRouteJson<T = Record<string, unknown>>(res: RouteResponse): T {
  if ("body" in res && typeof res.body === "string") {
    return JSON.parse(res.body) as T;
  }
  throw new Error("Expected RouteResponse with string body");
}

type Row = Record<string, unknown>;

interface RecordedQuery {
  table: string;
  op: "list" | "get";
  opts?: Record<string, unknown>;
  id?: number;
  returnedCount: number;
}

function matchesFieldCondition(value: unknown, condition: unknown): boolean {
  if (condition === null || typeof condition !== "object" || Array.isArray(condition)) {
    return value === condition;
  }
  const ops = condition as Record<string, unknown>;
  if ("eq" in ops && value !== ops.eq) return false;
  if ("ne" in ops && value === ops.ne) return false;
  if (
    "gt" in ops &&
    !(typeof value === typeof ops.gt && (value as string | number) > (ops.gt as string | number))
  ) {
    return false;
  }
  if (
    "gte" in ops &&
    !(typeof value === typeof ops.gte && (value as string | number) >= (ops.gte as string | number))
  ) {
    return false;
  }
  if (
    "lt" in ops &&
    !(typeof value === typeof ops.lt && (value as string | number) < (ops.lt as string | number))
  ) {
    return false;
  }
  if (
    "lte" in ops &&
    !(typeof value === typeof ops.lte && (value as string | number) <= (ops.lte as string | number))
  ) {
    return false;
  }
  if ("in" in ops) {
    const arr = ops.in as unknown[];
    if (!Array.isArray(arr) || !arr.includes(value)) return false;
  }
  if ("notIn" in ops) {
    const arr = ops.notIn as unknown[];
    if (Array.isArray(arr) && arr.includes(value)) return false;
  }
  if ("isNull" in ops && ops.isNull === true && value !== null && value !== undefined) return false;
  if ("isNotNull" in ops && ops.isNotNull === true && (value === null || value === undefined))
    return false;
  return true;
}

function matchesWhere(row: Row, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true;
  for (const [key, condition] of Object.entries(where)) {
    if (condition === undefined) continue;
    if (key === "OR") {
      const clauses = condition as Record<string, unknown>[];
      if (!clauses.some((clause) => matchesWhere(row, clause))) {
        return false;
      }
      continue;
    }
    if (key === "AND") {
      const clauses = condition as Record<string, unknown>[];
      if (!clauses.every((clause) => matchesWhere(row, clause))) {
        return false;
      }
      continue;
    }
    if (key === "NOT") {
      if (matchesWhere(row, condition as Record<string, unknown>)) {
        return false;
      }
      continue;
    }
    if (!matchesFieldCondition(row[key], condition)) {
      return false;
    }
  }
  return true;
}

class InstrumentedMockDb {
  public queries: RecordedQuery[] = [];
  public totalRowsFetched = 0;
  private tables: Record<string, Row[]>;

  constructor(tables: Record<string, Row[]>) {
    this.tables = {};
    for (const [name, rows] of Object.entries(tables)) {
      this.tables[name] = rows.map((r) => ({ ...r }));
    }
  }

  public resetMetrics(): void {
    this.queries = [];
    this.totalRowsFetched = 0;
  }

  private makeTableApi(tableName: string) {
    return {
      list: async (opts?: {
        where?: Record<string, unknown>;
        orderBy?: Record<string, "asc" | "desc">;
        limit?: number;
      }) => {
        const source = this.tables[tableName] ?? [];
        let rows = source.filter((r) => matchesWhere(r, opts?.where));

        if (opts?.orderBy) {
          const entries = Object.entries(opts.orderBy);
          rows = [...rows].sort((a, b) => {
            for (const [field, dir] of entries) {
              const av = a[field];
              const bv = b[field];
              if (av === bv) continue;
              const cmp = (av as string | number) < (bv as string | number) ? -1 : 1;
              return dir === "desc" ? -cmp : cmp;
            }
            return 0;
          });
        }

        if (typeof opts?.limit === "number") {
          rows = rows.slice(0, opts.limit);
        }

        this.totalRowsFetched += rows.length;
        this.queries.push({
          table: tableName,
          op: "list",
          opts: opts as Record<string, unknown> | undefined,
          returnedCount: rows.length,
        });
        return rows;
      },
      get: async (id: number) => {
        const source = this.tables[tableName] ?? [];
        const found = source.find((r) => r.id === id) ?? null;
        const count = found ? 1 : 0;
        this.totalRowsFetched += count;
        this.queries.push({
          table: tableName,
          op: "get",
          id,
          returnedCount: count,
        });
        return found;
      },
      create: async (data: Row) => {
        let source = this.tables[tableName];
        if (!source) {
          source = [];
          this.tables[tableName] = source;
        }
        const nextId = source.length + 1;
        const row = { id: nextId, ...data };
        source.push(row);
        return row;
      },
      update: async (id: number, patch: Row) => {
        const source = this.tables[tableName] ?? [];
        const row = source.find((r) => r.id === id);
        if (row) {
          Object.assign(row, patch);
        }
        return row ?? null;
      },
    };
  }

  public asDb(): Record<string, unknown> {
    const api: Record<string, unknown> = {};
    const tableNames = [
      "workspace_settings",
      "participants",
      "mobile_devices",
      "mobile_request_nonces",
      "meeting_weeks",
      "meeting_parts",
      "special_events",
    ];
    for (const name of tableNames) {
      api[name] = this.makeTableApi(name);
    }
    api.system = { ...api };
    return api;
  }
}

function addDaysIso(baseIso: string, deltaDays: number): string {
  const ms = Date.parse(`${baseIso}T00:00:00.000Z`) + deltaDays * 24 * 60 * 60 * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

function makeQuery(record: Record<string, string>) {
  return {
    get: (key: string) => (key in record ? record[key] : null),
    entries: () => Object.entries(record),
  };
}

function collectJsxText(node: unknown, out: string[] = []): string[] {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectJsxText(item, out);
    return out;
  }
  if (typeof node === "object" && "props" in (node as Record<string, unknown>)) {
    const props = (node as { props?: Record<string, unknown> }).props;
    if (props && "children" in props) {
      collectJsxText(props.children, out);
    }
  }
  return out;
}

describe("indexed schedule where predicates", () => {
  const origDataKey = process.env.CLM_DATA_KEY;
  const origTokenKey = process.env.CLM_TOKEN_KEY;
  const dataKeyBuf = randomBytes(32);
  const tokenKeyBuf = randomBytes(32);
  const keyPair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pubKeySpkiB64 = keyPair.publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
  const accessToken = "test-mobile-access-token-1234567890abcdef";
  const deviceUid = "dev-test-001";
  let nonceCounter = 0;

  beforeAll(() => {
    process.env.CLM_DATA_KEY = dataKeyBuf.toString("hex");
    process.env.CLM_TOKEN_KEY = tokenKeyBuf.toString("hex");
  });

  afterAll(() => {
    if (origDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = origDataKey;
    if (origTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = origTokenKey;
  });

  function makeSignedRequest(
    routePath: string,
    queryRecord: Record<string, string> = {},
    params: Record<string, string> = {},
  ) {
    nonceCounter += 1;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = `nonce-${String(nonceCounter).padStart(16, "0")}`;
    const canonical = buildCanonicalRequest({
      method: "GET",
      route: routePath,
      query: queryRecord,
      body: "",
      timestamp,
      nonce,
      token: accessToken,
    });
    const signer = createSign("sha256");
    signer.update(canonical, "utf8");
    const signature = signer.sign(keyPair.privateKey).toString("base64url");

    return {
      headers: {
        authorization: `Bearer ${accessToken}`,
        "x-clm-device-id": deviceUid,
        "x-clm-timestamp": timestamp,
        "x-clm-nonce": nonce,
        "x-clm-signature": signature,
      },
      query: makeQuery(queryRecord),
      params,
      body: "",
    };
  }

  function makeDeviceRow(participantId = 1): Row {
    return {
      id: 1,
      deviceUid,
      participantId,
      mode: "admin",
      platform: "android",
      scopesJson: JSON.stringify([
        "schedule:read",
        "assignments:self",
        "schedule:candidates",
        "schedule:swap",
      ]),
      publicKeySpkiB64: pubKeySpkiB64,
      accessTokenHash: hashMobileSecret("mobile.access", accessToken, tokenKeyBuf),
      refreshTokenHash: hashMobileSecret("mobile.refresh", "refresh-token", tokenKeyBuf),
      accessExpiresAt: "2099-12-31T23:59:59.000Z",
      refreshExpiresAt: "9999-12-31T23:59:59.000Z",
      revokedAt: null,
      lastSeenAt: null,
    };
  }

  function makeSettingsRow(): Row {
    return {
      id: 1,
      singletonKey: "default",
      congregationName: "Test Congregation",
      timezone: "UTC",
      midweekMeetingDay: "thursday",
      weekendMeetingDay: "sunday",
      publicTalkLabel: "Public talk",
    };
  }

  function buildTwoYearDataset(todayIso: string) {
    const participants: Row[] = [];
    for (let i = 1; i <= 200; i += 1) {
      participants.push({
        id: i,
        participantUid: `p-${String(i).padStart(4, "0")}`,
        displayName: `Participant ${String(i).padStart(3, "0")}`,
        roleKind: i === 1 ? "coordinator" : "publisher",
        active: true,
        privacyNoticeRevisionAck: 1,
      });
    }

    const weeks: Row[] = [];
    const parts: Row[] = [];
    let partId = 1;
    // 91 historical weeks (ending 7 days before today) + 13 upcoming weeks (today .. today+84d) = 104 weeks
    for (let w = 0; w < 104; w += 1) {
      const weekId = w + 1;
      const offsetDays = (w - 91) * 7;
      const meetingDate = addDaysIso(todayIso, offsetDays);
      const weekendDate = addDaysIso(meetingDate, 3);
      weeks.push({
        id: weekId,
        weekUid: `wk-${String(weekId).padStart(4, "0")}`,
        weekDate: `WEEK ${weekId}`,
        bibleReading: `Psalm ${weekId}`,
        meetingDate,
        weekendDate,
        scheduleMonth: meetingDate.slice(0, 7),
        cancelled: false,
        circuitVisit: false,
        rescheduled: false,
        archived: false,
        rowVersion: `rv-${String(weekId).padStart(6, "0")}`,
      });

      for (let p = 1; p <= 10; p += 1) {
        const assignedParticipantId = p === 1 ? 1 : ((weekId * 10 + p) % 199) + 2;
        const assistantParticipantId = p === 2 ? ((weekId * 7 + p) % 199) + 2 : null;
        parts.push({
          id: partId,
          partUid: `pt-${String(partId).padStart(5, "0")}`,
          weekId,
          section: p <= 3 ? "treasures" : p <= 6 ? "ministry" : p <= 9 ? "living" : "weekend",
          partNumber: p,
          title: `Part ${p}`,
          duration: 5,
          partType: p === 1 ? "chairman" : "standard",
          requiresAssistant: p === 2,
          assignedParticipantId,
          assistantParticipantId,
        });
        partId += 1;
      }
    }

    return {
      workspace_settings: [makeSettingsRow()],
      participants,
      mobile_devices: [makeDeviceRow(1)],
      mobile_request_nonces: [],
      meeting_weeks: weeks,
      meeting_parts: parts,
    };
  }

  it("pushes meetingDate and weekId predicates in GET /clm-mobile/v1/schedule and skips parts when empty", async () => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const fromDate = todayIso;
    const toDate = addDaysIso(todayIso, 30);

    const mock = new InstrumentedMockDb(buildTwoYearDataset(todayIso));
    const req = makeSignedRequest("/clm-mobile/v1/schedule", { from: fromDate, to: toDate });
    const res = await getSchedule(req as never, { db: mock.asDb() } as never);

    expect(res.status).toBe(200);
    const body = parseRouteJson<{
      contractVersion: number;
      weeks: { meetingDate: string; parts: unknown[] }[];
    }>(res);
    expect(body.contractVersion).toBe(2);
    expect(body.weeks.length).toBe(5);
    expect(body.weeks[0]?.meetingDate).toBe(fromDate);

    const weeksQuery = mock.queries.find((q) => q.table === "meeting_weeks" && q.op === "list");
    expect(weeksQuery?.opts?.where).toEqual({
      meetingDate: { gte: fromDate, lte: toDate },
    });
    expect(weeksQuery?.opts?.orderBy).toEqual({ meetingDate: "asc" });

    const partsQuery = mock.queries.find((q) => q.table === "meeting_parts" && q.op === "list");
    expect(partsQuery?.opts?.where).toEqual({
      weekId: { in: [92, 93, 94, 95, 96] },
    });

    // Empty range: must return weeks: [] and NOT call meeting_parts.list
    mock.resetMetrics();
    const emptyReq = makeSignedRequest("/clm-mobile/v1/schedule", {
      from: "2099-01-01",
      to: "2099-01-31",
    });
    const emptyRes = await getSchedule(emptyReq as never, { db: mock.asDb() } as never);
    expect(emptyRes.status).toBe(200);
    expect(parseRouteJson<{ weeks: unknown[] }>(emptyRes).weeks).toEqual([]);
    expect(mock.queries.some((q) => q.table === "meeting_parts")).toBe(false);
  });

  it("pushes meetingDate, weekId, and participant OR predicates in GET /clm-mobile/v1/assignments and skips parts when empty", async () => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const fromDate = todayIso;
    const toDate = addDaysIso(todayIso, 14);
    const dataset = buildTwoYearDataset(todayIso);

    // Also make participant 1 an assistant on part 2 of week 92 to verify assistant emission
    const week92Part2 = dataset.meeting_parts.find((p) => p.weekId === 92 && p.partNumber === 2);
    if (week92Part2) {
      week92Part2.assistantParticipantId = 1;
    }

    const mock = new InstrumentedMockDb(dataset);
    const req = makeSignedRequest("/clm-mobile/v1/assignments", { from: fromDate, to: toDate });
    const res = await getAssignments(req as never, { db: mock.asDb() } as never);

    expect(res.status).toBe(200);
    const body = parseRouteJson<{
      contractVersion: number;
      assignments: { role: string }[];
    }>(res);
    expect(body.contractVersion).toBe(2);
    // 3 weeks (92, 93, 94) * 1 primary + 1 assistant on week 92 = 4 assignments
    expect(body.assignments).toHaveLength(4);
    expect(body.assignments.some((a) => a.role === "chairman")).toBe(true);
    expect(body.assignments.some((a) => a.role === "assistant")).toBe(true);

    const weeksQuery = mock.queries.find((q) => q.table === "meeting_weeks" && q.op === "list");
    expect(weeksQuery?.opts?.where).toEqual({
      meetingDate: { gte: fromDate, lte: toDate },
    });

    const partsQuery = mock.queries.find((q) => q.table === "meeting_parts" && q.op === "list");
    expect(partsQuery?.opts?.where).toEqual({
      weekId: { in: [92, 93, 94] },
      OR: [{ assignedParticipantId: 1 }, { assistantParticipantId: 1 }],
    });

    // Empty range: must return assignments: [] and NOT call meeting_parts.list
    mock.resetMetrics();
    const emptyReq = makeSignedRequest("/clm-mobile/v1/assignments", {
      from: "2099-01-01",
      to: "2099-01-31",
    });
    const emptyRes = await getAssignments(emptyReq as never, { db: mock.asDb() } as never);
    expect(emptyRes.status).toBe(200);
    expect(parseRouteJson<{ assignments: unknown[] }>(emptyRes).assignments).toEqual([]);
    expect(mock.queries.some((q) => q.table === "meeting_parts")).toBe(false);
  });

  it("pushes 10-day lookback where predicate and targetWeekIds IN filter in GET /clm-mobile/v1/parts/[id]/candidates", async () => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const dataset = buildTwoYearDataset(todayIso);
    // Target part is part 1 of week 92 (meetingDate = todayIso)
    const targetPart = dataset.meeting_parts.find((p) => p.weekId === 92 && p.partNumber === 1)!;
    const expectedLookbackStart = addDaysIso(todayIso, -10);

    const mock = new InstrumentedMockDb(dataset);
    const routePath = `/clm-mobile/v1/parts/${String(targetPart.partUid)}/candidates`;
    const req = makeSignedRequest(
      routePath,
      { role: "chairman", includeSameWeekConflicts: "1" },
      { id: String(targetPart.partUid) },
    );
    const res = await getCandidates(req as never, { db: mock.asDb() } as never);

    expect(res.status).toBe(200);
    const body = parseRouteJson<{
      candidates: { id: string; workedPreviousWeek: boolean; sameWeekConflict: boolean }[];
    }>(res);
    expect(body.candidates).toHaveLength(200);

    const weeksQuery = mock.queries.find((q) => q.table === "meeting_weeks" && q.op === "list");
    expect(weeksQuery?.opts?.where).toEqual({
      meetingDate: { gte: expectedLookbackStart, lt: todayIso },
      cancelled: false,
    });
    expect(weeksQuery?.opts?.orderBy).toEqual({ meetingDate: "asc" });

    const partsListQueries = mock.queries.filter(
      (q) => q.table === "meeting_parts" && q.op === "list",
    );
    // First call looks up partUid, second call fetches parts for targetWeekIds ([92, 91])
    expect(partsListQueries).toHaveLength(2);
    expect(partsListQueries[1]?.opts?.where).toEqual({
      weekId: { in: [92, 91] },
    });

    // Participant 1 worked in week 91 (7 days prior), so workedPreviousWeek must be true
    const p1 = body.candidates.find((c) => c.id === "p-0001");
    expect(p1?.workedPreviousWeek).toBe(true);
    expect(p1?.sameWeekConflict).toBe(false);
  });

  it("scopes WorkspaceSchedulePage to a single selected week query and skips parts when empty", async () => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const weeks: Row[] = [];
    const parts: Row[] = [];

    // 2 past weeks followed by 3 upcoming weeks
    for (let i = 1; i <= 2; i += 1) {
      const meetingDate = addDaysIso(todayIso, -(3 - i) * 7);
      weeks.push({
        id: i,
        weekUid: `past-${i}`,
        weekDate: `PAST WEEK ${i}`,
        bibleReading: null,
        meetingDate,
        weekendDate: addDaysIso(meetingDate, 3),
        scheduleMonth: meetingDate.slice(0, 7),
        cancelled: false,
        circuitVisit: false,
        rescheduled: false,
        archived: false,
        rowVersion: `rv-p-${i}`,
      });
      parts.push({
        id: i,
        partUid: `ppt-${i}`,
        weekId: i,
        section: "treasures",
        partNumber: 1,
        title: `Past Part ${i}`,
        duration: 10,
        partType: "standard",
        requiresAssistant: false,
        assignedParticipantId: null,
        assistantParticipantId: null,
      });
    }

    // 3 upcoming weeks starting today
    for (let j = 0; j < 3; j += 1) {
      const id = 151 + j;
      const meetingDate = addDaysIso(todayIso, j * 7);
      weeks.push({
        id,
        weekUid: `up-${id}`,
        weekDate: `UPCOMING WEEK ${j + 1}`,
        bibleReading: `Isaiah ${j + 1}`,
        meetingDate,
        weekendDate: addDaysIso(meetingDate, 3),
        scheduleMonth: meetingDate.slice(0, 7),
        cancelled: false,
        circuitVisit: false,
        rescheduled: false,
        archived: false,
        rowVersion: `rv-u-${id}`,
      });
      parts.push({
        id,
        partUid: `upt-${id}`,
        weekId: id,
        section: "treasures",
        partNumber: 1,
        title: `Upcoming Part ${j + 1}`,
        duration: 10,
        partType: "standard",
        requiresAssistant: false,
        assignedParticipantId: 1,
        assistantParticipantId: null,
      });
    }

    const mock = new InstrumentedMockDb({
      meeting_weeks: weeks,
      meeting_parts: parts,
      participants: [
        {
          id: 1,
          participantUid: "p-1",
          displayName: "Alice",
          roleKind: "coordinator",
          active: true,
        },
      ],
    });

    const tree = await WorkspaceSchedulePage({ db: mock.asDb() } as never);
    const renderedText = collectJsxText(tree).join(" ");

    expect(renderedText).toContain("UPCOMING WEEK 1");
    expect(renderedText).toContain("Upcoming Part 1");
    expect(renderedText).not.toContain("Upcoming Part 2");
    expect(renderedText).not.toContain("Past Part 1");

    const weeksQuery = mock.queries.find((q) => q.table === "meeting_weeks" && q.op === "list");
    expect(weeksQuery?.opts?.orderBy).toEqual({ meetingDate: "asc" });
    expect(weeksQuery?.opts?.limit).toBe(30);

    const partsQuery = mock.queries.find((q) => q.table === "meeting_parts" && q.op === "list");
    expect(partsQuery?.opts?.where).toEqual({ weekId: 151 });

    // When no weeks exist, meeting_parts.list must not be called
    const emptyMock = new InstrumentedMockDb({
      meeting_weeks: [],
      meeting_parts: [],
      participants: [
        {
          id: 1,
          participantUid: "p-1",
          displayName: "Alice",
          roleKind: "coordinator",
          active: true,
        },
      ],
    });
    const emptyTree = await WorkspaceSchedulePage({ db: emptyMock.asDb() } as never);
    expect(collectJsxText(emptyTree).join(" ")).toContain("No meeting weeks created yet.");
    expect(emptyMock.queries.some((q) => q.table === "meeting_parts")).toBe(false);
  });

  it("reduces 2-year mobile read-cycle rows from 3,710 to <= 650 rows (~600)", async () => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const toDate = addDaysIso(todayIso, 90);
    const dataset = buildTwoYearDataset(todayIso);
    const targetPart = dataset.meeting_parts.find((p) => p.weekId === 92 && p.partNumber === 1)!;

    const mock = new InstrumentedMockDb(dataset);

    // 1. schedule
    mock.resetMetrics();
    const schedRes = await getSchedule(
      makeSignedRequest("/clm-mobile/v1/schedule", { from: todayIso, to: toDate }) as never,
      { db: mock.asDb() } as never,
    );
    expect(schedRes.status).toBe(200);
    const scheduleRows = mock.totalRowsFetched;

    // 2. assignments
    mock.resetMetrics();
    const assignRes = await getAssignments(
      makeSignedRequest("/clm-mobile/v1/assignments", { from: todayIso, to: toDate }) as never,
      { db: mock.asDb() } as never,
    );
    expect(assignRes.status).toBe(200);
    const assignmentsRows = mock.totalRowsFetched;

    // 3. candidates
    mock.resetMetrics();
    const candRoute = `/clm-mobile/v1/parts/${String(targetPart.partUid)}/candidates`;
    const candRes = await getCandidates(
      makeSignedRequest(
        candRoute,
        { role: "chairman" },
        { id: String(targetPart.partUid) },
      ) as never,
      { db: mock.asDb() } as never,
    );
    expect(candRes.status).toBe(200);
    const candidatesRows = mock.totalRowsFetched;

    const totalRows = scheduleRows + assignmentsRows + candidatesRows;

    expect(scheduleRows).toBe(347);
    expect(assignmentsRows).toBe(30);
    expect(candidatesRows).toBe(226);
    expect(totalRows).toBe(603);
    expect(totalRows).toBeLessThanOrEqual(650);
  });
});

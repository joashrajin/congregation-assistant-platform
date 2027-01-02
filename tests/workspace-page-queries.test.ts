import { describe, expect, it, vi } from "vitest";

vi.mock("spacepress/app", () => ({
  Link: (props: Record<string, unknown>) => ({ type: "a", props }),
  useFormState: () => ({ result: null, error: null, pending: false }),
}));

import WorkspacePioneersPage from "../sp/app/workspace/pioneers/page";
import WorkspaceFieldServicePage from "../sp/app/workspace/field-service/page";
import WorkspaceTerritoriesPage from "../sp/app/workspace/territories/page";
import WorkspaceTalksPage from "../sp/app/workspace/talks/page";
import WorkspaceHallPage from "../sp/app/workspace/hall/page";
import WorkspaceNoticesPage from "../sp/app/workspace/notices/page";
import { CardHeader } from "../sp/components/CardHeader";
import { PrintSheetLayout } from "../sp/components/PrintSheetLayout";
import PrintBranchReportPage from "../sp/app/workspace/prints/branch-report/page";
import PrintSchedulePage from "../sp/app/workspace/prints/schedule/page";
import PrintHallRotaPage from "../sp/app/workspace/prints/hall-rota/page";
import PrintPublicTalksPage from "../sp/app/workspace/prints/public-talks/page";
import PrintFieldServicePage from "../sp/app/workspace/prints/field-service/page";
import PrintTerritoriesPage from "../sp/app/workspace/prints/territories/page";

type Row = Record<string, unknown> & { id: number };

interface ListOptions {
  where?: Record<string, unknown>;
  orderBy?: Record<string, "asc" | "desc">;
  limit?: number;
  columns?: Record<string, boolean>;
}

interface RecordedListOp {
  table: string;
  opts?: ListOptions;
}

function compareValues(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") {
    return a - b;
  }
  const as = String(a ?? "");
  const bs = String(b ?? "");
  return as < bs ? -1 : as > bs ? 1 : 0;
}

function matchesWhere(row: Row, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  for (const [key, condition] of Object.entries(where)) {
    if (condition === undefined) continue;
    const value = row[key];
    if (condition !== null && typeof condition === "object" && !Array.isArray(condition)) {
      const ops = condition as Record<string, unknown>;
      if ("isNull" in ops && ops.isNull === true && value !== null && value !== undefined) return false;
      if ("gte" in ops && ops.gte !== undefined && compareValues(value, ops.gte) < 0) return false;
      if ("gt" in ops && ops.gt !== undefined && compareValues(value, ops.gt) <= 0) return false;
      if ("lte" in ops && ops.lte !== undefined && compareValues(value, ops.lte) > 0) return false;
      if ("lt" in ops && ops.lt !== undefined && compareValues(value, ops.lt) >= 0) return false;
      if ("in" in ops && Array.isArray(ops.in) && !ops.in.includes(value)) return false;
      continue;
    }
    if (value !== condition) return false;
  }
  return true;
}

function createWaveTrackingDb(seed?: Partial<Record<string, Row[]>>) {
  const tables: Record<string, Row[]> = {
    participants: [],
    pioneer_profiles: [],
    auxiliary_pioneer_applications: [],
    pioneer_hour_entries: [],
    pioneer_hour_goals: [],
    field_service_arrangements: [],
    field_service_dates: [],
    group_visits: [],
    territories: [],
    territory_requests: [],
    public_talks: [],
    away_talks: [],
    hall_bridge_peers: [],
    hall_bridge_duties: [],
    hall_bridge_cards: [],
    hall_bridge_assignments: [],
    hall_rota_links: [],
    workspace_settings: [],
    service_reports: [],
    branch_report_submissions: [],
    attendance_records: [],
    memorial_attendance: [],
    notices: [],
    special_events: [],
    meeting_weeks: [],
    meeting_parts: [],
  };

  if (seed) {
    for (const [name, rows] of Object.entries(seed)) {
      if (rows) {
        tables[name] = rows.map((r) => ({ ...r }));
      }
    }
  }

  let waves: RecordedListOp[][] = [];
  let currentWave: RecordedListOp[] = [];
  let pendingResolvers: (() => void)[] = [];
  let scheduled = false;

  function scheduleList(table: string, opts?: ListOptions): Promise<Row[]> {
    if (!scheduled) {
      scheduled = true;
      currentWave = [];
      waves.push(currentWave);
      setImmediate(() => {
        const resolvers = pendingResolvers;
        pendingResolvers = [];
        scheduled = false;
        for (const resolve of resolvers) {
          resolve();
        }
      });
    }

    currentWave.push({ table, opts });

    return new Promise<Row[]>((resolve) => {
      pendingResolvers.push(() => {
        let rows = (tables[table] ?? []).filter((r) => matchesWhere(r, opts?.where));
        if (opts?.orderBy) {
          const [field, dir] = Object.entries(opts.orderBy)[0] ?? [];
          if (field) {
            rows = [...rows].sort((a, b) => {
              const av = a[field];
              const bv = b[field];
              if (typeof av === "number" && typeof bv === "number") {
                return dir === "desc" ? bv - av : av - bv;
              }
              const as = String(av ?? "");
              const bs = String(bv ?? "");
              const cmp = as < bs ? -1 : as > bs ? 1 : 0;
              return dir === "desc" ? -cmp : cmp;
            });
          }
        }
        if (typeof opts?.limit === "number") {
          rows = rows.slice(0, opts.limit);
        }
        resolve(
          rows.map((r) => {
            if (!opts?.columns) return { ...r };
            const projected: Record<string, unknown> = {};
            for (const [col, include] of Object.entries(opts.columns)) {
              if (include) {
                projected[col] = r[col];
              }
            }
            return projected as Row;
          }),
        );
      });
    });
  }

  const system: Record<string, { list: (opts?: ListOptions) => Promise<Row[]> }> = {};
  for (const name of Object.keys(tables)) {
    system[name] = {
      list: (opts?: ListOptions) => scheduleList(name, opts),
    };
  }

  return {
    db: { system } as never,
    getWaves: () => waves,
    getAllOps: () => waves.flat(),
  };
}

function collectJsxText(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectJsxText).join(" ");
  if (typeof node === "object") {
    const obj = node as { type?: unknown; props?: Record<string, unknown> };
    if (obj.type === PrintSheetLayout) return collectJsxText(PrintSheetLayout(obj.props as never));
    if (obj.type === CardHeader) return collectJsxText(CardHeader(obj.props as never));
    const parts: string[] = [];
    if (obj.props) {
      if (typeof obj.props.value === "string") parts.push(obj.props.value);
      if (typeof obj.props.href === "string") parts.push(obj.props.href);
      if ("children" in obj.props) {
        parts.push(collectJsxText(obj.props.children));
      }
    }
    return parts.join(" ");
  }
  return "";
}

describe("workspace SSR page query concurrency", () => {
  it("WorkspacePioneersPage runs all 5 list queries in 1 concurrent wave", async () => {
    const mock = createWaveTrackingDb();
    await WorkspacePioneersPage({ db: mock.db } as never);

    const waves = mock.getWaves();
    expect(waves).toHaveLength(1);
    expect(waves[0]?.map((op) => op.table)).toEqual([
      "participants",
      "pioneer_profiles",
      "auxiliary_pioneer_applications",
      "pioneer_hour_entries",
      "pioneer_hour_goals",
    ]);
  });

  it("WorkspaceFieldServicePage runs all 3 list queries in 1 concurrent wave", async () => {
    const mock = createWaveTrackingDb();
    await WorkspaceFieldServicePage({ db: mock.db } as never);

    const waves = mock.getWaves();
    expect(waves).toHaveLength(1);
    expect(waves[0]?.map((op) => op.table)).toEqual([
      "field_service_arrangements",
      "field_service_dates",
      "group_visits",
    ]);
  });

  it("WorkspaceTerritoriesPage runs all 3 list queries in 1 concurrent wave", async () => {
    const mock = createWaveTrackingDb();
    await WorkspaceTerritoriesPage({ db: mock.db } as never);

    const waves = mock.getWaves();
    expect(waves).toHaveLength(1);
    expect(waves[0]?.map((op) => op.table)).toEqual([
      "territories",
      "territory_requests",
      "participants",
    ]);
  });

  it("WorkspaceTalksPage runs both list queries in 1 concurrent wave", async () => {
    const mock = createWaveTrackingDb();
    await WorkspaceTalksPage({ db: mock.db } as never);

    const waves = mock.getWaves();
    expect(waves).toHaveLength(1);
    expect(waves[0]?.map((op) => op.table)).toEqual([
      "public_talks",
      "away_talks",
    ]);
  });

  it("WorkspaceHallPage runs all 5 list queries (including hall_rota_links) in 1 concurrent wave", async () => {
    const mock = createWaveTrackingDb();
    await WorkspaceHallPage({ db: mock.db } as never);

    const waves = mock.getWaves();
    expect(waves).toHaveLength(1);
    expect(waves[0]?.map((op) => op.table)).toEqual([
      "hall_bridge_peers",
      "hall_bridge_duties",
      "hall_bridge_cards",
      "hall_bridge_assignments",
      "hall_rota_links",
    ]);
  });

  it("PrintBranchReportPage runs all 5 list queries (including memorial_attendance) in 1 concurrent wave", async () => {
    const mock = createWaveTrackingDb();
    await PrintBranchReportPage({
      db: mock.db,
      search: { year: "2026", month: "4" },
    } as never);

    const waves = mock.getWaves();
    expect(waves).toHaveLength(1);
    expect(waves[0]?.map((op) => op.table)).toEqual([
      "workspace_settings",
      "service_reports",
      "branch_report_submissions",
      "attendance_records",
      "memorial_attendance",
    ]);
  });
});

describe("workspace open-status SQL filtering", () => {
  it("WorkspacePioneersPage filters auxiliary_pioneer_applications by status=open in SQL and shows open rows even with >100 newer closed applications", async () => {
    const closedApps: Row[] = Array.from({ length: 105 }, (_, i) => ({
      id: i + 2,
      applicationUid: `aux_closed_${String(i + 1).padStart(3, "0")}`,
      participantId: 1,
      year: 2026,
      month: 5,
      continuous: false,
      status: "approved",
      createdAt: `2026-06-${String(10 + Math.floor(i / 24)).padStart(2, "0")}T${String(i % 24).padStart(2, "0")}:00:00Z`,
    }));

    const openApp: Row = {
      id: 1,
      applicationUid: "aux_open_oldest_001",
      participantId: 1,
      year: 2026,
      month: 7,
      continuous: true,
      status: "open",
      createdAt: "2026-01-01T00:00:00Z",
    };

    const mock = createWaveTrackingDb({
      participants: [
        { id: 1, participantUid: "part_1", displayName: "Hannah Pioneer", active: true },
      ],
      auxiliary_pioneer_applications: [...closedApps, openApp],
    });

    const tree = await WorkspacePioneersPage({ db: mock.db } as never);
    const appQuery = mock.getAllOps().find((op) => op.table === "auxiliary_pioneer_applications");

    expect(appQuery?.opts).toEqual({
      where: { status: "open" },
      orderBy: { createdAt: "desc" },
      limit: 100,
    });

    const rendered = collectJsxText(tree);
    expect(rendered).toContain("aux_open_oldest_001");
    expect(rendered).toContain("Hannah Pioneer");
    expect(rendered).not.toContain("aux_closed_001");
  });

  it("WorkspaceTerritoriesPage filters territory_requests by status=open in SQL and shows open rows even with >80 newer closed requests", async () => {
    const closedRequests: Row[] = Array.from({ length: 85 }, (_, i) => ({
      id: i + 2,
      requestUid: `treq_closed_${String(i + 1).padStart(3, "0")}`,
      participantId: 1,
      participantName: "Closed Requester",
      territoryUid: "terr_1",
      note: "Historical request",
      status: "approved",
      createdAt: `2026-06-${String(10 + Math.floor(i / 24)).padStart(2, "0")}T${String(i % 24).padStart(2, "0")}:00:00Z`,
    }));

    const openRequest: Row = {
      id: 1,
      requestUid: "treq_open_oldest_001",
      participantId: 2,
      participantName: "Samuel Pending",
      territoryUid: "terr_99",
      note: "Needs residential card",
      status: "open",
      createdAt: "2026-01-01T00:00:00Z",
    };

    const mock = createWaveTrackingDb({
      participants: [
        { id: 2, participantUid: "part_2", displayName: "Samuel Pending", active: true },
      ],
      territory_requests: [...closedRequests, openRequest],
    });

    const tree = await WorkspaceTerritoriesPage({ db: mock.db } as never);
    const reqQuery = mock.getAllOps().find((op) => op.table === "territory_requests");

    expect(reqQuery?.opts).toEqual({
      where: { status: "open" },
      orderBy: { createdAt: "desc" },
      limit: 80,
    });

    const rendered = collectJsxText(tree);
    expect(rendered).toContain("treq_open_oldest_001");
    expect(rendered).toContain("Samuel Pending");
    expect(rendered).not.toContain("treq_closed_001");
  });

  it("WorkspaceNoticesPage filters notices by turnedOffAt isNull in SQL and shows active notices even with >60 newer turned-off notices", async () => {
    const turnedOffNotices: Row[] = Array.from({ length: 65 }, (_, i) => ({
      id: i + 2,
      noticeUid: `notice_off_${String(i + 1).padStart(3, "0")}`,
      title: `Turned Off Notice ${i + 1}`,
      body: "Archived body",
      category: "general",
      isPinned: false,
      isStanding: false,
      audienceType: "all",
      authorName: "Coordinator",
      expiresAt: "2027-12-31 23:59:59",
      turnedOffAt: "2026-06-20T00:00:00Z",
      createdAt: `2026-06-${String(10 + Math.floor(i / 24)).padStart(2, "0")}T${String(i % 24).padStart(2, "0")}:00:00Z`,
    }));

    const activeNotice: Row = {
      id: 1,
      noticeUid: "notice_active_oldest_001",
      title: "Standing Hall Notice",
      body: "Keep aisles clear.",
      category: "general",
      isPinned: false,
      isStanding: true,
      audienceType: "all",
      authorName: "Coordinator",
      expiresAt: "9999-12-31 23:59:59",
      turnedOffAt: null,
      createdAt: "2026-01-01T00:00:00Z",
    };

    const mock = createWaveTrackingDb({
      notices: [...turnedOffNotices, activeNotice],
    });

    const tree = await WorkspaceNoticesPage({ db: mock.db } as never);
    const waves = mock.getWaves();
    expect(waves).toHaveLength(1);
    expect(waves[0]?.map((op) => op.table)).toEqual(["notices", "special_events"]);

    const noticesQuery = mock.getAllOps().find((op) => op.table === "notices");
    expect(noticesQuery?.opts).toEqual({
      where: { turnedOffAt: { isNull: true } },
      orderBy: { createdAt: "desc" },
      limit: 60,
    });

    const rendered = collectJsxText(tree);
    expect(rendered).toContain("Standing Hall Notice");
    expect(rendered).toContain("Keep aisles clear.");
    expect(rendered).not.toContain("Turned Off Notice 1");
  });
});

describe("print page SQL month filters and column projections", () => {
  it("PrintBranchReportPage pushes attendance_records month range to SQL, projects workspace_settings, and renders historical months past 120 newer rows", async () => {
    const newerAttendance: Row[] = Array.from({ length: 130 }, (_, i) => {
      const year = 2025 + Math.floor(i / 60);
      const month = ((Math.floor(i / 5) % 12) + 1);
      const day = (i % 5) * 5 + 1;
      const dateStr = `${String(year)}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      return {
        id: i + 10,
        weekStart: dateStr,
        kind: i % 2 === 0 ? "midweek" : "weekend",
        meetingDate: dateStr,
        attendance: 100,
        inPersonAttendance: 80,
        onlineAttendance: 20,
        skipped: false,
        skipReason: null,
        circuitVisit: false,
      };
    });

    const historicalAttendance: Row = {
      id: 1,
      weekStart: "2023-03-06",
      kind: "weekend",
      meetingDate: "2023-03-12",
      attendance: 147,
      inPersonAttendance: 120,
      onlineAttendance: 27,
      skipped: false,
      skipReason: null,
      circuitVisit: false,
    };

    const mock = createWaveTrackingDb({
      workspace_settings: [
        {
          id: 1,
          singletonKey: "default",
          congregationName: "Westview Congregation",
          privacyNoticeText: "X".repeat(6000),
        },
      ],
      attendance_records: [...newerAttendance, historicalAttendance],
    });

    const tree = await PrintBranchReportPage({
      db: mock.db,
      search: { year: "2023", month: "3" },
    } as never);

    const ops = mock.getAllOps();
    const settingsOp = ops.find((op) => op.table === "workspace_settings");
    const attendanceOp = ops.find((op) => op.table === "attendance_records");

    expect(settingsOp?.opts).toEqual({
      where: { singletonKey: "default" },
      limit: 1,
      columns: { congregationName: true },
    });
    expect(attendanceOp?.opts).toEqual({
      where: { meetingDate: { gte: "2023-03-01", lt: "2023-04-01" } },
      orderBy: { meetingDate: "desc" },
      limit: 40,
    });

    const rendered = collectJsxText(tree);
    expect(rendered).toContain("Westview Congregation");
    expect(rendered).toContain("147");
  });

  it("PrintBranchReportPage handles December year rollover bounds in SQL", async () => {
    const mock = createWaveTrackingDb({
      attendance_records: [
        {
          id: 1,
          weekStart: "2025-12-29",
          kind: "midweek",
          meetingDate: "2025-12-31",
          attendance: 91,
          inPersonAttendance: 71,
          onlineAttendance: 20,
          skipped: false,
          skipReason: null,
          circuitVisit: false,
        },
        {
          id: 2,
          weekStart: "2025-12-29",
          kind: "weekend",
          meetingDate: "2026-01-01",
          attendance: 99,
          inPersonAttendance: 79,
          onlineAttendance: 20,
          skipped: false,
          skipReason: null,
          circuitVisit: false,
        },
      ],
    });

    const tree = await PrintBranchReportPage({
      db: mock.db,
      search: { year: "2025", month: "12" },
    } as never);

    const attendanceOp = mock.getAllOps().find((op) => op.table === "attendance_records");
    expect(attendanceOp?.opts).toEqual({
      where: { meetingDate: { gte: "2025-12-01", lt: "2026-01-01" } },
      orderBy: { meetingDate: "desc" },
      limit: 40,
    });

    const rendered = collectJsxText(tree);
    expect(rendered).toContain("91");
    expect(rendered).not.toContain("99");
  });

  it("PrintSchedulePage filters meeting_weeks by scheduleMonth in SQL, projects participants and settings, and renders months beyond 52 earlier weeks", async () => {
    const earlierWeeks: Row[] = Array.from({ length: 56 }, (_, i) => {
      const year = 2024 + Math.floor(i / 48);
      const month = ((Math.floor(i / 4) % 12) + 1);
      const day = (i % 4) * 7 + 1;
      const ym = `${String(year)}-${String(month).padStart(2, "0")}`;
      const d = `${ym}-${String(day).padStart(2, "0")}`;
      return {
        id: i + 1,
        weekUid: `wk_${String(i + 1)}`,
        weekDate: d,
        bibleReading: `GENESIS ${String(i + 1)}`,
        meetingDate: d,
        weekendDate: d,
        scheduleMonth: ym,
        archived: false,
        cancelled: false,
        circuitVisit: false,
      };
    });

    const targetWeek: Row = {
      id: 100,
      weekUid: "wk_target_2026_08",
      weekDate: "2026-08-03",
      bibleReading: "PSALMS 90-91",
      meetingDate: "2026-08-06",
      weekendDate: "2026-08-09",
      scheduleMonth: "2026-08",
      archived: false,
      cancelled: false,
      circuitVisit: false,
    };

    const mock = createWaveTrackingDb({
      workspace_settings: [
        {
          id: 1,
          singletonKey: "default",
          congregationName: "Harbor Congregation",
          privacyNoticeText: "Y".repeat(6000),
        },
      ],
      meeting_weeks: [...earlierWeeks, targetWeek],
      meeting_parts: [
        {
          id: 200,
          weekId: 100,
          section: "treasures",
          partNumber: 1,
          title: "Opening Treasures Talk",
          duration: 10,
          partType: "talk",
          requiresAssistant: false,
          assignedParticipantId: 5,
          assistantParticipantId: null,
        },
      ],
      participants: [
        {
          id: 5,
          participantUid: "part_5",
          displayName: "Daniel Speaker",
          active: true,
          email: "hidden@example.com",
        },
      ],
    });

    const tree = await PrintSchedulePage({
      db: mock.db,
      search: { month: "2026-08" },
    } as never);

    const ops = mock.getAllOps();
    expect(ops.find((op) => op.table === "workspace_settings")?.opts).toEqual({
      where: { singletonKey: "default" },
      limit: 1,
      columns: { congregationName: true },
    });
    expect(ops.find((op) => op.table === "meeting_weeks")?.opts).toEqual({
      where: { archived: false, scheduleMonth: "2026-08" },
      orderBy: { meetingDate: "asc" },
      limit: 12,
    });
    expect(ops.find((op) => op.table === "participants")?.opts).toEqual({
      where: { active: true },
      orderBy: { displayName: "asc" },
      limit: 500,
      columns: { id: true, participantUid: true, displayName: true },
    });

    const rendered = collectJsxText(tree).replace(/\s+/g, " ");
    expect(rendered).toContain("Harbor Congregation");
    expect(rendered).toContain("Opening Treasures Talk");
    expect(rendered).toContain("Daniel Speaker");
    expect(rendered).toContain("1 week(s)");
  });

  it("PrintSchedulePage falls back to 24 unarchived weeks when month is missing or invalid", async () => {
    const weeks: Row[] = Array.from({ length: 30 }, (_, i) => {
      const month = Math.floor(i / 4) + 1;
      const day = (i % 4) * 7 + 1;
      const ym = `2026-${String(month).padStart(2, "0")}`;
      const d = `${ym}-${String(day).padStart(2, "0")}`;
      return {
        id: i + 1,
        weekUid: `wk_${String(i + 1)}`,
        weekDate: d,
        bibleReading: null,
        meetingDate: d,
        weekendDate: d,
        scheduleMonth: ym,
        archived: false,
        cancelled: false,
        circuitVisit: false,
      };
    });

    const mock = createWaveTrackingDb({ meeting_weeks: weeks });
    const tree = await PrintSchedulePage({
      db: mock.db,
      search: { month: "not-a-month" },
    } as never);

    expect(mock.getAllOps().find((op) => op.table === "meeting_weeks")?.opts).toEqual({
      where: { archived: false },
      orderBy: { meetingDate: "asc" },
      limit: 24,
    });

    const rendered = collectJsxText(tree).replace(/\s+/g, " ");
    expect(rendered).toContain("Congregation");
    expect(rendered).toContain("24 week(s)");
  });

  it("all remaining print pages project congregationName on workspace_settings", async () => {
    const pages = [
      { name: "PrintHallRotaPage", fn: PrintHallRotaPage },
      { name: "PrintPublicTalksPage", fn: PrintPublicTalksPage },
      { name: "PrintFieldServicePage", fn: PrintFieldServicePage },
      { name: "PrintTerritoriesPage", fn: PrintTerritoriesPage },
    ];

    for (const page of pages) {
      const mock = createWaveTrackingDb({
        workspace_settings: [
          {
            id: 1,
            singletonKey: "default",
            congregationName: `${page.name} Hall`,
            privacyNoticeText: "Z".repeat(6000),
          },
        ],
      });

      const tree = await page.fn({ db: mock.db } as never);
      const settingsOp = mock.getAllOps().find((op) => op.table === "workspace_settings");
      expect(settingsOp?.opts).toEqual({
        where: { singletonKey: "default" },
        limit: 1,
        columns: { congregationName: true },
      });
      expect(collectJsxText(tree)).toContain(`${page.name} Hall`);
    }
  });
});

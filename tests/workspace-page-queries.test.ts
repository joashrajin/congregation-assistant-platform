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
import PrintBranchReportPage from "../sp/app/workspace/prints/branch-report/page";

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

function matchesWhere(row: Row, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  for (const [key, condition] of Object.entries(where)) {
    if (condition === undefined) continue;
    if (condition !== null && typeof condition === "object" && !Array.isArray(condition)) {
      const ops = condition as Record<string, unknown>;
      if ("isNull" in ops && ops.isNull === true) {
        if (row[key] !== null && row[key] !== undefined) return false;
        continue;
      }
    }
    if (row[key] !== condition) return false;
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
        resolve(rows.map((r) => ({ ...r })));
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

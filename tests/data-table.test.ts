import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { transformWithOxc } from "vite";
import { describe, expect, it } from "vitest";
import { eventTypeLabel } from "../sp/lib/mobile-special-events";
import { parseStringListJson } from "../sp/lib/mobile-requests";
import { indexParticipantsById, lookupParticipantDisplayName } from "../sp/lib/participant-lookup";
import {
  csvDataUri,
  formatBranchReportPrintExport,
  formatSchedulePrintExport,
  resolveCongregationName,
} from "../sp/lib/print-exports";
import {
  buildPeriodKey,
  computeMonthlyS1Totals,
  monthName,
  nextMonthFirstIso,
  previousMonthPeriod,
} from "../sp/lib/mobile-field-service";

interface VNode {
  tag: string | symbol | ((props: Record<string, unknown>) => unknown);
  props: Record<string, unknown>;
  children: unknown[];
}

const FRAGMENT = Symbol("Fragment");
const VOID_TAGS = new Set(["input", "br", "hr", "img", "meta", "link"]);

function h(
  tag: VNode["tag"],
  props: Record<string, unknown> | null,
  ...children: unknown[]
): VNode {
  return { tag, props: props ?? {}, children };
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderToHtml(node: unknown): string {
  if (node === null || node === undefined || node === false || node === true) return "";
  if (typeof node === "string") return escapeHtml(node);
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map((c) => renderToHtml(c)).join("");
  if (typeof node !== "object" || !("tag" in node)) return "";

  const vnode = node as VNode;
  if (vnode.tag === FRAGMENT) {
    return vnode.children.map((c) => renderToHtml(c)).join("");
  }
  if (typeof vnode.tag === "function") {
    return renderToHtml(vnode.tag({ ...vnode.props, children: vnode.children }));
  }

  const tag = String(vnode.tag);
  const attrs: string[] = [];
  for (const [rawKey, value] of Object.entries(vnode.props)) {
    if (
      rawKey === "children" ||
      rawKey === "key" ||
      rawKey === "style" ||
      value === undefined ||
      value === false ||
      value === null
    ) {
      continue;
    }
    const attrName =
      rawKey === "className"
        ? "class"
        : rawKey === "htmlFor"
          ? "for"
          : rawKey === "tabIndex"
            ? "tabindex"
            : rawKey === "defaultValue"
              ? "value"
              : rawKey === "defaultChecked"
                ? "checked"
                : rawKey;
    if (value === true) {
      attrs.push(attrName);
    } else if (typeof value === "function") {
      attrs.push(`${attrName}="[action]"`);
    } else {
      attrs.push(`${attrName}="${escapeHtml(String(value))}"`);
    }
  }
  if (VOID_TAGS.has(tag)) {
    return `<${tag}${attrs.length > 0 ? ` ${attrs.join(" ")}` : ""}>`;
  }
  const inner = vnode.children.map((c) => renderToHtml(c)).join("");
  return `<${tag}${attrs.length > 0 ? ` ${attrs.join(" ")}` : ""}>${inner}</${tag}>`;
}

async function loadDataTable(): Promise<(props: Record<string, unknown>) => unknown> {
  const fullPath = resolve(process.cwd(), "sp/components/DataTable.tsx");
  const source = readFileSync(fullPath, "utf8");
  const transformed = await transformWithOxc(source, fullPath, {
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .replace("export function DataTable", "function DataTable");

  const factory = new Function("__h", "__Fragment", `${body}\nreturn DataTable;`);
  return factory(h, FRAGMENT) as (props: Record<string, unknown>) => unknown;
}

async function loadPage(
  relativePath: string,
  bindings: Record<string, unknown>,
): Promise<(props: Record<string, unknown>) => Promise<unknown>> {
  const fullPath = resolve(process.cwd(), relativePath);
  const source = readFileSync(fullPath, "utf8");
  const transformed = await transformWithOxc(source, fullPath, {
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .replace(/export\s+const\s+\w+\s*=[\s\S]*?;\n/g, "")
    .replace(/export\s+default\s+(?:async\s+)?function\s+(\w+)/, "async function PageComponent");

  const AppShell = (props: Record<string, unknown>) => h(FRAGMENT, null, props.children);
  const allBindings = { AppShell, ...bindings };
  const names = Object.keys(allBindings);
  const values = Object.values(allBindings);
  const factory = new Function(
    "__h",
    "__Fragment",
    ...names,
    `${body}\nreturn PageComponent;`,
  );
  return factory(h, FRAGMENT, ...values) as (
    props: Record<string, unknown>,
  ) => Promise<unknown>;
}

describe("DataTable component", () => {
  it("renders scrollable region, aria-labelledby, caption, col headers, row headers, and JSX cells", async () => {
    const DataTable = await loadDataTable();
    const html = renderToHtml(
      DataTable({
        id: "demo-table",
        caption: "Demo items",
        columns: [
          { key: "code", header: "Code", isRowHeader: true },
          { key: "name", header: "Name" },
          { key: "action", header: "Action" },
        ],
        rows: [
          {
            key: "r1",
            cells: [
              "M-01",
              "Inspect fire extinguisher",
              h("form", { action: () => {} }, h("button", { type: "submit" }, "Delete")),
            ],
          },
        ],
      }),
    );

    expect(html).toContain(
      '<div class="table-wrap" tabindex="0" role="region" aria-labelledby="demo-table-caption">',
    );
    expect(html).toContain('<caption id="demo-table-caption">Demo items</caption>');
    expect(html).toContain('<th scope="col">Code</th>');
    expect(html).toContain('<th scope="col">Name</th>');
    expect(html).toContain('<th scope="col">Action</th>');
    expect(html).toContain('<th scope="row">M-01</th>');
    expect(html).toContain("<td>Inspect fire extinguisher</td>");
    expect(html).toContain('<button type="submit">Delete</button>');
  });

  it("applies sr-only class when captionHidden is true and derives captionId from caption when id is omitted", async () => {
    const DataTable = await loadDataTable();
    const html = renderToHtml(
      DataTable({
        caption: "Scheduled special events",
        captionHidden: true,
        className: "extra-wrap",
        columns: [{ key: "col1", header: "Column 1" }],
        rows: [{ key: "1", cells: ["Value"] }],
      }),
    );

    expect(html).toContain(
      '<div class="table-wrap extra-wrap" tabindex="0" role="region" aria-labelledby="scheduled-special-events-caption">',
    );
    expect(html).toContain(
      '<caption id="scheduled-special-events-caption" class="sr-only">Scheduled special events</caption>',
    );
  });

  it("renders print variant with print-table-wrap, print-table, and full accessibility attributes", async () => {
    const DataTable = await loadDataTable();
    const html = renderToHtml(
      DataTable({
        id: "sched-print",
        variant: "print",
        caption: "Meeting Schedule",
        captionHidden: true,
        className: "extra-print",
        columns: [
          { key: "week", header: "Week", isRowHeader: true },
          { key: "part", header: "Part" },
        ],
        rows: [
          {
            key: "w-1",
            cells: ["JAN 4-10", "Bible Reading"],
          },
        ],
      }),
    );

    expect(html).toContain(
      '<div class="print-table-wrap extra-print" tabindex="0" role="region" aria-labelledby="sched-print-caption">',
    );
    expect(html).toContain('<table class="print-table">');
    expect(html).toContain(
      '<caption id="sched-print-caption" class="sr-only">Meeting Schedule</caption>',
    );
    expect(html).toContain('<th scope="col">Week</th>');
    expect(html).toContain('<th scope="col">Part</th>');
    expect(html).toContain('<th scope="row">JAN 4-10</th>');
    expect(html).toContain("<td>Bible Reading</td>");
  });

  it("throws when caption is empty or columns array is empty", async () => {
    const DataTable = await loadDataTable();

    expect(() =>
      DataTable({
        caption: "   ",
        columns: [{ key: "a", header: "A" }],
        rows: [],
      }),
    ).toThrow(/caption/i);

    expect(() =>
      DataTable({
        caption: "Valid caption",
        columns: [],
        rows: [],
      }),
    ).toThrow(/column/i);
  });
});

describe("Workspace pages using DataTable", () => {
  const emptyFormState = () => ({ pending: false, error: null, result: null, values: {} });
  const stubLink = (props: Record<string, unknown>) =>
    h("a", { href: props.href, className: props.className }, props.children);
  const stubSubnav = () => h("nav", { className: "subnav-pills" }, "Subnav");
  const stubAction = () => {};

  it("renders notices/page.tsx Special events table through DataTable with preserved Delete form", async () => {
    const DataTable = await loadDataTable();
    const Page = await loadPage("sp/app/workspace/notices/page.tsx", {
      DataTable,
      WorkspaceSubnav: stubSubnav,
      Link: stubLink,
      useFormState: emptyFormState,
      eventTypeLabel,
      createWorkspaceSpecialEvent: stubAction,
      deleteWorkspaceSpecialEvent: stubAction,
      postWorkspaceNotice: stubAction,
      toggleWorkspaceNoticePin: stubAction,
      turnOffWorkspaceNotice: stubAction,
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            notices: { list: async () => [] },
            special_events: {
              list: async () => [
                {
                  eventUid: "ev-1",
                  eventType: "convention",
                  label: "Regional Convention",
                  startDate: "2026-07-10",
                  endDate: "2026-07-12",
                  cancelsMidweek: true,
                  cancelsWeekend: true,
                },
              ],
            },
          },
        },
      }),
    );

    expect(html).toContain(
      '<div class="table-wrap" tabindex="0" role="region" aria-labelledby="special-events-caption">',
    );
    expect(html).toContain(
      '<caption id="special-events-caption" class="sr-only">Scheduled special events</caption>',
    );
    expect(html).toContain('<th scope="col">Dates</th>');
    expect(html).toContain('<th scope="col">Type</th>');
    expect(html).toContain('<th scope="col">Label</th>');
    expect(html).toContain('<th scope="col">Cancellations</th>');
    expect(html).toContain('<th scope="col">Action</th>');
    expect(html).toContain('<th scope="row">2026-07-10 – 2026-07-12</th>');
    expect(html).toContain("<td>Regional Convention</td>");
    expect(html).toContain("<td>Midweek &amp; weekend</td>");
    expect(html).toContain('<input type="hidden" name="eventUid" value="ev-1">');
    expect(html).toContain('<button type="submit" class="btn btn-secondary">Delete</button>');
  });

  it("renders hall/cards/page.tsx Task cards and Recent assignments tables through DataTable", async () => {
    const DataTable = await loadDataTable();
    const Page = await loadPage("sp/app/workspace/hall/cards/page.tsx", {
      DataTable,
      WorkspaceSubnav: stubSubnav,
      Link: stubLink,
      useFormState: emptyFormState,
      createHallMaintenanceAssignment: stubAction,
      createHallMaintenanceCard: stubAction,
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            hall_bridge_cards: {
              list: async () => [
                {
                  bridgeCardId: "card-1",
                  code: "M-01",
                  title: "Roof gutter inspection",
                  category: "roof",
                  frequencyMonths: 6,
                  isHighRisk: true,
                  defaultHolderPeerId: "north",
                },
              ],
            },
            hall_bridge_assignments: {
              list: async () => [
                {
                  bridgeAssignmentId: "asg-1",
                  code: "M-01",
                  scheduledMonth: "2026-08",
                  dueDate: "2026-08-15",
                  holderPeerId: "north",
                  status: "scheduled",
                },
              ],
            },
            hall_bridge_peers: {
              list: async () => [],
            },
          },
        },
      }),
    );

    expect(html).toContain(
      '<div class="table-wrap" tabindex="0" role="region" aria-labelledby="hall-task-cards-caption">',
    );
    expect(html).toContain(
      '<caption id="hall-task-cards-caption" class="sr-only">Maintenance task cards</caption>',
    );
    expect(html).toContain('<th scope="col">Code</th>');
    expect(html).toContain('<th scope="col">Title</th>');
    expect(html).toContain('<th scope="col">Category</th>');
    expect(html).toContain('<th scope="col">Every</th>');
    expect(html).toContain('<th scope="col">Risk</th>');
    expect(html).toContain('<th scope="row">M-01</th>');
    expect(html).toContain("<td>Roof gutter inspection</td>");
    expect(html).toContain("<td>6 mo</td>");
    expect(html).toContain("<td>High</td>");

    expect(html).toContain(
      '<div class="table-wrap" tabindex="0" role="region" aria-labelledby="hall-recent-assignments-caption">',
    );
    expect(html).toContain(
      '<caption id="hall-recent-assignments-caption" class="sr-only">Recent maintenance assignments</caption>',
    );
    expect(html).toContain('<th scope="col">Month</th>');
    expect(html).toContain('<th scope="col">Holder</th>');
    expect(html).toContain('<th scope="col">Status</th>');
    expect(html).toContain('<th scope="row">2026-08</th>');
    expect(html).toContain("<td>north</td>");
    expect(html).toContain("<td>scheduled</td>");
  });

  it("renders care/page.tsx Emergency households table through DataTable", async () => {
    const DataTable = await loadDataTable();
    const Page = await loadPage("sp/app/workspace/care/page.tsx", {
      DataTable,
      WorkspaceSubnav: stubSubnav,
      useFormState: emptyFormState,
      createShepherdingCall: stubAction,
      deleteShepherdingCall: stubAction,
      resolveEmergencyDeletionRequest: stubAction,
      readValidConfiguredKeys: () => ({ dataKey: new Uint8Array(32), tokenKey: new Uint8Array(32) }),
      SHEPHERDING_NOTE_PURPOSE: "shepherding-note",
      decryptProtectedText: () => "",
      parseStringListJson,
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            shepherding_calls: { list: async () => [] },
            emergency_deletion_requests: { list: async () => [] },
            emergency_families: {
              list: async () => [
                {
                  familyUid: "fam-1",
                  householdName: "Smith Household",
                  groupLabel: "Group 1",
                  memberParticipantUidsJson: '["p1","p2"]',
                  recordUpdatedAt: "2026-07-01T10:00:00Z",
                },
              ],
            },
          },
        },
      }),
    );

    expect(html).toContain(
      '<div class="table-wrap" tabindex="0" role="region" aria-labelledby="emergency-households-caption">',
    );
    expect(html).toContain(
      '<caption id="emergency-households-caption" class="sr-only">Emergency households</caption>',
    );
    expect(html).toContain('<th scope="col">Household</th>');
    expect(html).toContain('<th scope="col">Encrypted record</th>');
    expect(html).toContain('<th scope="row">Smith Household</th>');
    expect(html).toContain("<td>Group 1</td>");
    expect(html).toContain("<td>2</td>");
    expect(html).toContain("<td>Stored (encrypted)</td>");
  });

  it("renders field-service/page.tsx Upcoming date overrides table through DataTable", async () => {
    const DataTable = await loadDataTable();
    const Page = await loadPage("sp/app/workspace/field-service/page.tsx", {
      DataTable,
      WorkspaceSubnav: stubSubnav,
      useFormState: emptyFormState,
      createWorkspaceFieldServiceArrangement: stubAction,
      createWorkspaceGroupVisit: stubAction,
      deleteWorkspaceFieldServiceArrangement: stubAction,
      deleteWorkspaceGroupVisit: stubAction,
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            field_service_arrangements: { list: async () => [] },
            field_service_dates: {
              list: async () => [
                {
                  dateUid: "d-1",
                  meetingDate: "2026-08-15",
                  status: "changed",
                  conductorName: "Alex Example",
                  locationOverride: "Kingdom Hall",
                },
              ],
            },
            group_visits: { list: async () => [] },
          },
        },
      }),
    );

    expect(html).toContain(
      '<div class="table-wrap" tabindex="0" role="region" aria-labelledby="upcoming-date-overrides-caption">',
    );
    expect(html).toContain(
      '<caption id="upcoming-date-overrides-caption" class="sr-only">Upcoming date overrides</caption>',
    );
    expect(html).toContain('<th scope="col">Date</th>');
    expect(html).toContain('<th scope="row">2026-08-15</th>');
    expect(html).toContain("<td>Alex Example</td>");
    expect(html).toContain("<td>Kingdom Hall</td>");
  });

  it("renders requests/page.tsx Upcoming away dates table through DataTable with preserved Remove form", async () => {
    const DataTable = await loadDataTable();
    const Page = await loadPage("sp/app/workspace/requests/page.tsx", {
      DataTable,
      WorkspaceSubnav: stubSubnav,
      useFormState: emptyFormState,
      decideNoticeProposal: stubAction,
      markAssignmentNoticeHandled: stubAction,
      removeAwayDate: stubAction,
      indexParticipantsById,
      lookupParticipantDisplayName,
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            notice_proposals: { list: async () => [] },
            assignment_notices: { list: async () => [] },
            away_dates: {
              list: async () => [
                {
                  awayKey: "away-1",
                  participantId: 7,
                  startDate: "2026-09-01",
                  endDate: "2026-09-05",
                  note: "Family travel",
                },
              ],
            },
            participants: {
              list: async () => [
                {
                  id: 7,
                  participantUid: "p-7",
                  displayName: "Jordan Lee",
                },
              ],
            },
          },
        },
      }),
    );

    expect(html).toContain(
      '<div class="table-wrap" tabindex="0" role="region" aria-labelledby="upcoming-away-dates-caption">',
    );
    expect(html).toContain(
      '<caption id="upcoming-away-dates-caption" class="sr-only">Upcoming away dates</caption>',
    );
    expect(html).toContain('<th scope="col">Publisher</th>');
    expect(html).toContain('<th scope="row">Jordan Lee</th>');
    expect(html).toContain("<td>2026-09-01 – 2026-09-05</td>");
    expect(html).toContain('<input type="hidden" name="awayKey" value="away-1">');
    expect(html).toContain('<button type="submit" class="btn btn-secondary">Remove</button>');
  });

  it("renders schedule/import/page.tsx preview table through DataTable print variant with status-pill cell", async () => {
    const DataTable = await loadDataTable();
    const previewAction = () => {};
    const applyAction = () => {};
    const Page = await loadPage("sp/app/workspace/schedule/import/page.tsx", {
      DataTable,
      WorkspaceSubnav: stubSubnav,
      Link: stubLink,
      MAX_IMPORT_PARTS_PER_WEEK: 30,
      MAX_IMPORT_WEEKS: 12,
      previewScheduleImport: previewAction,
      applyScheduleImport: applyAction,
      useFormState: (action: unknown) =>
        action === previewAction
          ? {
              pending: false,
              error: null,
              values: {},
              result: {
                weeksToCreate: 1,
                weeksToUpdate: 0,
                partsToCreate: 4,
                partsToUpdate: 0,
                weeks: [
                  {
                    weekUid: "wk-1",
                    action: "create",
                    weekDate: "JANUARY 4-10",
                    meetingDate: "2027-01-07",
                    weekendDate: "2027-01-10",
                    partCount: 4,
                  },
                ],
              },
            }
          : { pending: false, error: null, result: null, values: {} },
    });

    const html = renderToHtml(await Page({}));

    expect(html).toContain(
      '<div class="print-table-wrap" tabindex="0" role="region" aria-labelledby="schedule-import-preview-caption">',
    );
    expect(html).toContain('<table class="print-table">');
    expect(html).toContain(
      '<caption id="schedule-import-preview-caption" class="sr-only">Schedule import preview</caption>',
    );
    expect(html).toContain('<th scope="col">Action</th>');
    expect(html).toContain('<th scope="col">Week</th>');
    expect(html).toContain('<td><span class="status-pill status-ok">create</span></td>');
    expect(html).toContain('<th scope="row">JANUARY 4-10</th>');
  });

  it("renders printable sheet pages through PrintSheetLayout and DataTable print variant", async () => {
    const DataTable = await loadDataTable();
    const layoutPath = resolve(process.cwd(), "sp/components/PrintSheetLayout.tsx");
    const layoutSource = readFileSync(layoutPath, "utf8");
    const layoutTransformed = await transformWithOxc(layoutSource, layoutPath, {
      jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
    });
    const layoutBody = layoutTransformed.code
      .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, "")
      .replace("export function PrintSheetLayout", "function PrintSheetLayout");
    const PrintSheetLayout = new Function(
      "__h",
      "__Fragment",
      "Link",
      "csvDataUri",
      "DataTable",
      `${layoutBody}\nreturn PrintSheetLayout;`,
    )(h, FRAGMENT, stubLink, csvDataUri, DataTable) as (props: Record<string, unknown>) => unknown;

    const SchedulePage = await loadPage("sp/app/workspace/prints/schedule/page.tsx", {
      PrintSheetLayout,
      Link: stubLink,
      indexParticipantsById,
      formatSchedulePrintExport,
      resolveCongregationName,
    });

    const scheduleHtml = renderToHtml(
      await SchedulePage({
        search: {},
        db: {
          system: {
            workspace_settings: { list: async () => [{ congregationName: "North" }] },
            meeting_weeks: {
              list: async () => [
                {
                  id: 1,
                  weekUid: "w-1",
                  weekDate: "JAN 4-10",
                  bibleReading: "Genesis 1-2",
                  meetingDate: "2027-01-07",
                  weekendDate: "2027-01-10",
                  scheduleMonth: "2027-01",
                  cancelled: false,
                  circuitVisit: false,
                },
              ],
            },
            participants: { list: async () => [] },
            meeting_parts: { list: async () => [] },
          },
        },
      }),
    );

    expect(scheduleHtml).toContain(
      '<div class="print-table-wrap" tabindex="0" role="region" aria-labelledby="sched-caption">',
    );
    expect(scheduleHtml).toContain('<table class="print-table">');
    expect(scheduleHtml).toContain(
      '<caption id="sched-caption" class="sr-only">Meeting Schedule</caption>',
    );
    expect(scheduleHtml).toContain('<th scope="row">JAN 4-10</th>');

    const BranchPage = await loadPage("sp/app/workspace/prints/branch-report/page.tsx", {
      PrintSheetLayout,
      Link: stubLink,
      buildPeriodKey,
      computeMonthlyS1Totals,
      monthName,
      nextMonthFirstIso,
      previousMonthPeriod,
      formatBranchReportPrintExport,
      resolveCongregationName,
    });

    const branchHtml = renderToHtml(
      await BranchPage({
        search: { year: "2026", month: "12" },
        db: {
          system: {
            workspace_settings: { list: async () => [{ congregationName: "North" }] },
            service_reports: { list: async () => [] },
            branch_report_submissions: { list: async () => [] },
            attendance_records: { list: async () => [] },
            memorial_attendance: { list: async () => [] },
          },
        },
      }),
    );

    expect(branchHtml).toContain(
      '<div class="print-table-wrap" tabindex="0" role="region" aria-labelledby="s1-caption">',
    );
    expect(branchHtml).toContain('<table class="print-table">');
    expect(branchHtml).toContain('<th scope="row">Period</th>');
  });
});

describe("sp/app/site.css table and accessibility styles", () => {
  it("defines .sr-only, .table-wrap, .table-wrap:focus-visible, .print-table-wrap:focus-visible, and scoped print-table rules", () => {
    const css = readFileSync(resolve(process.cwd(), "sp/app/site.css"), "utf8");
    expect(css).toContain(".sr-only");
    expect(css).toContain(".table-wrap {");
    expect(css).toContain("overflow-x: auto;");
    expect(css).toContain("max-width: 100%;");
    expect(css).toContain(".table-wrap:focus-visible");
    expect(css).toContain(".print-table-wrap:focus-visible");
    expect(css).toContain("outline: 3px solid var(--focus-ring);");
    expect(css).toContain("outline-offset: 2px;");
    expect(css).toContain("table {");
    expect(css).toContain("caption {");
    expect(css).toContain("thead th {");
    expect(css).toContain(".print-table thead th {");
    expect(css).toContain('.print-table tbody th[scope="row"] {');
    expect(css).not.toMatch(/\.print-table\s+th\s*\{/);
    expect(css).toContain("@media print {");
    expect(css).toContain(".print-table thead {");
  });
});

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      collectSourceFiles(fullPath, out);
    } else if (/\.(tsx|ts|jsx|js)$/.test(entry)) {
      out.push(fullPath);
    }
  }
  return out;
}

describe("DataTable single-source-of-truth guard", () => {
  it("forbids raw <table> markup anywhere under sp/app/ or sp/components/ outside DataTable.tsx", () => {
    const appDir = resolve(process.cwd(), "sp/app");
    const componentsDir = resolve(process.cwd(), "sp/components");
    const files = [...collectSourceFiles(appDir), ...collectSourceFiles(componentsDir)];
    const offenders: string[] = [];

    for (const file of files) {
      const rel = relative(process.cwd(), file);
      if (rel === "sp/components/DataTable.tsx") continue;
      const source = readFileSync(file, "utf8");
      if (/<table[\s>]/i.test(source)) {
        offenders.push(rel);
      }
    }

    expect(offenders).toEqual([]);
  });
});

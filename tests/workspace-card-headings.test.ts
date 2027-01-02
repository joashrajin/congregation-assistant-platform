import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { scopedFieldId } from "../sp/lib/form-fields";
import {
  buildServiceYearAttendance,
  computeMeetingSlotsForMonth,
  currentServiceYearFor,
} from "../sp/lib/mobile-attendance";
import {
  buildBranchReportSummary,
  buildPeriodKey,
  computeMonthlyS1Totals,
  monthName,
  previousMonthPeriod,
  tenthsToHours,
} from "../sp/lib/mobile-field-service";
import { addDaysIso } from "../sp/lib/mobile-hall-duties";
import { parseStringListJson } from "../sp/lib/mobile-requests";
import { eventTypeLabel } from "../sp/lib/mobile-special-events";
import {
  indexParticipantsById,
  lookupParticipantDisplayName,
} from "../sp/lib/participant-lookup";
import {
  MAX_IMPORT_PARTS_PER_WEEK,
  MAX_IMPORT_WEEKS,
} from "../sp/lib/schedule-import";
import {
  getMergedShiftBookedParticipants,
  participantUidKey,
} from "../sp/lib/witnessing-bookings";

interface VNode {
  type: string | symbol | ((props: Record<string, unknown>) => unknown);
  props: Record<string, unknown>;
}

const FRAGMENT = Symbol("Fragment");

function h(
  type: VNode["type"],
  props: Record<string, unknown> | null,
  ...children: unknown[]
): VNode {
  return {
    type,
    props: {
      ...(props ?? {}),
      children: children.length === 1 ? children[0] : children,
    },
  };
}

interface FormStateEntry {
  pending: boolean;
  error: { code: string; message: string; fields: Record<string, string> } | null;
  result: unknown;
  values: Record<string, string>;
}

const formStates = new Map<unknown, FormStateEntry>();
const VOID_TAGS = new Set(["input", "br", "hr", "img", "meta", "link"]);

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderToHtml(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") {
    return "";
  }
  if (typeof node === "string" || typeof node === "number") {
    return escapeHtml(String(node));
  }
  if (Array.isArray(node)) {
    return node.map((child) => renderToHtml(child)).join("");
  }
  const vnode = node as VNode;
  if (vnode.type === FRAGMENT) {
    return renderToHtml(vnode.props.children);
  }
  if (typeof vnode.type === "function") {
    return renderToHtml(vnode.type(vnode.props));
  }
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
        : rawKey === "htmlFor"
          ? "for"
          : rawKey === "defaultValue"
            ? "value"
            : rawKey === "defaultChecked"
              ? "checked"
              : rawKey;
    if (key === "style") continue;
    if (rawVal === true) {
      attrs += ` ${key}`;
    } else if (typeof rawVal === "object") {
      attrs += ` ${key}="${escapeHtml(String((rawVal as { __action?: string }).__action ?? ""))}"`;
    } else {
      attrs += ` ${key}="${escapeHtml(String(rawVal))}"`;
    }
  }
  if (VOID_TAGS.has(tag)) {
    return `<${tag}${attrs} />`;
  }
  return `<${tag}${attrs}>${renderToHtml(vnode.props.children)}</${tag}>`;
}

function extractHeadingLevels(html: string): number[] {
  return Array.from(html.matchAll(/<h([1-6])\b/g)).map((m) => Number(m[1]));
}

function assertValidHeadingOutline(html: string): void {
  const levels = extractHeadingLevels(html);
  expect(levels.length).toBeGreaterThan(0);
  expect(levels[0]).toBe(1);
  for (let i = 1; i < levels.length; i += 1) {
    const prev = levels[i - 1]!;
    const curr = levels[i]!;
    expect(curr).toBeLessThanOrEqual(prev + 1);
  }
}

function assertNoStrongInCardHeaders(html: string): void {
  const headerBlocks = Array.from(
    html.matchAll(/<div class="card-header">([\s\S]*?)<\/div>\s*(?:<p|<div|<form|<\/article|<\/form)/g),
  );
  expect(headerBlocks.length).toBeGreaterThan(0);
  for (const match of headerBlocks) {
    expect(match[1]).not.toContain("<strong");
  }
}

type ComponentFn = (props: Record<string, unknown>) => unknown;

async function loadComponent(relPath: string, exportName: string): Promise<ComponentFn> {
  const filePath = resolve(process.cwd(), relPath);
  const source = readFileSync(filePath, "utf8");
  const transformed = await transformWithOxc(source, filePath, {
    lang: "tsx",
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(new RegExp(`export\\s+function\\s+${exportName}`), `function ${exportName}`);

  const factory = new Function("__h", "__Fragment", `${body}\nreturn ${exportName};`);
  return factory(h, FRAGMENT) as ComponentFn;
}

const AppShell = (props: Record<string, unknown>) => h(FRAGMENT, null, props.children);
const Link = (props: Record<string, unknown>) => h("a", props, props.children);
const WorkspaceSubnav = (props: Record<string, unknown>) =>
  h("nav", { className: "subnav-pills", "data-active": props.active });
const useFormState = (action: unknown): FormStateEntry =>
  formStates.get(action) ?? { pending: false, error: null, result: null, values: {} };
const stubAction = (name: string) => ({ __action: name });

async function loadPage(
  relPath: string,
  fnName: string,
  bindings: Record<string, unknown>,
): Promise<(props: Record<string, unknown>) => unknown | Promise<unknown>> {
  const filePath = resolve(process.cwd(), relPath);
  const source = readFileSync(filePath, "utf8");
  const transformed = await transformWithOxc(source, filePath, {
    lang: "tsx",
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+const\s+/g, "const ")
    .replace(
      new RegExp(`export\\s+default\\s+(async\\s+)?function\\s+${fnName}`),
      `$1function ${fnName}`,
    );

  const allBindings: Record<string, unknown> = {
    __h: h,
    __Fragment: FRAGMENT,
    AppShell,
    Link,
    WorkspaceSubnav,
    useFormState,
    ...bindings,
  };
  const keys = Object.keys(allBindings);
  const values = keys.map((k) => allBindings[k]);
  const factory = new Function(...keys, `${body}\nreturn ${fnName};`);
  return factory(...values) as (props: Record<string, unknown>) => unknown | Promise<unknown>;
}

describe("CardHeader component", () => {
  let CardHeader: ComponentFn;

  beforeAll(async () => {
    CardHeader = await loadComponent("sp/components/CardHeader.tsx", "CardHeader");
  });

  it("renders h3 by default inside .card-header with badges, subtitle, and actions outside the heading", () => {
    const html = renderToHtml(
      CardHeader({
        title: "2026-07-04 · Midweek",
        badges: h("span", { className: "status-pill status-ok" }, "Total: 76"),
        subtitle: "Elders: Alex & Jordan",
        actions: h("button", { type: "submit" }, "Delete"),
      }),
    );

    expect(html).toContain('<div class="card-header">');
    expect(html).toContain("<h3>2026-07-04 · Midweek</h3>");
    expect(html).not.toContain("<strong");
    expect(html).not.toMatch(/<h3[^>]*>[\s\S]*status-pill[\s\S]*<\/h3>/);
    expect(html).not.toMatch(/<h3[^>]*>[\s\S]*<button[\s\S]*<\/h3>/);
    expect(html).toContain('<span class="status-pill status-ok">Total: 76</span>');
    expect(html).toContain('<p class="eyebrow-note card-header-subtitle">Elders: Alex &amp; Jordan</p>');
    expect(html).toContain('<button type="submit">Delete</button>');
  });

  it("supports headingLevel={2} and headingLevel={4}", () => {
    const h2Html = renderToHtml(CardHeader({ title: "Level two", headingLevel: 2 }));
    const h4Html = renderToHtml(CardHeader({ title: "Level four", headingLevel: 4 }));

    expect(h2Html).toContain("<h2>Level two</h2>");
    expect(h2Html).not.toContain("<h3");
    expect(h4Html).toContain("<h4>Level four</h4>");
    expect(h4Html).not.toContain("<h3");
  });
});

describe("Workspace card headings and outline across all 13 routes", () => {
  let CardHeader: ComponentFn;
  let StatusResultCard: ComponentFn;
  let DataTable: ComponentFn;

  beforeAll(async () => {
    CardHeader = await loadComponent("sp/components/CardHeader.tsx", "CardHeader");
    StatusResultCard = await loadComponent("sp/components/StatusResultCard.tsx", "StatusResultCard");
    DataTable = await loadComponent("sp/components/DataTable.tsx", "DataTable");
  });

  beforeEach(() => {
    formStates.clear();
  });

  it("/workspace/care renders h3 card headers inside article.card with valid outline", async () => {
    const Page = await loadPage("sp/app/workspace/care/page.tsx", "WorkspaceCarePage", {
      CardHeader,
      createShepherdingCall: stubAction("createShepherdingCall"),
      deleteShepherdingCall: stubAction("deleteShepherdingCall"),
      setShepherdingCallPerson: stubAction("setShepherdingCallPerson"),
      resolveEmergencyDeletionRequest: stubAction("resolveEmergencyDeletionRequest"),
      readValidConfiguredKeys: () => null,
      SHEPHERDING_NOTE_PURPOSE: "shepherding_note",
      decryptProtectedText: () => ({ ok: false }),
      parseStringListJson,
      indexParticipantsById,
      lookupParticipantDisplayName,
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            shepherding_calls: {
              list: vi.fn(async (opts?: { where?: { participantId?: { isNull?: boolean } } }) => {
                if (opts?.where?.participantId?.isNull) {
                  return [];
                }
                return [
                  {
                    callUid: "call-1",
                    participantId: 1,
                    scheduledDate: "2026-07-05",
                    status: "planned",
                    groupLabel: "Group 1",
                    elderOneName: "Alex",
                    elderTwoName: "Jordan",
                    skipReason: "",
                    notesEncrypted: "",
                  },
                ];
              }),
            },
            participants: {
              list: vi.fn(async () => [
                {
                  id: 1,
                  participantUid: "part-1",
                  displayName: "Pat Publisher",
                  active: true,
                },
              ]),
            },
            emergency_families: { list: vi.fn(async () => []) },
            emergency_deletion_requests: {
              list: vi.fn(async () => [
                {
                  requestUid: "req-1",
                  status: "open",
                  requestedByName: "Sam",
                  familyUid: "fam-1",
                  reason: "Moved congregation",
                },
              ]),
            },
          },
        },
        user: null,
      }),
    );

    assertValidHeadingOutline(html);
    assertNoStrongInCardHeaders(html);
    expect(html).toContain('<article class="card">');
    expect(html).toContain("<h3>2026-07-05</h3>");
    expect(html).toContain("Visit to Pat Publisher");
    expect(html).toContain("<h3>Request req-1</h3>");
  });

  it("/workspace/field-service renders h3 card headers inside article.card with valid outline", async () => {
    const Page = await loadPage("sp/app/workspace/field-service/page.tsx", "WorkspaceFieldServicePage", {
      CardHeader,
      createWorkspaceFieldServiceArrangement: stubAction("createWorkspaceFieldServiceArrangement"),
      createWorkspaceGroupVisit: stubAction("createWorkspaceGroupVisit"),
      deleteWorkspaceFieldServiceArrangement: stubAction("deleteWorkspaceFieldServiceArrangement"),
      deleteWorkspaceGroupVisit: stubAction("deleteWorkspaceGroupVisit"),
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            field_service_arrangements: {
              list: vi.fn(async () => [
                {
                  arrangementUid: "arr-1",
                  weekday: 6,
                  startTime: "09:30",
                  meetingType: "weekend",
                  groupLabel: "Group 1",
                  locationLabel: "Kingdom Hall",
                  locationNotes: "Side entrance",
                },
              ]),
            },
            field_service_dates: { list: vi.fn(async () => []) },
            group_visits: {
              list: vi.fn(async () => [
                {
                  visitUid: "visit-1",
                  visitDate: "2026-08-01",
                  endDate: "2026-08-02",
                  groupLabel: "Group 1",
                  status: "scheduled",
                  overseerName: "Brother Lee",
                  notes: "Bring territory maps",
                },
              ]),
            },
          },
        },
        user: null,
      }),
    );

    assertValidHeadingOutline(html);
    assertNoStrongInCardHeaders(html);
    expect(html).toContain('<article class="card">');
    expect(html).toContain("<h3>Saturday 09:30</h3>");
    expect(html).toContain("<h3>2026-08-01 – 2026-08-02</h3>");
  });

  it("/workspace/requests renders h3 card headers inside article.card with valid outline", async () => {
    const Page = await loadPage("sp/app/workspace/requests/page.tsx", "WorkspaceRequestsPage", {
      CardHeader,
      decideNoticeProposal: stubAction("decideNoticeProposal"),
      markAssignmentNoticeHandled: stubAction("markAssignmentNoticeHandled"),
      removeAwayDate: stubAction("removeAwayDate"),
      indexParticipantsById,
      lookupParticipantDisplayName,
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            notice_proposals: {
              list: vi.fn(async () => [
                {
                  proposalUid: "prop-1",
                  title: "Hall maintenance Saturday",
                  category: "general",
                  audienceType: "all",
                  authorName: "Taylor",
                  body: "Please arrive at 9 AM.",
                },
              ]),
            },
            assignment_notices: {
              list: vi.fn(async () => [
                {
                  noticeUid: "not-1",
                  participantName: "Morgan",
                  kind: "unable",
                  date: "2026-07-09",
                  target: "Midweek",
                  part: "Bible Reading",
                  reason: "Travelling",
                },
              ]),
            },
            away_dates: { list: vi.fn(async () => []) },
            participants: { list: vi.fn(async () => []) },
          },
        },
        user: null,
      }),
    );

    assertValidHeadingOutline(html);
    assertNoStrongInCardHeaders(html);
    expect(html).toContain('<article class="card">');
    expect(html).toContain("<h3>Hall maintenance Saturday</h3>");
    expect(html).toContain("<h3>Morgan</h3>");
  });

  it("/workspace/attendance renders h3 card headers inside form.card with valid outline", async () => {
    const Page = await loadPage("sp/app/workspace/attendance/page.tsx", "WorkspaceAttendancePage", {
      CardHeader,
      scopedFieldId,
      f: { text: () => ({ optional: () => ({}) }) },
      buildServiceYearAttendance,
      computeMeetingSlotsForMonth,
      currentServiceYearFor,
      addDaysIso,
      saveWorkspaceAttendance: stubAction("saveWorkspaceAttendance"),
      saveWorkspaceMemorial: stubAction("saveWorkspaceMemorial"),
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            workspace_settings: {
              list: vi.fn(async () => [{ midweekMeetingDay: "thursday", weekendMeetingDay: "sunday" }]),
            },
            special_events: { list: vi.fn(async () => []) },
            attendance_records: { list: vi.fn(async () => []) },
            memorial_attendance: { list: vi.fn(async () => []) },
          },
        },
        search: { year: "2026", month: "4" },
        user: null,
      }),
    );

    assertValidHeadingOutline(html);
    assertNoStrongInCardHeaders(html);
    expect(html).toContain('<form class="card" action="saveWorkspaceAttendance">');
    expect(html).toContain("<h3>2026-04-02 · Midweek</h3>");
    expect(html).toContain("<h3>2026-04-05 · Weekend</h3>");
  });

  it("/workspace/reports renders h3 card headers inside form.card with valid outline", async () => {
    const Page = await loadPage("sp/app/workspace/reports/page.tsx", "WorkspaceReportsPage", {
      CardHeader,
      f: { text: () => ({ optional: () => ({}) }) },
      scopedFieldId,
      buildBranchReportSummary,
      buildPeriodKey,
      computeMonthlyS1Totals,
      monthName,
      previousMonthPeriod,
      tenthsToHours,
      markBranchReportSent: stubAction("markBranchReportSent"),
      saveWorkspaceServiceReport: stubAction("saveWorkspaceServiceReport"),
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            participants: {
              list: vi.fn(async () => [
                { participantUid: "pub-1", displayName: "Alice Example", groupLabel: "Group 1", active: true },
              ]),
            },
            service_reports: { list: vi.fn(async () => []) },
            branch_report_submissions: { list: vi.fn(async () => []) },
          },
        },
        search: { year: "2026", month: "3" },
        user: null,
      }),
    );

    assertValidHeadingOutline(html);
    assertNoStrongInCardHeaders(html);
    expect(html).toContain('<form class="card" action="saveWorkspaceServiceReport">');
    expect(html).toContain("<h3>Alice Example · Group 1</h3>");
  });

  it("/workspace/notices renders h3 card headers inside article.card with valid outline", async () => {
    const Page = await loadPage("sp/app/workspace/notices/page.tsx", "WorkspaceNoticesPage", {
      CardHeader,
      DataTable,
      eventTypeLabel,
      createWorkspaceSpecialEvent: stubAction("createWorkspaceSpecialEvent"),
      deleteWorkspaceSpecialEvent: stubAction("deleteWorkspaceSpecialEvent"),
      postWorkspaceNotice: stubAction("postWorkspaceNotice"),
      toggleWorkspaceNoticePin: stubAction("toggleWorkspaceNoticePin"),
      turnOffWorkspaceNotice: stubAction("turnOffWorkspaceNotice"),
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            notices: {
              list: vi.fn(async () => [
                {
                  noticeUid: "notice-1",
                  title: "Circuit Assembly Reminder",
                  category: "general",
                  audienceType: "all",
                  isPinned: true,
                  isStanding: false,
                  body: "Doors open at 8:30 AM.",
                  authorName: "Coordinator",
                  expiresAt: "2026-09-01T00:00:00Z",
                  turnedOffAt: null,
                },
              ]),
            },
            special_events: { list: vi.fn(async () => []) },
          },
        },
        user: null,
      }),
    );

    assertValidHeadingOutline(html);
    assertNoStrongInCardHeaders(html);
    expect(html).toContain('<article class="card">');
    expect(html).toContain("<h3>Circuit Assembly Reminder</h3>");
  });

  it("/workspace/pioneers renders h3 card headers inside article.card with valid outline", async () => {
    const Page = await loadPage("sp/app/workspace/pioneers/page.tsx", "WorkspacePioneersPage", {
      CardHeader,
      decideWorkspaceAuxiliaryApplication: stubAction("decideWorkspaceAuxiliaryApplication"),
      setWorkspacePioneerStatus: stubAction("setWorkspacePioneerStatus"),
      indexParticipantsById,
      lookupParticipantDisplayName,
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            participants: {
              list: vi.fn(async () => [
                { id: 1, participantUid: "p-1", displayName: "Hannah Pioneer", active: true },
              ]),
            },
            pioneer_profiles: {
              list: vi.fn(async () => [{ participantId: 1, status: "regular" }]),
            },
            auxiliary_pioneer_applications: {
              list: vi.fn(async () => [
                {
                  applicationUid: "app-1",
                  participantId: 1,
                  year: 2026,
                  month: 4,
                  continuous: false,
                  status: "open",
                },
              ]),
            },
            pioneer_hour_entries: { list: vi.fn(async () => []) },
            pioneer_hour_goals: { list: vi.fn(async () => []) },
          },
        },
        user: null,
      }),
    );

    assertValidHeadingOutline(html);
    assertNoStrongInCardHeaders(html);
    expect(html).toContain('<article class="card">');
    expect(html.match(/<h3>Hannah Pioneer<\/h3>/g)).toHaveLength(2);
  });

  it("/workspace/talks renders h3 card headers inside article.card with valid outline", async () => {
    const Page = await loadPage("sp/app/workspace/talks/page.tsx", "WorkspaceTalksPage", {
      CardHeader,
      createWorkspaceAwayTalk: stubAction("createWorkspaceAwayTalk"),
      createWorkspacePublicTalk: stubAction("createWorkspacePublicTalk"),
      deleteWorkspaceAwayTalk: stubAction("deleteWorkspaceAwayTalk"),
      deleteWorkspacePublicTalk: stubAction("deleteWorkspacePublicTalk"),
      toggleWorkspacePublicTalkDraft: stubAction("toggleWorkspacePublicTalkDraft"),
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            public_talks: {
              list: vi.fn(async () => [
                {
                  talkUid: "talk-1",
                  talkDate: "2026-07-12",
                  isDraft: false,
                  outlineNumber: 42,
                  title: "How Love Conquers Hatred",
                  speakerName: "Brother Evans",
                  speakerCongregation: "Eastside",
                  songNumber: 105,
                  chairmanName: "Brother Kim",
                  watchtowerReaderName: "",
                  hospitalityGroup: "Group 2",
                },
              ]),
            },
            away_talks: {
              list: vi.fn(async () => [
                {
                  awayTalkUid: "away-1",
                  talkDate: "2026-07-19",
                  speakerName: "Brother Patel",
                  hostCongregation: "Northview",
                  outlineNumber: 17,
                  title: "Glorifying God",
                },
              ]),
            },
          },
        },
        user: null,
      }),
    );

    assertValidHeadingOutline(html);
    assertNoStrongInCardHeaders(html);
    expect(html).toContain('<article class="card">');
    expect(html).toContain("<h3>2026-07-12</h3>");
    expect(html).toContain("<h3>2026-07-19 · Brother Patel</h3>");
  });

  it("/workspace/territories renders h3 card headers inside article.card with valid outline", async () => {
    const Page = await loadPage("sp/app/workspace/territories/page.tsx", "WorkspaceTerritoriesPage", {
      CardHeader,
      decideWorkspaceTerritoryRequest: stubAction("decideWorkspaceTerritoryRequest"),
      issueWorkspaceTerritory: stubAction("issueWorkspaceTerritory"),
      returnWorkspaceTerritory: stubAction("returnWorkspaceTerritory"),
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            territories: {
              list: vi.fn(async () => [
                {
                  territoryUid: "terr-1",
                  code: "T-04",
                  label: "Oak Avenue",
                  category: "residential",
                  assigneeName: "Jordan",
                  checkedOutDate: "2026-06-01",
                  dueDate: "2026-09-01",
                  lastWorkedDate: null,
                },
              ]),
            },
            territory_requests: {
              list: vi.fn(async () => [
                {
                  requestUid: "treq-1",
                  participantName: "Sam",
                  territoryUid: "terr-1",
                  note: "Near home",
                },
              ]),
            },
            participants: { list: vi.fn(async () => []) },
          },
        },
        user: null,
      }),
    );

    assertValidHeadingOutline(html);
    assertNoStrongInCardHeaders(html);
    expect(html).toContain('<article class="card">');
    expect(html).toContain("<h3>Sam</h3>");
    expect(html).toContain("<h3>T-04 — Oak Avenue</h3>");
  });

  it("/workspace/witnessing renders h3 card headers inside article.card with valid outline", async () => {
    const Page = await loadPage("sp/app/workspace/witnessing/page.tsx", "WorkspaceWitnessingPage", {
      CardHeader,
      cancelWitnessingBooking: stubAction("cancelWitnessingBooking"),
      createWitnessingShift: stubAction("createWitnessingShift"),
      deleteWitnessingShift: stubAction("deleteWitnessingShift"),
      getMergedShiftBookedParticipants,
      loadWitnessingBookingsByShift: vi.fn(async () => ({})),
      participantUidKey,
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            public_witnessing_shifts: {
              list: vi.fn(async () => [
                {
                  shiftUid: "shift-1",
                  shiftDate: "2026-07-18",
                  startTime: "09:00",
                  endTime: "11:00",
                  locationLabel: "Library Plaza",
                  capacity: 2,
                  bookedJson: JSON.stringify(["part-1"]),
                  active: true,
                },
              ]),
            },
            participants: {
              list: vi.fn(async () => [{ participantUid: "part-1", displayName: "Publisher One" }]),
            },
          },
        },
        user: null,
      }),
    );

    assertValidHeadingOutline(html);
    assertNoStrongInCardHeaders(html);
    expect(html).toContain('<article class="card">');
    expect(html).toContain("<h3>Library Plaza</h3>");
  });

  it("/workspace/hall renders h3 card headers inside article.card for all four entity sections", async () => {
    const Page = await loadPage("sp/app/workspace/hall/page.tsx", "WorkspaceHallPage", {
      CardHeader,
      StatusResultCard,
      assignHallDutyLocalGroup: stubAction("assignHallDutyLocalGroup"),
      createHallBridgePairingCode: stubAction("createHallBridgePairingCode"),
      createOrRotateHallRotaLink: stubAction("createOrRotateHallRotaLink"),
      disableHallRotaLink: stubAction("disableHallRotaLink"),
      joinHallBridge: stubAction("joinHallBridge"),
      reassignHallBridgeHolder: stubAction("reassignHallBridgeHolder"),
      revokeHallBridgePeer: stubAction("revokeHallBridgePeer"),
      syncHallBridgeNow: stubAction("syncHallBridgeNow"),
      syncHallRotaLink: stubAction("syncHallRotaLink"),
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            hall_bridge_peers: {
              list: vi.fn(async () => [
                {
                  id: 1,
                  peerId: "riverside",
                  displayName: "Riverside Congregation",
                  role: "host",
                  platform: "spacefast",
                  hallName: "Riverside Kingdom Hall",
                  lastSyncAt: "2026-06-15T12:00:00Z",
                  revokedAt: null,
                },
              ]),
            },
            hall_bridge_duties: {
              list: vi.fn(async () => [
                {
                  id: 2,
                  hallUid: "hall-1",
                  dutyKey: "2026-07-06:cleaning",
                  weekStart: "2026-07-06",
                  duty: "cleaning",
                  holderPeerId: "riverside",
                  localGroupLabel: "Group 1",
                  rowVersion: 1,
                },
              ]),
            },
            hall_bridge_cards: {
              list: vi.fn(async () => [
                {
                  id: 3,
                  bridgeCardId: "card-1",
                  code: "M-01",
                  title: "Roof gutter check",
                  defaultHolderPeerId: "riverside",
                  rowVersion: 2,
                  isHighRisk: true,
                },
              ]),
            },
            hall_bridge_assignments: {
              list: vi.fn(async () => [
                {
                  id: 4,
                  bridgeAssignmentId: "assign-1",
                  code: "M-01",
                  scheduledMonth: "2026-07",
                  holderPeerId: "riverside",
                  previousHolderPeerId: null,
                  rowVersion: 1,
                  status: "scheduled",
                },
              ]),
            },
            hall_rota_links: { list: vi.fn(async () => []) },
          },
        },
        user: null,
      }),
    );

    assertValidHeadingOutline(html);
    assertNoStrongInCardHeaders(html);
    expect(html).toContain('<article class="card">');
    expect(html).toContain("<h3>Riverside Congregation</h3>");
    expect(html).toContain("<h3>2026-07-06 · cleaning</h3>");
    expect(html).toContain("<h3>M-01 — Roof gutter check</h3>");
    expect(html).toContain("<h3>M-01 · 2026-07</h3>");
  });

  it("/workspace/prints renders h1 followed by h2 sheet links with no skipped levels", async () => {
    const Page = await loadPage("sp/app/workspace/prints/page.tsx", "WorkspacePrintsIndexPage", {});
    const html = renderToHtml(Page({ user: null }));

    assertValidHeadingOutline(html);
    expect(html).toContain("<h1>Printable sheets</h1>");
    expect(html).toContain('<h2><a href="/workspace/prints/schedule">Meeting schedule</a></h2>');
    expect(html).toContain(
      '<h2><a href="/workspace/prints/territories">Territory record sheet</a></h2>',
    );
    expect(html).not.toContain("<h3");
  });

  it("/workspace/schedule/import renders dry-run preview with StatusResultCard at h2 with no skipped levels", async () => {
    const mockPreviewScheduleImport = stubAction("previewScheduleImport");
    const mockApplyScheduleImport = stubAction("applyScheduleImport");

    formStates.set(mockPreviewScheduleImport, {
      pending: false,
      error: null,
      result: {
        weeksToCreate: 2,
        weeksToUpdate: 1,
        partsToCreate: 12,
        partsToUpdate: 3,
        weeks: [
          {
            weekUid: "w-1",
            action: "create",
            weekDate: "JANUARY 4-10",
            meetingDate: "2027-01-07",
            weekendDate: "2027-01-10",
            partCount: 6,
          },
        ],
      },
      values: {},
    });

    const Page = await loadPage(
      "sp/app/workspace/schedule/import/page.tsx",
      "WorkspaceScheduleImportPage",
      {
        StatusResultCard,
        MAX_IMPORT_PARTS_PER_WEEK,
        MAX_IMPORT_WEEKS,
        previewScheduleImport: mockPreviewScheduleImport,
        applyScheduleImport: mockApplyScheduleImport,
      },
    );

    const html = renderToHtml(Page({ user: null }));

    assertValidHeadingOutline(html);
    expect(html).not.toMatch(/<section[^>]*class="card card-highlight"[^>]*role="status"/);
    expect(html).toContain(
      '<section class="card card-highlight" aria-labelledby="schedule-import-preview-heading">',
    );
    expect(html).toContain('<h2 id="schedule-import-preview-heading">Dry-run preview</h2>');
    expect(html).toContain(
      '<p role="status">No database changes were made. Review the counts below, then apply the import.</p>',
    );
    expect(html).toContain("<h2>1. Preview schedule JSON (dry run)</h2>");
    expect(html).toContain("<h2>2. Apply schedule import</h2>");
    expect(html).not.toContain("<h3");
  });
});

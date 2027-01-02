import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  indexParticipantsById,
  lookupParticipantDisplayName,
} from "../sp/lib/participant-lookup";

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

const mockAddMeetingPart = { __action: "addMeetingPart" };
const mockAssignMeetingPart = { __action: "assignMeetingPart" };
const mockCreateMeetingWeek = { __action: "createMeetingWeek" };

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

interface SchedulePageModule {
  default: (props: Record<string, unknown>) => Promise<unknown>;
  search: Record<string, unknown>;
}

async function loadSchedulePageModule(): Promise<SchedulePageModule> {
  const filePath = resolve(process.cwd(), "sp/app/workspace/schedule/page.tsx");
  const source = readFileSync(filePath, "utf8");
  const transformed = await transformWithOxc(source, filePath, {
    lang: "tsx",
    jsx: {
      runtime: "classic",
      pragma: "__h",
      pragmaFrag: "__Fragment",
    },
  });

  // Strip top-level imports (provided as injected test bindings) and collect exports.
  const body = transformed.code
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+const\s+/g, "const ")
    .replace(/export\s+default\s+async\s+function\s+WorkspaceSchedulePage/, "async function WorkspaceSchedulePage");

  const factory = new Function(
    "__h",
    "__Fragment",
    "AppShell",
    "f",
    "Link",
    "useFormState",
    "indexParticipantsById",
    "lookupParticipantDisplayName",
    "addMeetingPart",
    "assignMeetingPart",
    "createMeetingWeek",
    "WorkspaceSubnav",
    `${body}\nreturn { default: WorkspaceSchedulePage, search };`,
  );

  const f = {
    text: () => ({
      optional: () => ({ kind: "text", optional: true }),
    }),
  };
  const AppShell = (props: Record<string, unknown>) => h(FRAGMENT, null, props.children);
  const Link = (props: Record<string, unknown>) => h("a", props, props.children);
  const WorkspaceSubnav = (props: Record<string, unknown>) =>
    h("nav", { className: "subnav-pills", "data-active": props.active });
  const useFormState = (action: unknown): FormStateEntry =>
    formStates.get(action) ?? { pending: false, error: null, result: null, values: {} };

  return factory(
    h,
    FRAGMENT,
    AppShell,
    f,
    Link,
    useFormState,
    indexParticipantsById,
    lookupParticipantDisplayName,
    mockAddMeetingPart,
    mockAssignMeetingPart,
    mockCreateMeetingWeek,
    WorkspaceSubnav,
  ) as SchedulePageModule;
}

interface MockWeek {
  id: number;
  weekUid: string;
  weekDate: string;
  bibleReading: string | null;
  meetingDate: string;
  weekendDate: string;
}

interface MockPart {
  id: number;
  partUid: string;
  weekId: number;
  section: "treasures" | "ministry" | "living" | "weekend";
  partNumber: number;
  title: string;
  duration: number | null;
  partType: string;
  requiresAssistant: boolean;
  assignedParticipantId: number | null;
  assistantParticipantId: number | null;
}

interface MockParticipant {
  id: number;
  displayName: string;
  active: boolean;
}

function createMockDb(data: {
  weeks: MockWeek[];
  parts: MockPart[];
  participants: MockParticipant[];
}) {
  const weeksListCalls: unknown[] = [];
  const partsListCalls: unknown[] = [];
  const db = {
    meeting_weeks: {
      list: vi.fn(async (opts?: unknown) => {
        weeksListCalls.push(opts);
        return data.weeks;
      }),
    },
    meeting_parts: {
      list: vi.fn(
        async (opts?: {
          where?: { weekId?: number };
          orderBy?: { partNumber?: string };
          limit?: number;
        }) => {
          partsListCalls.push(opts);
          const filtered =
            opts?.where?.weekId !== undefined
              ? data.parts.filter((pt) => pt.weekId === opts.where!.weekId)
              : data.parts;
          return [...filtered].sort((a, b) => a.partNumber - b.partNumber);
        },
      ),
    },
    participants: {
      list: vi.fn(async () => data.participants.filter((p) => p.active)),
    },
  };
  return { db, weeksListCalls, partsListCalls };
}

describe("WorkspaceSchedulePage SSR", () => {
  let WorkspaceSchedulePage: SchedulePageModule["default"];
  let scheduleSearch: SchedulePageModule["search"];

  beforeAll(async () => {
    const mod = await loadSchedulePageModule();
    WorkspaceSchedulePage = mod.default;
    scheduleSearch = mod.search;
  });

  beforeEach(() => {
    formStates.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("exports optional week and part search query schema", () => {
    expect(scheduleSearch).toHaveProperty("week");
    expect(scheduleSearch).toHaveProperty("part");
  });

  it("defaults to the first week on or after today, filters archived weeks, and queries only its parts", async () => {
    const weeks: MockWeek[] = [
      { id: 1, weekUid: "w1", weekDate: "JUNE 1", bibleReading: "Genesis 1", meetingDate: "2026-06-03", weekendDate: "2026-06-07" },
      { id: 2, weekUid: "w2", weekDate: "JUNE 15", bibleReading: "Genesis 2", meetingDate: "2026-06-15", weekendDate: "2026-06-21" },
      { id: 3, weekUid: "w3", weekDate: "JUNE 22", bibleReading: "Genesis 3", meetingDate: "2026-06-24", weekendDate: "2026-06-28" },
    ];
    const parts: MockPart[] = [
      { id: 10, partUid: "p10", weekId: 1, section: "treasures", partNumber: 1, title: "Past Part", duration: 10, partType: "talk", requiresAssistant: false, assignedParticipantId: null, assistantParticipantId: null },
      { id: 20, partUid: "p20", weekId: 2, section: "treasures", partNumber: 1, title: "Current Week Part", duration: 10, partType: "talk", requiresAssistant: false, assignedParticipantId: 1, assistantParticipantId: null },
      { id: 30, partUid: "p30", weekId: 3, section: "treasures", partNumber: 1, title: "Future Part", duration: 10, partType: "talk", requiresAssistant: false, assignedParticipantId: null, assistantParticipantId: null },
    ];
    const participants: MockParticipant[] = [{ id: 1, displayName: "Alex Rivera", active: true }];
    const { db, weeksListCalls, partsListCalls } = createMockDb({ weeks, parts, participants });

    const html = renderToHtml(
      await WorkspaceSchedulePage({ db, search: {}, params: {}, user: null }),
    );

    expect(weeksListCalls).toEqual([
      { where: { archived: false }, orderBy: { meetingDate: "asc" }, limit: 30 },
    ]);
    expect(partsListCalls).toEqual([
      { where: { weekId: 2 }, orderBy: { partNumber: "asc" }, limit: 100 },
    ]);
    expect(html).toContain("<h3>JUNE 15</h3>");
    expect(html).toContain("Current Week Part");
    expect(html).toContain("Alex Rivera");
    expect(html).not.toContain("Past Part");
    expect(html).not.toContain("Future Part");
    expect(html).toContain('href="/workspace/schedule?week=1"');
    expect(html).toContain('href="/workspace/schedule?week=2"');
    expect(html).toContain('href="/workspace/schedule?week=3"');
    expect(html).toContain('class="pill-link pill-link-active" href="/workspace/schedule?week=2"');
  });

  it("falls back to the last week when all weeks are in the past", async () => {
    const weeks: MockWeek[] = [
      { id: 1, weekUid: "w1", weekDate: "MAY 4", bibleReading: null, meetingDate: "2026-05-06", weekendDate: "2026-05-10" },
      { id: 2, weekUid: "w2", weekDate: "MAY 11", bibleReading: null, meetingDate: "2026-05-13", weekendDate: "2026-05-17" },
    ];
    const { db, partsListCalls } = createMockDb({ weeks, parts: [], participants: [] });

    const html = renderToHtml(
      await WorkspaceSchedulePage({ db, search: {}, params: {}, user: null }),
    );

    expect(partsListCalls).toEqual([
      { where: { weekId: 2 }, orderBy: { partNumber: "asc" }, limit: 100 },
    ]);
    expect(html).toContain("<h3>MAY 11</h3>");
  });

  it("selects weekState.result.weekId when search.week is omitted", async () => {
    formStates.set(mockCreateMeetingWeek, {
      pending: false,
      error: null,
      result: { ok: true, weekId: 3, weekDate: "JUNE 22" },
      values: {},
    });
    const weeks: MockWeek[] = [
      { id: 2, weekUid: "w2", weekDate: "JUNE 15", bibleReading: null, meetingDate: "2026-06-15", weekendDate: "2026-06-21" },
      { id: 3, weekUid: "w3", weekDate: "JUNE 22", bibleReading: null, meetingDate: "2026-06-24", weekendDate: "2026-06-28" },
    ];
    const { db, partsListCalls } = createMockDb({ weeks, parts: [], participants: [] });

    const html = renderToHtml(
      await WorkspaceSchedulePage({ db, search: {}, params: {}, user: null }),
    );

    expect(partsListCalls).toEqual([
      { where: { weekId: 3 }, orderBy: { partNumber: "asc" }, limit: 100 },
    ]);
    expect(html).toContain("<h3>JUNE 22</h3>");
  });

  it("switches to the requested ?week=<id> and ignores invalid or missing search values", async () => {
    const weeks: MockWeek[] = [
      { id: 1, weekUid: "w1", weekDate: "JUNE 1", bibleReading: null, meetingDate: "2026-06-03", weekendDate: "2026-06-07" },
      { id: 2, weekUid: "w2", weekDate: "JUNE 15", bibleReading: null, meetingDate: "2026-06-15", weekendDate: "2026-06-21" },
    ];
    const parts: MockPart[] = [
      { id: 11, partUid: "p11", weekId: 1, section: "treasures", partNumber: 1, title: "Week 1 Talk", duration: 10, partType: "talk", requiresAssistant: false, assignedParticipantId: null, assistantParticipantId: null },
      { id: 22, partUid: "p22", weekId: 2, section: "treasures", partNumber: 1, title: "Week 2 Talk", duration: 10, partType: "talk", requiresAssistant: false, assignedParticipantId: null, assistantParticipantId: null },
    ];

    const valid = createMockDb({ weeks, parts, participants: [] });
    const htmlValid = renderToHtml(
      await WorkspaceSchedulePage({ db: valid.db, search: { week: "1" }, params: {}, user: null }),
    );
    expect(htmlValid).toContain("<h3>JUNE 1</h3>");
    expect(htmlValid).toContain("Week 1 Talk");
    expect(htmlValid).not.toContain("Week 2 Talk");

    for (const invalidSearch of [{ week: "abc" }, { week: "-1" }, { week: "9999" }, undefined]) {
      const mock = createMockDb({ weeks, parts, participants: [] });
      const htmlFallback = renderToHtml(
        await WorkspaceSchedulePage({ db: mock.db, search: invalidSearch, params: {}, user: null }),
      );
      expect(htmlFallback).toContain("<h3>JUNE 15</h3>");
      expect(htmlFallback).toContain("Week 2 Talk");
    }
  });

  it("renders empty state without querying meeting_parts when there are no weeks", async () => {
    const { db, partsListCalls } = createMockDb({ weeks: [], parts: [], participants: [] });

    const html = renderToHtml(
      await WorkspaceSchedulePage({ db, search: {}, params: {}, user: null }),
    );

    expect(html).toContain("No meeting weeks created yet.");
    expect(partsListCalls).toHaveLength(0);
  });

  it("renders the assistantParticipantId select only when the selected part requires or has an assistant", async () => {
    const weeks: MockWeek[] = [
      { id: 1, weekUid: "w1", weekDate: "JUNE 15", bibleReading: null, meetingDate: "2026-06-15", weekendDate: "2026-06-21" },
    ];
    const soloParts: MockPart[] = [
      {
        id: 101,
        partUid: "p101",
        weekId: 1,
        section: "treasures",
        partNumber: 1,
        title: "Solo Talk",
        duration: 10,
        partType: "talk",
        requiresAssistant: false,
        assignedParticipantId: 1,
        assistantParticipantId: null,
      },
    ];
    const pairedParts: MockPart[] = [
      ...soloParts,
      {
        id: 102,
        partUid: "p102",
        weekId: 1,
        section: "living",
        partNumber: 2,
        title: "Congregation Bible Study",
        duration: 30,
        partType: "bibleStudy",
        requiresAssistant: true,
        assignedParticipantId: 1,
        assistantParticipantId: null,
      },
      {
        id: 103,
        partUid: "p103",
        weekId: 1,
        section: "ministry",
        partNumber: 3,
        title: "Legacy Paired Part",
        duration: 5,
        partType: "standard",
        requiresAssistant: false,
        assignedParticipantId: 999,
        assistantParticipantId: 2,
      },
    ];
    const participants: MockParticipant[] = [
      { id: 1, displayName: "Alex Rivera", active: true },
      { id: 2, displayName: "Sam Chen", active: true },
    ];

    const soloMock = createMockDb({ weeks, parts: soloParts, participants });
    const soloHtml = renderToHtml(
      await WorkspaceSchedulePage({ db: soloMock.db, search: { week: "1", part: String(soloParts[0]!.id) }, params: {}, user: null }),
    );
    expect(soloHtml).toContain('action="assignMeetingPart"');
    expect(soloHtml).not.toContain('name="assistantParticipantId"');

    for (const part of pairedParts) {
      const pairedMock = createMockDb({ weeks, parts: pairedParts, participants });
      const pairedHtml = renderToHtml(
        await WorkspaceSchedulePage({
          db: pairedMock.db,
          search: { week: "1", part: String(part.id) },
          params: {},
          user: null,
        }),
      );
      const takesAssistant = part.requiresAssistant || part.assistantParticipantId !== null;
      expect((pairedHtml.match(/name="assistantParticipantId"/g) ?? []).length).toBe(
        takesAssistant ? 1 : 0,
      );
      expect(pairedHtml).toContain("— Assigned · Assistant: Sam Chen");
    }
  });

  it("fixes the form to the part in ?part=<id> and shows no form for invalid or cross-week values", async () => {
    const weeks: MockWeek[] = [
      { id: 1, weekUid: "w1", weekDate: "JUNE 15", bibleReading: null, meetingDate: "2026-06-15", weekendDate: "2026-06-21" },
      { id: 2, weekUid: "w2", weekDate: "JUNE 22", bibleReading: null, meetingDate: "2026-06-22", weekendDate: "2026-06-28" },
    ];
    const parts: MockPart[] = [
      {
        id: 101,
        partUid: "p101",
        weekId: 1,
        section: "living",
        partNumber: 1,
        title: "Congregation Bible Study",
        duration: 30,
        partType: "bibleStudy",
        requiresAssistant: true,
        assignedParticipantId: 1,
        assistantParticipantId: 2,
      },
      {
        id: 202,
        partUid: "p202",
        weekId: 2,
        section: "treasures",
        partNumber: 1,
        title: "Other Week Part",
        duration: 10,
        partType: "talk",
        requiresAssistant: false,
        assignedParticipantId: 2,
        assistantParticipantId: null,
      },
    ];
    const participants: MockParticipant[] = [
      { id: 1, displayName: "Alex Rivera", active: true },
      { id: 2, displayName: "Sam Chen", active: true },
    ];

    const validMock = createMockDb({ weeks, parts, participants });
    const htmlSelected = renderToHtml(
      await WorkspaceSchedulePage({
        db: validMock.db,
        search: { week: "1", part: "101" },
        params: {},
        user: null,
      }),
    );
    expect(htmlSelected).toContain('type="hidden" name="partId" value="101"');
    // The part cannot be changed in the form: the people fields belong to this part only.
    expect(htmlSelected).not.toMatch(/<select[^>]*name="partId"/);
    expect(htmlSelected).toContain('id="assign-assignee-1" name="assignedParticipantId" value="1"');
    expect(htmlSelected).toContain('id="assign-assistant-1" name="assistantParticipantId" value="2"');
    expect(htmlSelected).toContain('href="/workspace/schedule?week=1&amp;part=101"');

    for (const invalidPart of ["abc", "-5", "0", "999", "202"]) {
      const mock = createMockDb({ weeks, parts, participants });
      const htmlFallback = renderToHtml(
        await WorkspaceSchedulePage({
          db: mock.db,
          search: { week: "1", part: invalidPart },
          params: {},
          user: null,
        }),
      );
      expect(htmlFallback).not.toContain('action="assignMeetingPart"');
      expect(htmlFallback).toContain("Choose Edit on a part below to assign it.");
    }
  });

  it("shows inline empty-state notes when weekParts or participants is empty", async () => {
    const weeks: MockWeek[] = [
      { id: 1, weekUid: "w1", weekDate: "JUNE 15", bibleReading: null, meetingDate: "2026-06-15", weekendDate: "2026-06-21" },
    ];
    const parts: MockPart[] = [
      {
        id: 101,
        partUid: "p101",
        weekId: 1,
        section: "treasures",
        partNumber: 1,
        title: "Chairman",
        duration: null,
        partType: "chairman",
        requiresAssistant: false,
        assignedParticipantId: null,
        assistantParticipantId: null,
      },
    ];
    const participants: MockParticipant[] = [{ id: 1, displayName: "Alex Rivera", active: true }];

    const noPartsMock = createMockDb({ weeks, parts: [], participants });
    const noPartsHtml = renderToHtml(
      await WorkspaceSchedulePage({ db: noPartsMock.db, search: {}, params: {}, user: null }),
    );
    expect(noPartsHtml).toContain("<h4>Assign a part</h4>");
    expect(noPartsHtml).toContain("No parts in this week yet. Add a custom part below to assign it.");
    expect(noPartsHtml).not.toContain('action="assignMeetingPart"');

    const noParticipantsMock = createMockDb({ weeks, parts, participants: [] });
    const noParticipantsHtml = renderToHtml(
      await WorkspaceSchedulePage({ db: noParticipantsMock.db, search: {}, params: {}, user: null }),
    );
    expect(noParticipantsHtml).toContain("<h4>Assign a part</h4>");
    expect(noParticipantsHtml).toContain("No active participants available to assign parts.");
    expect(noParticipantsHtml).not.toContain('action="assignMeetingPart"');
  });

  it("reduces rendered <option> elements from 2,014 to 406 on a 30-week, 7-part/week, 200-participant dataset", async () => {
    const weeks: MockWeek[] = [];
    const parts: MockPart[] = [];
    const participants: MockParticipant[] = [];

    for (let i = 1; i <= 200; i += 1) {
      participants.push({
        id: i,
        displayName: `Participant ${String(i).padStart(3, "0")}`,
        active: true,
      });
    }

    let partId = 1;
    const baseDate = Date.UTC(2026, 5, 15);
    for (let w = 1; w <= 30; w += 1) {
      const meetingDate = new Date(baseDate + (w - 1) * 7 * 86400 * 1000).toISOString().slice(0, 10);
      const weekendDate = new Date(baseDate + ((w - 1) * 7 + 4) * 86400 * 1000).toISOString().slice(0, 10);
      weeks.push({
        id: w,
        weekUid: `week-${w}`,
        weekDate: `WEEK ${w}`,
        bibleReading: `Psalm ${w}`,
        meetingDate,
        weekendDate,
      });
      for (let p = 1; p <= 7; p += 1) {
        parts.push({
          id: partId,
          partUid: `part-${partId}`,
          weekId: w,
          section: p <= 4 ? "treasures" : p <= 6 ? "living" : "weekend",
          partNumber: p,
          title: `Part ${p}`,
          duration: 10,
          partType: "standard",
          requiresAssistant: p <= 3, // 3 per week = 90 total across 30 weeks
          assignedParticipantId: null,
          assistantParticipantId: null,
        });
        partId += 1;
      }
    }

    const { db, partsListCalls } = createMockDb({ weeks, parts, participants });
    const html = renderToHtml(
      await WorkspaceSchedulePage({ db, search: { week: "1", part: "1" }, params: {}, user: null }),
    );

    const optionCount = (html.match(/<option\b/g) ?? []).length;
    const partSelectCount = (html.match(/name="partId"/g) ?? []).length;
    const assistantSelectCount = (html.match(/name="assistantParticipantId"/g) ?? []).length;
    const assigneeSelectCount = (html.match(/name="assignedParticipantId"/g) ?? []).length;

    expect(partsListCalls).toHaveLength(1);
    expect(partSelectCount).toBe(1);
    expect(assigneeSelectCount).toBe(1);
    expect(assistantSelectCount).toBe(1);
    // 1 assignee select (201) + 1 assistant select (201) + 4 section options = 406
    expect(optionCount).toBe(406);
  });

  it("caps rendered <option> elements at 406 at query limits (100 parts, 200 participants)", async () => {
    const weeks: MockWeek[] = [
      { id: 1, weekUid: "w1", weekDate: "JUNE 15", bibleReading: "Psalm 1", meetingDate: "2026-06-15", weekendDate: "2026-06-21" },
    ];
    const participants: MockParticipant[] = [];
    for (let i = 1; i <= 200; i += 1) {
      participants.push({
        id: i,
        displayName: `Participant ${String(i).padStart(3, "0")}`,
        active: true,
      });
    }
    const parts: MockPart[] = [];
    for (let p = 1; p <= 100; p += 1) {
      parts.push({
        id: p,
        partUid: `part-${p}`,
        weekId: 1,
        section: "ministry",
        partNumber: p,
        title: `Part ${p}`,
        duration: 5,
        partType: "standard",
        requiresAssistant: true,
        assignedParticipantId: null,
        assistantParticipantId: null,
      });
    }

    const { db } = createMockDb({ weeks, parts, participants });
    const html = renderToHtml(
      await WorkspaceSchedulePage({ db, search: { week: "1", part: "1" }, params: {}, user: null }),
    );

    const optionCount = (html.match(/<option\b/g) ?? []).length;
    // 1 assignee select (201) + 1 assistant select (201) + 4 section options = 406
    expect(optionCount).toBe(406);
  });

  it("renders Assign a part and Add custom part as h4 under the selected week h3 heading with no skipped heading levels", async () => {
    const weeks: MockWeek[] = [
      { id: 1, weekUid: "w1", weekDate: "JUNE 15", bibleReading: "Genesis 1", meetingDate: "2026-06-15", weekendDate: "2026-06-21" },
    ];
    const { db } = createMockDb({ weeks, parts: [], participants: [] });

    const html = renderToHtml(
      await WorkspaceSchedulePage({ db, search: {}, params: {}, user: null }),
    );

    expect(html).toContain("<h3>JUNE 15</h3>");
    expect(html).toContain("<h4>Assign a part</h4>");
    expect(html).toContain("<h4>Add custom part</h4>");
    expect(html).not.toContain("<h3>Add custom part</h3>");

    const headingLevels = Array.from(html.matchAll(/<h([1-6])\b/g)).map((m) => Number(m[1]));
    expect(headingLevels).toEqual([1, 2, 2, 3, 4, 4]);
  });
});

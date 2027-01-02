import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { submitApplication, verifyApplicationEmail } from "../sp/actions";
import {
  bindFieldA11y,
  fieldAriaInvalid,
  fieldDescribedBy,
  fieldErrorId,
  scopedFieldId,
} from "../sp/lib/form-fields";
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
import { indexParticipantsById, lookupParticipantDisplayName } from "../sp/lib/participant-lookup";
import { AGREEMENT_VERSION } from "../sp/lib/validation";
import { createParticipant, saveWorkspaceSettings } from "../sp/workspace-actions";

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
              : rawKey === "autoComplete"
                ? "autocomplete"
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

function FieldErrorComponent(props: Record<string, unknown>) {
  const error = props.error as string | undefined;
  const fieldName = String(props.fieldName ?? "");
  if (!error) return null;
  return h("p", { className: "field-error", id: fieldErrorId(fieldName) }, error);
}

interface FormStateEntry {
  pending: boolean;
  error: { code: string; message: string; fields: Record<string, string> } | null;
  result: unknown;
  values: Record<string, string>;
}

const formStates = new Map<unknown, FormStateEntry>();
const emptyFormState = (): FormStateEntry => ({
  pending: false,
  error: null,
  result: null,
  values: {},
});

async function loadPageRenderer(
  relPath: string,
  exportName: string,
  bindings: Record<string, unknown>,
): Promise<(...args: unknown[]) => unknown> {
  const filePath = resolve(process.cwd(), relPath);
  const source = readFileSync(filePath, "utf8");
  const transformed = await transformWithOxc(source, filePath, {
    lang: "tsx",
    jsx: {
      runtime: "classic",
      pragma: "__h",
      pragmaFrag: "__Fragment",
    },
  });
  const body = transformed.code
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+const\s+/g, "const ")
    .replace(
      new RegExp(`export\\s+(?:default\\s+)?(async\\s+)?function\\s+${exportName}`),
      `$1function ${exportName}`,
    );

  const AppShell = (props: Record<string, unknown>) => h(FRAGMENT, null, props.children);
  const argNames = ["__h", "__Fragment", "AppShell", ...Object.keys(bindings)];
  const argVals = [h, FRAGMENT, AppShell, ...Object.values(bindings)];
  const factory = new Function(...argNames, `${body}\nreturn ${exportName};`);
  return factory(...argVals) as (...args: unknown[]) => unknown;
}

describe("sp/lib/form-fields helpers", () => {
  it("builds deterministic error IDs and combined aria-describedby values", () => {
    expect(fieldErrorId("coordinatorName")).toBe("err-coordinatorName");
    expect(fieldDescribedBy("country", undefined)).toBeUndefined();
    expect(fieldDescribedBy("country", "Enter a country name.")).toBe("err-country");
    expect(fieldDescribedBy("requestedSlug", undefined, "hint-requestedSlug")).toBe(
      "hint-requestedSlug",
    );
    expect(
      fieldDescribedBy("requestedSlug", "That address is reserved.", "hint-requestedSlug"),
    ).toBe("hint-requestedSlug err-requestedSlug");
    expect(fieldAriaInvalid(undefined)).toBeUndefined();
    expect(fieldAriaInvalid("")).toBeUndefined();
    expect(fieldAriaInvalid("Invalid")).toBe("true");
  });

  it("binds combined field accessibility metadata via bindFieldA11y", () => {
    expect(bindFieldA11y("token", undefined, "hint-token")).toEqual({
      errorId: "err-token",
      error: undefined,
      ariaInvalid: undefined,
      ariaDescribedBy: "hint-token",
    });
    expect(bindFieldA11y("token", "Token expired.", "hint-token")).toEqual({
      errorId: "err-token",
      error: "Token expired.",
      ariaInvalid: "true",
      ariaDescribedBy: "hint-token err-token",
    });
  });

  it("builds deterministic, valid, collision-free scoped HTML IDs via scopedFieldId", () => {
    const id1 = scopedFieldId("2026-04-06:midweek", "inPersonAttendance");
    const id2 = scopedFieldId("2026-04-06:midweek", "inPersonAttendance");
    expect(id1).toBe(id2);
    expect(id1).toMatch(/^[A-Za-z][A-Za-z0-9_-]*$/);

    const trickyScopes = [
      "pub-1",
      "pub:1",
      "pub 1",
      "pub_1",
      "pub__1",
      "pub.1",
      "pub!1",
      "pub~1",
      "pub*1",
      "pub'1",
      "pub(1)",
      "pub/1?x=1&y=2",
      "pub%3A1",
      "pub_3A1",
      "αβγ:1",
      "",
    ];
    const generated = trickyScopes.map((scope) => scopedFieldId(scope, "bibleStudies"));
    for (const id of generated) {
      expect(id).toMatch(/^[A-Za-z][A-Za-z0-9_-]*$/);
    }
    expect(new Set(generated).size).toBe(trickyScopes.length);

    // Scope/field boundary collisions must be impossible
    expect(scopedFieldId("a-b", "c")).not.toBe(scopedFieldId("a", "b-c"));
    expect(scopedFieldId("a__b", "c")).not.toBe(scopedFieldId("a", "b__c"));
    expect(scopedFieldId("a:b", "c")).not.toBe(scopedFieldId("a", "b:c"));
  });
});

describe("actions field errors and pointers", () => {
  const originalDataKey = process.env.CLM_DATA_KEY;
  const originalTokenKey = process.env.CLM_TOKEN_KEY;
  const originalAppMode = process.env.CLM_APP_MODE;

  afterEach(() => {
    if (originalDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = originalDataKey;
    if (originalTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = originalTokenKey;
    if (originalAppMode === undefined) delete process.env.CLM_APP_MODE;
    else process.env.CLM_APP_MODE = originalAppMode;
  });

  it("submitApplication returns all field errors and preserves values on multi-field invalid input", async () => {
    process.env.CLM_APP_MODE = "platform";
    const handler = submitApplication as unknown as (
      ctx: { db: unknown; mail: unknown },
      input: Record<string, unknown>,
    ) => Promise<{
      ok: boolean;
      message?: string;
      fieldErrors?: Record<string, string>;
      values?: Record<string, string>;
    }>;

    const res = await handler(
      { db: {}, mail: {} },
      {
        congregationName: "A",
        requestedSlug: "admin",
        country: "",
        timezone: "bad-tz",
        applicantName: "Paul Example",
        applicantRole: "secretary",
        applicantEmail: "paul@example.org",
        coordinatorName: "",
        coordinatorEmail: "",
        verificationNotes: "Some notes",
        agreementAccepted: "on",
      },
    );

    expect(res.ok).toBe(false);
    expect(res.fieldErrors?.congregationName).toBeDefined();
    expect(res.fieldErrors?.requestedSlug).toBeDefined();
    expect(res.fieldErrors?.country).toBeDefined();
    expect(res.fieldErrors?.timezone).toBeDefined();
    expect(res.fieldErrors?.coordinatorName).toBeDefined();
    expect(res.fieldErrors?.coordinatorEmail).toBeDefined();
    expect(res.values?.congregationName).toBe("A");
    expect(res.values?.requestedSlug).toBe("admin");
    expect(res.values?.applicantRole).toBe("secretary");
    expect(res.values?.verificationNotes).toBe("Some notes");
    expect(res.values?.agreementAccepted).toBe("on");
  });

  it("submitApplication still throws 409 HttpError with /requestedSlug pointer on duplicate slug", async () => {
    process.env.CLM_APP_MODE = "platform";
    process.env.CLM_DATA_KEY = "11".repeat(32);
    process.env.CLM_TOKEN_KEY = "22".repeat(32);

    const handler = submitApplication as unknown as (
      ctx: { db: unknown; mail: unknown },
      input: Record<string, unknown>,
    ) => Promise<unknown>;

    const db = {
      system: {
        congregations: {
          list: vi.fn(async () => [{ id: 1, slug: "central-cong" }]),
        },
      },
    };

    await expect(
      handler(
        { db, mail: { send: vi.fn() } },
        {
          congregationName: "Central Congregation",
          requestedSlug: "central-cong",
          country: "South Africa",
          timezone: "Africa/Johannesburg",
          applicantName: "David Example",
          applicantRole: "coordinator",
          applicantEmail: "david@example.org",
          agreementAccepted: "on",
        },
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: "slug_unavailable",
      field: "/requestedSlug",
    });
  });

  it("verifyApplicationEmail throws /token pointer on invalid and expired tokens", async () => {
    process.env.CLM_APP_MODE = "platform";
    process.env.CLM_DATA_KEY = "11".repeat(32);
    process.env.CLM_TOKEN_KEY = "22".repeat(32);

    const handler = verifyApplicationEmail as unknown as (
      ctx: { db: unknown },
      input: { token: string },
    ) => Promise<unknown>;

    const emptyDb = {
      system: {
        congregation_applications: {
          list: vi.fn(async () => []),
        },
      },
    };

    await expect(handler({ db: emptyDb }, { token: "nonexistent-token" })).rejects.toMatchObject({
      status: 400,
      code: "invalid_token",
      field: "/token",
    });
  });

  it("saveWorkspaceSettings and createParticipant attach field pointers to all validation errors", async () => {
    const saveHandler = saveWorkspaceSettings as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: Record<string, string>,
    ) => Promise<unknown>;
    const createHandler = createParticipant as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: Record<string, string>,
    ) => Promise<unknown>;

    const baseSettings = {
      congregationName: "Central Congregation",
      timezone: "Africa/Johannesburg",
      midweekMeetingDay: "thursday",
      weekendMeetingDay: "sunday",
      publicTalkLabel: "Public talk",
      privacyNoticeEnabled: "",
      privacyNoticeText: "",
      privacyNoticeButtonLabel: "I understand",
    };

    await expect(
      saveHandler(
        { db: {}, user: { id: 1 } },
        { ...baseSettings, midweekMeetingDay: "sunday" },
      ),
    ).rejects.toMatchObject({ status: 422, field: "/midweekMeetingDay" });

    await expect(
      saveHandler(
        { db: {}, user: { id: 1 } },
        { ...baseSettings, weekendMeetingDay: "monday" },
      ),
    ).rejects.toMatchObject({ status: 422, field: "/weekendMeetingDay" });

    await expect(
      saveHandler({ db: {}, user: { id: 1 } }, { ...baseSettings, publicTalkLabel: "" }),
    ).rejects.toMatchObject({ status: 422, field: "/publicTalkLabel" });

    await expect(
      saveHandler(
        { db: {}, user: { id: 1 } },
        { ...baseSettings, privacyNoticeEnabled: "on", privacyNoticeText: "" },
      ),
    ).rejects.toMatchObject({ status: 422, field: "/privacyNoticeText" });

    await expect(
      saveHandler(
        { db: {}, user: { id: 1 } },
        { ...baseSettings, privacyNoticeButtonLabel: "x".repeat(41) },
      ),
    ).rejects.toMatchObject({ status: 422, field: "/privacyNoticeButtonLabel" });

    await expect(
      createHandler(
        { db: {}, user: { id: 1 } },
        { displayName: "John Doe", roleKind: "invalid_role" },
      ),
    ).rejects.toMatchObject({ status: 422, field: "/roleKind" });
  });
});

describe("rendered page accessibility attributes", () => {
  afterEach(() => {
    formStates.clear();
  });

  it("renders inline .field-error, aria-invalid, combined aria-describedby, and autoComplete on /apply/", async () => {
    const mockSubmit = { __action: "submitApplication" };
    const ApplyPage = await loadPageRenderer("sp/app/apply/page.tsx", "ApplyPage", {
      notFound: () => {
        throw new Error("notFound");
      },
      useFormState: (action: unknown) => formStates.get(action) ?? emptyFormState(),
      submitApplication: mockSubmit,
      FieldError: FieldErrorComponent,
      isPlatformMode: () => true,
      bindFieldA11y,
      AGREEMENT_VERSION,
    });

    // 1. At rest: hint IDs are wired, autoComplete tokens are set
    const restHtml = renderToHtml(ApplyPage());
    expect(restHtml).toContain('id="requestedSlug"');
    expect(restHtml).toContain('aria-describedby="hint-requestedSlug"');
    expect(restHtml).toContain('aria-describedby="hint-timezone"');
    expect(restHtml).toContain('id="coordinatorName"');
    expect(restHtml).toContain('autocomplete="section-coordinator name"');
    expect(restHtml).toContain('id="coordinatorEmail"');
    expect(restHtml).toContain('autocomplete="section-coordinator email"');
    expect(restHtml).not.toContain('class="field-error"');

    // 2. Secretary missing coordinatorName & coordinatorEmail + invalid slug & timezone
    formStates.set(mockSubmit, {
      pending: false,
      error: null,
      result: {
        ok: false,
        message: "Please fix the 4 highlighted fields below.",
        fieldErrors: {
          requestedSlug: "That address is reserved by the platform. Choose another slug.",
          timezone: "Enter an IANA timezone such as Africa/Johannesburg or UTC.",
          coordinatorName: "Enter the Coordinator's full name when applying as Secretary.",
          coordinatorEmail:
            "Enter a valid Coordinator email address when applying as Secretary.",
        },
        values: {
          congregationName: "Central",
          requestedSlug: "admin",
          country: "South Africa",
          timezone: "GMT+2",
          applicantName: "Paul Example",
          applicantRole: "secretary",
          applicantEmail: "paul@example.org",
          coordinatorName: "",
          coordinatorEmail: "",
          verificationNotes: "",
          agreementAccepted: "on",
        },
      },
      values: {},
    });

    const errHtml = renderToHtml(ApplyPage());
    expect(errHtml).toContain('role="alert"');
    expect(errHtml).toContain("Please fix the 4 highlighted fields below.");
    expect(errHtml).toContain('aria-describedby="hint-requestedSlug err-requestedSlug"');
    expect(errHtml).toContain('aria-describedby="hint-timezone err-timezone"');
    expect(errHtml).toContain('aria-describedby="err-coordinatorName"');
    expect(errHtml).toContain('aria-describedby="err-coordinatorEmail"');
    expect(errHtml).toContain('class="field-error" id="err-coordinatorName"');
    expect(errHtml).toContain('class="field-error" id="err-coordinatorEmail"');
    expect(errHtml).toContain('class="field-error" id="err-requestedSlug"');
    expect(errHtml).toContain('class="field-error" id="err-timezone"');
    expect(errHtml).toContain('aria-invalid="true"');
  });

  it("links #token to hint-token at rest and appends err-token when invalid on /verify/", async () => {
    const mockVerify = { __action: "verifyApplicationEmail" };
    const VerifyPage = await loadPageRenderer("sp/app/verify/page.tsx", "VerifyPage", {
      f: { text: () => ({ optional: () => ({}) }) },
      Link: (props: Record<string, unknown>) => h("a", props, props.children),
      notFound: () => {
        throw new Error("notFound");
      },
      useFormState: (action: unknown) => formStates.get(action) ?? emptyFormState(),
      verifyApplicationEmail: mockVerify,
      FieldError: FieldErrorComponent,
      isPlatformMode: () => true,
      bindFieldA11y,
    });

    const restHtml = renderToHtml(VerifyPage({ search: {} }));
    expect(restHtml).toContain('id="token"');
    expect(restHtml).toContain('id="hint-token"');
    expect(restHtml).toContain('aria-describedby="hint-token"');
    expect(restHtml).not.toContain('class="field-error"');

    formStates.set(mockVerify, {
      pending: false,
      error: {
        code: "invalid_token",
        message: "This verification link is invalid or has expired.",
        fields: { token: "This verification link is invalid or has expired." },
      },
      result: null,
      values: { token: "bad-token" },
    });

    const errHtml = renderToHtml(VerifyPage({ search: {} }));
    expect(errHtml).toContain('id="token"');
    expect(errHtml).toContain('aria-invalid="true"');
    expect(errHtml).toContain('aria-describedby="hint-token err-token"');
    expect(errHtml).toContain('class="field-error" id="err-token"');
    expect(errHtml).toContain("This verification link is invalid or has expired.");
  });

  it("sets autoComplete='name' on #displayName and binds inline field errors on /workspace/", async () => {
    const mockCreate = { __action: "createParticipant" };
    const mockSave = { __action: "saveWorkspaceSettings" };
    const mockToggle = { __action: "toggleParticipantActive" };

    const WorkspacePage = await loadPageRenderer("sp/app/workspace/page.tsx", "WorkspacePage", {
      Link: (props: Record<string, unknown>) => h("a", props, props.children),
      WorkspaceSubnav: (props: Record<string, unknown>) =>
        h("nav", { className: "subnav-pills", "data-active": props.active }),
      useFormState: (action: unknown) => formStates.get(action) ?? emptyFormState(),
      home_url: (path = "") => `https://example.test${path}`,
      FieldError: FieldErrorComponent,
      bindFieldA11y,
      createParticipant: mockCreate,
      saveWorkspaceSettings: mockSave,
      toggleParticipantActive: mockToggle,
    });

    formStates.set(mockCreate, {
      pending: false,
      error: {
        code: "invalid_input",
        message: "Enter a display name (2 to 120 characters).",
        fields: { displayName: "Enter a display name (2 to 120 characters)." },
      },
      result: null,
      values: { displayName: "A" },
    });

    formStates.set(mockSave, {
      pending: false,
      error: {
        code: "invalid_input",
        message: "Enter privacy notice text before enabling it.",
        fields: { privacyNoticeText: "Enter privacy notice text before enabling it." },
      },
      result: null,
      values: { privacyNoticeEnabled: "on", privacyNoticeText: "" },
    });

    const db = {
      workspace_settings: { list: vi.fn(async () => []) },
      participants: { list: vi.fn(async () => []) },
      meeting_weeks: { count: vi.fn(async () => 0) },
      mobile_devices: { list: vi.fn(async () => []) },
    };

    const html = renderToHtml(await WorkspacePage({ db }));
    expect(html).toContain('id="displayName"');
    expect(html).toContain('autocomplete="name"');
    expect(html).toContain('aria-describedby="err-displayName"');
    expect(html).toContain('class="field-error" id="err-displayName"');
    expect(html).toContain('aria-describedby="err-privacyNoticeText"');
    expect(html).toContain('class="field-error" id="err-privacyNoticeText"');
  });

  it("renders unique paired label/input IDs for all repeated meeting slots on /workspace/attendance", async () => {
    const mockSaveAttendance = { __action: "saveWorkspaceAttendance" };
    const mockSaveMemorial = { __action: "saveWorkspaceMemorial" };

    const WorkspaceAttendancePage = await loadPageRenderer(
      "sp/app/workspace/attendance/page.tsx",
      "WorkspaceAttendancePage",
      {
        scopedFieldId,
        WorkspaceSubnav: (props: Record<string, unknown>) =>
          h("nav", { className: "subnav-pills", "data-active": props.active }),
        f: { text: () => ({ optional: () => ({}) }) },
        Link: (props: Record<string, unknown>) => h("a", props, props.children),
        useFormState: (action: unknown) => formStates.get(action) ?? emptyFormState(),
        buildServiceYearAttendance,
        computeMeetingSlotsForMonth,
        currentServiceYearFor,
        addDaysIso,
        saveWorkspaceAttendance: mockSaveAttendance,
        saveWorkspaceMemorial: mockSaveMemorial,
      },
    );

    const db = {
      system: {
        workspace_settings: {
          list: vi.fn(async () => [{ midweekMeetingDay: "thursday", weekendMeetingDay: "sunday" }]),
        },
        special_events: { list: vi.fn(async () => []) },
        attendance_records: {
          list: vi.fn(async () => [
            {
              recordKey: "2026-03-30:midweek",
              meetingDate: "2026-04-02",
              weekStart: "2026-03-30",
              kind: "midweek",
              inPersonAttendance: 64,
              onlineAttendance: 12,
              attendance: 76,
              skipped: false,
              skipReason: null,
              circuitVisit: false,
            },
          ]),
        },
        memorial_attendance: { list: vi.fn(async () => []) },
      },
    };

    const html = renderToHtml(
      await WorkspaceAttendancePage({ db, search: { year: "2026", month: "4" } }),
    );

    // Every id attribute on the page must be unique
    const allIds = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    expect(allIds.length).toBeGreaterThan(20);
    expect(new Set(allIds).size).toBe(allIds.length);

    // Every repeated attendance input must have a matching <label for="...">
    const expectedSlots = computeMeetingSlotsForMonth({
      month: 4,
      year: 2026,
      midweekDay: "thursday",
      weekendDay: "sunday",
      events: [],
      records: [],
    });
    expect(expectedSlots.length).toBeGreaterThanOrEqual(8);

    for (const slot of expectedSlots) {
      const scope = `${slot.weekStart}:${slot.kind}`;
      const expectedFields = [
        { name: "inPersonAttendance", label: "In person" },
        { name: "onlineAttendance", label: "Online" },
        { name: "skipReason", label: "Skip reason (if cancelled)" },
      ];
      for (const field of expectedFields) {
        const id = scopedFieldId(scope, field.name);
        expect(html).toContain(`<label for="${id}">${field.label}</label>`);
        expect(html).toContain(`<input id="${id}" name="${field.name}"`);
      }
    }

    // Preserve form action and existing Memorial form IDs
    expect(html).toContain('action="saveWorkspaceAttendance"');
    expect(html).toContain('min="0" max="2000"');
    expect(html).toContain('maxLength="240"');
    expect(html).toContain('value="64"');
    expect(html).toContain('value="12"');
    expect(html).toContain('id="memDate"');
    expect(html).toContain('id="memPartakers"');
  });

  it("renders unique paired label/input IDs for all publisher cards on /workspace/reports", async () => {
    const mockSaveReport = { __action: "saveWorkspaceServiceReport" };
    const mockMarkSent = { __action: "markBranchReportSent" };

    const WorkspaceReportsPage = await loadPageRenderer(
      "sp/app/workspace/reports/page.tsx",
      "WorkspaceReportsPage",
      {
        f: { text: () => ({ optional: () => ({}) }) },
        Link: (props: Record<string, unknown>) => h("a", props, props.children),
        scopedFieldId,
        WorkspaceSubnav: (props: Record<string, unknown>) =>
          h("nav", { className: "subnav-pills", "data-active": props.active }),
        useFormState: (action: unknown) => formStates.get(action) ?? emptyFormState(),
        buildBranchReportSummary,
        buildPeriodKey,
        computeMonthlyS1Totals,
        monthName,
        previousMonthPeriod,
        tenthsToHours,
        markBranchReportSent: mockMarkSent,
        saveWorkspaceServiceReport: mockSaveReport,
      },
    );

    const participants = [
      { participantUid: "pub-001", displayName: "Alice Example", groupLabel: "Group 1", active: true },
      { participantUid: "pub:001", displayName: "Bob Colon", groupLabel: "Group 1", active: true },
      { participantUid: "pub 001", displayName: "Carol Space", groupLabel: "Group 2", active: true },
      { participantUid: "pub_001", displayName: "Dan Underscore", groupLabel: "Group 2", active: true },
      { participantUid: "pub.001!~*'()", displayName: "Eve Punctuation", groupLabel: "Group 3", active: true },
    ];

    const db = {
      system: {
        participants: { list: vi.fn(async () => participants) },
        service_reports: {
          list: vi.fn(async () => [
            {
              participantUid: "pub-001",
              year: 2026,
              month: 3,
              sharedInMinistry: true,
              auxiliaryPioneer: false,
              bibleStudies: 3,
              hoursTenths: 125,
              creditHoursTenths: 15,
              remarks: "Regular pioneer note",
              submittedBy: "secretary",
            },
          ]),
        },
        branch_report_submissions: { list: vi.fn(async () => []) },
      },
    };

    const html = renderToHtml(
      await WorkspaceReportsPage({ db, search: { year: "2026", month: "3" } }),
    );

    // Every id attribute on the page must be unique
    const allIds = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    expect(allIds.length).toBe(participants.length * 4 + 1); // 4 per publisher + #lateReportCount
    expect(new Set(allIds).size).toBe(allIds.length);

    for (const p of participants) {
      const expectedFields = [
        { name: "bibleStudies", label: "Bible studies" },
        { name: "hours", label: "Hours" },
        { name: "creditHours", label: "Credit hours" },
        { name: "remarks", label: "Secretary remarks (optional)" },
      ];
      for (const field of expectedFields) {
        const id = scopedFieldId(p.participantUid, field.name);
        expect(html).toContain(`<label for="${id}">${field.label}</label>`);
        expect(html).toContain(`<input id="${id}" name="${field.name}"`);
      }
    }

    // Preserve form attributes, values, action, and S-1 form ID
    expect(html).toContain('action="saveWorkspaceServiceReport"');
    expect(html).toContain('step="0.5"');
    expect(html).toContain('maxLength="1000"');
    expect(html).toContain('value="3"');
    expect(html).toContain('value="12.5"');
    expect(html).toContain('value="1.5"');
    expect(html).toContain('value="Regular pioneer note"');
    expect(html).toContain('id="lateReportCount"');
  });

  it("renders unique paired label/input IDs for pending proposal decline notes on /workspace/requests", async () => {
    const mockDecideNoticeProposal = { __action: "decideNoticeProposal" };
    const mockMarkAssignmentNoticeHandled = { __action: "markAssignmentNoticeHandled" };
    const mockRemoveAwayDate = { __action: "removeAwayDate" };

    const WorkspaceRequestsPage = await loadPageRenderer(
      "sp/app/workspace/requests/page.tsx",
      "WorkspaceRequestsPage",
      {
        scopedFieldId,
        WorkspaceSubnav: (props: Record<string, unknown>) =>
          h("nav", { className: "subnav-pills", "data-active": props.active }),
        useFormState: (action: unknown) => formStates.get(action) ?? emptyFormState(),
        decideNoticeProposal: mockDecideNoticeProposal,
        markAssignmentNoticeHandled: mockMarkAssignmentNoticeHandled,
        removeAwayDate: mockRemoveAwayDate,
        indexParticipantsById,
        lookupParticipantDisplayName,
      },
    );

    const proposals = [
      {
        proposalUid: "prop-001",
        title: "Hall cleaning reminder",
        category: "general",
        audienceType: "congregation",
        authorName: "Alice Example",
        body: "Please meet at 9am Saturday.",
        status: "waiting",
      },
      {
        proposalUid: "prop:001",
        title: "Parking update",
        category: "logistics",
        audienceType: "elders",
        authorName: "Bob Colon",
        body: "Overflow lot is open.",
        status: "waiting",
      },
      {
        proposalUid: "prop_001.a!~*'()",
        title: "",
        category: "field_service",
        audienceType: "pioneers",
        authorName: "Eve Punctuation",
        body: "Special campaign starts Monday.",
        status: "waiting",
      },
    ];

    const db = {
      system: {
        notice_proposals: { list: vi.fn(async () => proposals) },
        assignment_notices: { list: vi.fn(async () => []) },
        away_dates: { list: vi.fn(async () => []) },
        participants: { list: vi.fn(async () => []) },
      },
    };

    const html = renderToHtml(await WorkspaceRequestsPage({ db }));

    // Every id attribute on the page must be unique
    const allIds = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    expect(allIds.length).toBe(proposals.length);
    expect(new Set(allIds).size).toBe(allIds.length);

    for (const prop of proposals) {
      const expectedId = scopedFieldId(prop.proposalUid, "decisionNote");
      expect(html).toContain(`<label for="${expectedId}">Decline note (optional)</label>`);
      expect(html).toContain(
        `<input id="${expectedId}" type="text" name="decisionNote" maxLength="300" />`,
      );
      expect(html).toContain(
        `<input type="hidden" name="proposalUid" value="${prop.proposalUid}" />`,
      );
    }

    // Preserve form actions, hidden decision inputs, and omit redundant placeholder
    expect(html).toContain('action="decideNoticeProposal"');
    expect(html).toContain('<input type="hidden" name="decision" value="approve" />');
    expect(html).toContain('<input type="hidden" name="decision" value="decline" />');
    expect(html).not.toContain('placeholder="Optional decline note"');
  });
});

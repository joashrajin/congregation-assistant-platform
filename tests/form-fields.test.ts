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
} from "../sp/lib/form-fields";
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
    .replace(new RegExp(`export\\s+default\\s+(async\\s+)?function\\s+${exportName}`), `$1function ${exportName}`);

  const argNames = ["__h", "__Fragment", ...Object.keys(bindings)];
  const argVals = [h, FRAGMENT, ...Object.values(bindings)];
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
});

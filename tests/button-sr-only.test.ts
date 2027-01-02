import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { describe, expect, it, vi } from "vitest";
import { bindFieldA11y } from "../sp/lib/form-fields";
import {
  indexParticipantsById,
  lookupParticipantDisplayName,
} from "../sp/lib/participant-lookup";

interface VNode {
  type: string | symbol | ((props: Record<string, unknown>) => unknown);
  props: Record<string, unknown>;
}

const FRAGMENT = Symbol("Fragment");
const VOID_TAGS = new Set(["input", "br", "hr", "img", "meta", "link"]);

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

async function loadPageFn(
  relPath: string,
  fnName: string,
  bindings: Record<string, unknown>,
): Promise<(props: Record<string, unknown>) => Promise<unknown>> {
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
    .replace(new RegExp(`export\\s+default\\s+async\\s+function\\s+${fnName}`), `async function ${fnName}`);

  const AppShell = (props: Record<string, unknown>) => h(FRAGMENT, null, props.children);
  const allBindings = { AppShell, ...bindings };
  const argNames = ["__h", "__Fragment", ...Object.keys(allBindings)];
  const argValues = [h, FRAGMENT, ...Object.values(allBindings)];
  const factory = new Function(...argNames, `${body}\nreturn ${fnName};`);
  return factory(...argValues) as (props: Record<string, unknown>) => Promise<unknown>;
}

function extractButtons(html: string): Array<{ rawInnerHtml: string; accessibleName: string }> {
  const matches = Array.from(html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g));
  return matches.map((m) => {
    const rawInnerHtml = m[1] ?? "";
    const accessibleName = rawInnerHtml
      .replace(/<[^>]+>/g, "")
      .replaceAll("&amp;", "&")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replace(/\s+/g, " ")
      .trim();
    return { rawInnerHtml, accessibleName };
  });
}

function extractLinks(html: string): Array<{ href: string; rawInnerHtml: string; accessibleName: string }> {
  const matches = Array.from(html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g));
  return matches.map((m) => {
    const attrs = m[1] ?? "";
    const hrefMatch = attrs.match(/\bhref="([^"]*)"/);
    const href = (hrefMatch?.[1] ?? "").replaceAll("&amp;", "&");
    const rawInnerHtml = m[2] ?? "";
    const accessibleName = rawInnerHtml
      .replace(/<[^>]+>/g, "")
      .replaceAll("&amp;", "&")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replace(/\s+/g, " ")
      .trim();
    return { href, rawInnerHtml, accessibleName };
  });
}

const defaultUseFormState = () => ({ pending: false, error: null, result: null, values: {} });
const Link = (props: Record<string, unknown>) => h("a", props, props.children);
const WorkspaceSubnav = (props: Record<string, unknown>) =>
  h("nav", { className: "subnav-pills", "data-active": props.active });
const FieldError = () => null;

describe("sr-only utility and repeated button accessible names", () => {
  it("defines .sr-only in sp/app/site.css with visual-clipping properties and without hiding from AT", () => {
    const css = readFileSync(resolve(process.cwd(), "sp/app/site.css"), "utf8");
    const match = css.match(/\.sr-only\s*\{([^}]+)\}/);
    expect(match).not.toBeNull();
    const block = match![1] ?? "";
    expect(block).toContain("position: absolute");
    expect(block).toContain("width: 1px");
    expect(block).toContain("height: 1px");
    expect(block).toContain("overflow: hidden");
    expect(block).toContain("clip-path: inset(50%)");
    expect(block).toContain("white-space: nowrap");
    expect(block).not.toContain("display: none");
    expect(block).not.toContain("visibility: hidden");
  });

  it("gives every repeated button in admin/applications/page.tsx a unique accessible name with congregation context", async () => {
    const AdminApplicationsPage = await loadPageFn(
      "sp/app/admin/applications/page.tsx",
      "AdminApplicationsPage",
      {
        notFound: () => {
          throw new Error("notFound");
        },
        useFormState: defaultUseFormState,
        recordCongregationProvisioning: { __action: "recordCongregationProvisioning" },
        resendApplicationVerification: { __action: "resendApplicationVerification" },
        reviewApplication: { __action: "reviewApplication" },
        isPlatformMode: () => true,
        runCryptoSelfTest: () => ({
          dataKeyConfigured: true,
          tokenKeyConfigured: true,
          keysDistinct: true,
          roundTripVerified: true,
        }),
      },
    );

    const db = {
      congregation_applications: {
        list: vi.fn(async (opts?: { where?: { status?: string } }) => {
          if (opts?.where?.status === "pending_review") {
            return [
              {
                id: 1,
                congregationName: "Grace Congregation",
                requestedSlug: "grace",
                country: "US",
                timezone: "America/New_York",
                applicantName: "Pat Lee",
                applicantRole: "Coordinator",
                applicantEmail: "pat@example.org",
                coordinatorName: null,
                coordinatorEmail: null,
                agreementVersion: "v1",
                agreementAcceptedAt: "2026-06-01T00:00:00Z",
                verificationNotes: null,
              },
              {
                id: 2,
                congregationName: "Hope Congregation",
                requestedSlug: "hope",
                country: "US",
                timezone: "America/Chicago",
                applicantName: "Dana Kim",
                applicantRole: "Secretary",
                applicantEmail: "dana@example.org",
                coordinatorName: null,
                coordinatorEmail: null,
                agreementVersion: "v1",
                agreementAcceptedAt: "2026-06-02T00:00:00Z",
                verificationNotes: null,
              },
            ];
          }
          return [
            {
              id: 3,
              congregationName: "Harbor Congregation",
              requestedSlug: "harbor",
              applicantName: "Morgan Ray",
              applicantRole: "Elder",
              applicantEmail: "morgan@example.org",
              createdAt: "2026-06-03T00:00:00Z",
            },
            {
              id: 4,
              congregationName: "Valley Congregation",
              requestedSlug: "valley",
              applicantName: "Jamie Cruz",
              applicantRole: "Elder",
              applicantEmail: "jamie@example.org",
              createdAt: "2026-06-04T00:00:00Z",
            },
          ];
        }),
      },
      congregations: {
        list: vi.fn(async () => [
          {
            id: 10,
            name: "Pine Congregation",
            slug: "pine",
            status: "provisioning",
            country: "US",
            timezone: "America/Denver",
            spaceId: null,
            siteUrl: null,
          },
          {
            id: 11,
            name: "Oak Congregation",
            slug: "oak",
            status: "active",
            country: "US",
            timezone: "America/Los_Angeles",
            spaceId: "spc_123",
            siteUrl: "https://oak.example.org",
          },
        ]),
      },
      audit_events: {
        list: vi.fn(async () => []),
      },
    };

    const html = renderToHtml(await AdminApplicationsPage({ db }));
    const buttons = extractButtons(html);
    const names = buttons.map((b) => b.accessibleName);

    expect(names).toEqual([
      "Approve and queue Grace Congregation",
      "Decline Grace Congregation",
      "Approve and queue Hope Congregation",
      "Decline Hope Congregation",
      "Resend verification email for Harbor Congregation",
      "Decline Harbor Congregation",
      "Resend verification email for Valley Congregation",
      "Decline Valley Congregation",
      "Save provisioning details for Pine Congregation",
      "Save provisioning details for Oak Congregation",
    ]);
    expect(new Set(names).size).toBe(names.length);
    for (const btn of buttons) {
      expect(btn.rawInnerHtml).toMatch(/<span class="sr-only"> /);
    }
  });

  it("gives every Pause and Activate button in workspace/page.tsx a unique accessible name with p.displayName", async () => {
    const WorkspacePage = await loadPageFn("sp/app/workspace/page.tsx", "WorkspacePage", {
      WorkspaceSubnav,
      Link,
      useFormState: defaultUseFormState,
      home_url: () => "https://cong.example.org",
      FieldError,
      bindFieldA11y,
      createParticipant: { __action: "createParticipant" },
      saveWorkspaceSettings: { __action: "saveWorkspaceSettings" },
      toggleParticipantActive: { __action: "toggleParticipantActive" },
    });

    const db = {
      workspace_settings: { list: vi.fn(async () => []) },
      participants: {
        list: vi.fn(async () => [
          { id: 1, displayName: "Alex Rivera", roleKind: "elder", groupLabel: "Group 1", active: true },
          { id: 2, displayName: "Sam Chen", roleKind: "publisher", groupLabel: "Group 2", active: false },
          { id: 3, displayName: "Jordan Patel", roleKind: "secretary", groupLabel: null, active: true },
        ]),
      },
      meeting_weeks: { count: vi.fn(async () => 2) },
      mobile_devices: { list: vi.fn(async () => []) },
    };

    const html = renderToHtml(await WorkspacePage({ db }));
    const buttons = extractButtons(html);
    const names = buttons.map((b) => b.accessibleName);

    expect(names).toEqual([
      "Add person",
      "Pause Alex Rivera",
      "Activate Sam Chen",
      "Pause Jordan Patel",
      "Save settings",
    ]);
    expect(new Set(names).size).toBe(names.length);
    const toggleButtons = buttons.slice(1, 4);
    for (const btn of toggleButtons) {
      expect(btn.rawInnerHtml).toMatch(/<span class="sr-only"> /);
    }
  });

  it("gives Save assignment, Add part, and every Edit link in workspace/schedule/page.tsx unique accessible names with part.title and weekDate", async () => {
    const WorkspaceSchedulePage = await loadPageFn(
      "sp/app/workspace/schedule/page.tsx",
      "WorkspaceSchedulePage",
      {
        WorkspaceSubnav,
        f: { text: () => ({ optional: () => ({ kind: "text", optional: true }) }) },
        Link,
        useFormState: defaultUseFormState,
        indexParticipantsById,
        lookupParticipantDisplayName,
        addMeetingPart: { __action: "addMeetingPart" },
        assignMeetingPart: { __action: "assignMeetingPart" },
        createMeetingWeek: { __action: "createMeetingWeek" },
      },
    );

    const db = {
      meeting_weeks: {
        list: vi.fn(async () => [
          {
            id: 1,
            weekUid: "w1",
            weekDate: "JUNE 15",
            bibleReading: "Genesis 1-2",
            meetingDate: "2026-06-15",
            weekendDate: "2026-06-21",
          },
        ]),
      },
      meeting_parts: {
        list: vi.fn(async () => [
          {
            id: 10,
            partUid: "p10",
            weekId: 1,
            section: "treasures",
            partNumber: 1,
            title: "Treasures From God's Word",
            duration: 10,
            partType: "talk",
            requiresAssistant: false,
            assignedParticipantId: null,
            assistantParticipantId: null,
          },
          {
            id: 11,
            partUid: "p11",
            weekId: 1,
            section: "living",
            partNumber: 2,
            title: "Congregation Bible Study",
            duration: 30,
            partType: "bibleStudy",
            requiresAssistant: true,
            assignedParticipantId: null,
            assistantParticipantId: null,
          },
        ]),
      },
      participants: {
        list: vi.fn(async () => [{ id: 1, displayName: "Alex Rivera", active: true }]),
      },
    };

    const html = renderToHtml(await WorkspaceSchedulePage({ db, search: { week: "1", part: "10" } }));
    const buttons = extractButtons(html);
    const names = buttons.map((b) => b.accessibleName);

    expect(names).toEqual([
      "Create week",
      "Save assignment for Treasures From God's Word, JUNE 15",
      "Add part for JUNE 15",
    ]);
    expect(new Set(names).size).toBe(names.length);
    for (const btn of buttons.slice(1)) {
      expect(btn.rawInnerHtml).toMatch(/<span class="sr-only"> /);
    }

    const editLinks = extractLinks(html).filter((l) => l.href.includes("&part="));
    expect(editLinks.map((l) => ({ href: l.href, accessibleName: l.accessibleName }))).toEqual([
      {
        href: "/workspace/schedule?week=1&part=10",
        accessibleName: "Edit Treasures From God's Word for JUNE 15",
      },
      {
        href: "/workspace/schedule?week=1&part=11",
        accessibleName: "Edit Congregation Bible Study for JUNE 15",
      },
    ]);
    expect(new Set(editLinks.map((l) => l.accessibleName)).size).toBe(editLinks.length);
    for (const link of editLinks) {
      expect(link.rawInnerHtml).toMatch(/<span class="sr-only"> /);
    }
  });

  it("gives every Revoke code and Disconnect device button in workspace/devices/page.tsx unique accessible names", async () => {
    const WorkspaceDevicesPage = await loadPageFn(
      "sp/app/workspace/devices/page.tsx",
      "WorkspaceDevicesPage",
      {
        WorkspaceSubnav,
        Link,
        useFormState: defaultUseFormState,
        home_url: () => "https://cong.example.org",
        indexParticipantsById,
        lookupParticipantDisplayName,
        createMobilePairingCode: { __action: "createMobilePairingCode" },
        revokeMobileDevice: { __action: "revokeMobileDevice" },
        revokePairingCode: { __action: "revokePairingCode" },
      },
    );

    const db = {
      participants: {
        list: vi.fn(async () => [
          { id: 1, displayName: "Alex Rivera", roleKind: "elder", active: true },
          { id: 2, displayName: "Sam Chen", roleKind: "publisher", active: true },
        ]),
      },
      mobile_pairing_grants: {
        list: vi.fn(async () => [
          { id: 100, participantId: 1, clientType: "android", mode: "full", expiresAt: "2026-06-16T00:00:00Z", consumedAt: null, revokedAt: null },
          { id: 101, participantId: 99, clientType: "web", mode: "readonly", expiresAt: "2026-06-16T01:00:00Z", consumedAt: null, revokedAt: null },
        ]),
      },
      mobile_devices: {
        list: vi.fn(async () => [
          { id: 200, participantId: 1, deviceName: "Pixel 9", platform: "android", mode: "full", appVersion: "2.1.0", lastSeenAt: null, revokedAt: null },
          { id: 201, participantId: 2, deviceName: "iPad Air", platform: "web", mode: "full", appVersion: "2.1.0", lastSeenAt: null, revokedAt: null },
        ]),
      },
    };

    const html = renderToHtml(await WorkspaceDevicesPage({ db }));
    const buttons = extractButtons(html);
    const names = buttons.map((b) => b.accessibleName);

    expect(names).toEqual([
      "Create one-time code",
      "Revoke code for Alex Rivera",
      "Revoke code for Participant #99",
      "Disconnect device Pixel 9",
      "Disconnect device iPad Air",
    ]);
    expect(new Set(names).size).toBe(names.length);
    for (const btn of buttons.slice(1)) {
      expect(btn.rawInnerHtml).toMatch(/<span class="sr-only"> /);
    }
  });
});

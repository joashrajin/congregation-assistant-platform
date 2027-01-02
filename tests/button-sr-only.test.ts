import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { describe, expect, it, vi } from "vitest";
import { ActionButton } from "../sp/components/ActionButton";
import { DataTable } from "../sp/components/DataTable";
import { StatusResultCard } from "../sp/components/StatusResultCard";
import { bindFieldA11y, scopedFieldId } from "../sp/lib/form-fields";
import {
  buildServiceYearAttendance,
  computeMeetingSlotsForMonth,
  currentServiceYearFor,
} from "../sp/lib/mobile-attendance";
import {
  SHEPHERDING_NOTE_PURPOSE,
  decryptProtectedText,
} from "../sp/lib/mobile-care-and-witnessing";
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
  getMergedShiftBookedParticipants,
  loadWitnessingBookingsByShift,
  participantUidKey,
} from "../sp/lib/witnessing-bookings";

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
  const allBindings = { AppShell, ActionButton, ...bindings };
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

function extractInputsByName(
  html: string,
  name: string,
): Array<{ rawTag: string; ariaLabel: string | null }> {
  const matches = Array.from(html.matchAll(/<input\b([^>]*)\/?>/g));
  const out: Array<{ rawTag: string; ariaLabel: string | null }> = [];
  for (const m of matches) {
    const attrs = m[1] ?? "";
    const nameMatch = attrs.match(/\bname="([^"]*)"/);
    if (nameMatch?.[1] !== name) continue;
    const ariaMatch = attrs.match(/\baria-label="([^"]*)"/);
    const ariaLabel = ariaMatch?.[1]
      ? ariaMatch[1]
          .replaceAll("&amp;", "&")
          .replaceAll("&lt;", "<")
          .replaceAll("&gt;", ">")
          .replaceAll("&quot;", '"')
      : null;
    out.push({ rawTag: m[0] ?? "", ariaLabel });
  }
  return out;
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

  it("renders ActionButton with native button semantics, leading visible text, and optional sr-only context", () => {
    const withContextHtml = renderToHtml(
      ActionButton({
        label: "Disconnect",
        srContext: "Grace Hall",
        className: "button button-danger button-full",
        name: "action",
        value: "disconnect",
      }),
    );
    expect(withContextHtml).toBe(
      '<button type="submit" class="button button-danger button-full" name="action" value="disconnect">Disconnect<span class="sr-only"> Grace Hall</span></button>',
    );
    const withContextButtons = extractButtons(withContextHtml);
    expect(withContextButtons).toHaveLength(1);
    expect(withContextButtons[0]!.accessibleName).toBe("Disconnect Grace Hall");
    expect(withContextButtons[0]!.accessibleName.startsWith("Disconnect")).toBe(true);

    const withoutContextHtml = renderToHtml(
      ActionButton({
        label: "Save",
        className: "btn",
        type: "button",
        disabled: true,
      }),
    );
    expect(withoutContextHtml).toBe('<button type="button" class="btn" disabled>Save</button>');
    expect(withoutContextHtml).not.toContain("sr-only");

    const blankContextHtml = renderToHtml(
      ActionButton({
        label: "Delete",
        srContext: "   ",
        className: "btn btn-secondary",
      }),
    );
    expect(blankContextHtml).toBe('<button type="submit" class="btn btn-secondary">Delete</button>');
    expect(blankContextHtml).not.toContain("sr-only");
  });

  it("gives every repeated button in workspace/care/page.tsx a unique accessible name", async () => {
    const WorkspaceCarePage = await loadPageFn("sp/app/workspace/care/page.tsx", "WorkspaceCarePage", {
      WorkspaceSubnav,
      useFormState: defaultUseFormState,
      createShepherdingCall: { __action: "createShepherdingCall" },
      deleteShepherdingCall: { __action: "deleteShepherdingCall" },
      resolveEmergencyDeletionRequest: { __action: "resolveEmergencyDeletionRequest" },
      readValidConfiguredKeys: () => null,
      SHEPHERDING_NOTE_PURPOSE,
      decryptProtectedText,
      parseStringListJson,
    });

    const db = {
      system: {
        shepherding_calls: {
          list: vi.fn(async () => [
            {
              callUid: "call-1",
              scheduledDate: "2026-06-15",
              status: "planned",
              groupLabel: "Group 1",
              elderOneName: "Alex Rivera",
              elderTwoName: null,
              notesEncrypted: "",
              skipReason: null,
            },
            {
              callUid: "call-2",
              scheduledDate: "2026-06-22",
              status: "completed",
              groupLabel: "Group 2",
              elderOneName: "Sam Chen",
              elderTwoName: null,
              notesEncrypted: "",
              skipReason: null,
            },
          ]),
        },
        emergency_families: { list: vi.fn(async () => []) },
        emergency_deletion_requests: {
          list: vi.fn(async () => [
            {
              requestUid: "req-1",
              familyUid: "fam-1",
              requestedByName: "Alex Rivera",
              reason: "Moved away",
              status: "open",
            },
            {
              requestUid: "req-2",
              familyUid: "fam-2",
              requestedByName: "Sam Chen",
              reason: "Duplicate entry",
              status: "open",
            },
          ]),
        },
      },
    };

    const html = renderToHtml(await WorkspaceCarePage({ db }));
    const buttons = extractButtons(html);
    const names = buttons.map((b) => b.accessibleName);

    expect(names).toEqual([
      "Save call entry",
      "Delete 2026-06-15 Group 1",
      "Delete 2026-06-22 Group 2",
      "Approve & purge request req-1 by Alex Rivera",
      "Decline (keep) request req-1 by Alex Rivera",
      "Approve & purge request req-2 by Sam Chen",
      "Decline (keep) request req-2 by Sam Chen",
    ]);
    expect(new Set(names).size).toBe(names.length);
    for (const btn of buttons.slice(1)) {
      expect(btn.rawInnerHtml).toMatch(/<span class="sr-only"> /);
    }
  });

  it("gives every repeated button in workspace/field-service/page.tsx a unique accessible name", async () => {
    const WorkspaceFieldServicePage = await loadPageFn(
      "sp/app/workspace/field-service/page.tsx",
      "WorkspaceFieldServicePage",
      {
        WorkspaceSubnav,
        useFormState: defaultUseFormState,
        createWorkspaceFieldServiceArrangement: { __action: "createWorkspaceFieldServiceArrangement" },
        createWorkspaceGroupVisit: { __action: "createWorkspaceGroupVisit" },
        deleteWorkspaceFieldServiceArrangement: { __action: "deleteWorkspaceFieldServiceArrangement" },
        deleteWorkspaceGroupVisit: { __action: "deleteWorkspaceGroupVisit" },
      },
    );

    const db = {
      system: {
        field_service_arrangements: {
          list: vi.fn(async () => [
            {
              arrangementUid: "arr-1",
              weekday: 6,
              startTime: "09:00",
              meetingType: "weekend",
              groupLabel: "Group 1",
              locationLabel: "Kingdom Hall",
              locationNotes: null,
            },
            {
              arrangementUid: "arr-2",
              weekday: 0,
              startTime: "10:00",
              meetingType: "weekend",
              groupLabel: "Group 2",
              locationLabel: "North Park",
              locationNotes: null,
            },
          ]),
        },
        field_service_dates: { list: vi.fn(async () => []) },
        group_visits: {
          list: vi.fn(async () => [
            {
              visitUid: "vis-1",
              visitDate: "2026-06-20",
              endDate: "2026-06-20",
              groupLabel: "Group 1",
              status: "scheduled",
              overseerName: "Alex Rivera",
              notes: null,
            },
            {
              visitUid: "vis-2",
              visitDate: "2026-06-27",
              endDate: "2026-06-27",
              groupLabel: "Group 2",
              status: "scheduled",
              overseerName: "Sam Chen",
              notes: null,
            },
          ]),
        },
      },
    };

    const html = renderToHtml(await WorkspaceFieldServicePage({ db }));
    const buttons = extractButtons(html);
    const names = buttons.map((b) => b.accessibleName);

    expect(names).toEqual([
      "Add arrangement",
      "Delete Saturday 09:00 Group 1",
      "Delete Sunday 10:00 Group 2",
      "Save group visit",
      "Delete 2026-06-20 Group 1",
      "Delete 2026-06-27 Group 2",
    ]);
    expect(new Set(names).size).toBe(names.length);
    for (const btn of [buttons[1]!, buttons[2]!, buttons[4]!, buttons[5]!]) {
      expect(btn.rawInnerHtml).toMatch(/<span class="sr-only"> /);
    }
  });

  it("gives every repeated button in workspace/requests/page.tsx a unique accessible name", async () => {
    const WorkspaceRequestsPage = await loadPageFn(
      "sp/app/workspace/requests/page.tsx",
      "WorkspaceRequestsPage",
      {
        WorkspaceSubnav,
        useFormState: defaultUseFormState,
        decideNoticeProposal: { __action: "decideNoticeProposal" },
        markAssignmentNoticeHandled: { __action: "markAssignmentNoticeHandled" },
        removeAwayDate: { __action: "removeAwayDate" },
        indexParticipantsById,
        lookupParticipantDisplayName,
      },
    );

    const db = {
      system: {
        notice_proposals: {
          list: vi.fn(async () => [
            {
              proposalUid: "prop-1",
              title: "Cleaning reminder",
              category: "general",
              audienceType: "all",
              authorName: "Alex Rivera",
              body: "Please help after the meeting.",
              status: "waiting",
            },
            {
              proposalUid: "prop-2",
              title: "",
              category: "schedules",
              audienceType: "elders",
              authorName: "Sam Chen",
              body: "Schedule update.",
              status: "waiting",
            },
          ]),
        },
        assignment_notices: {
          list: vi.fn(async () => [
            {
              noticeUid: "an-1",
              participantName: "Alex Rivera",
              kind: "midweek",
              date: "2026-06-15",
              target: "Treasures",
              part: "Bible Reading",
              reason: "Travelling",
              status: "open",
            },
            {
              noticeUid: "an-2",
              participantName: "Sam Chen",
              kind: "weekend",
              date: null,
              target: "Watchtower",
              part: "",
              reason: "Illness",
              status: "open",
            },
          ]),
        },
        away_dates: {
          list: vi.fn(async () => [
            {
              awayKey: "away-1",
              participantId: 1,
              startDate: "2026-06-20",
              endDate: "2026-06-25",
              note: "Trip",
            },
            {
              awayKey: "away-2",
              participantId: 2,
              startDate: "2026-07-01",
              endDate: "2026-07-05",
              note: "Family visit",
            },
          ]),
        },
        participants: {
          list: vi.fn(async () => [
            { id: 1, displayName: "Alex Rivera" },
            { id: 2, displayName: "Sam Chen" },
          ]),
        },
      },
    };

    const html = renderToHtml(await WorkspaceRequestsPage({ db }));
    const buttons = extractButtons(html);
    const names = buttons.map((b) => b.accessibleName);

    expect(names).toEqual([
      "Approve & publish Cleaning reminder by Alex Rivera",
      "Decline Cleaning reminder by Alex Rivera",
      "Approve & publish schedules by Sam Chen",
      "Decline schedules by Sam Chen",
      "Mark handled Alex Rivera 2026-06-15 Treasures",
      "Mark handled Sam Chen Watchtower",
      "Remove Alex Rivera 2026-06-20",
      "Remove Sam Chen 2026-07-01",
    ]);
    expect(new Set(names).size).toBe(names.length);
    for (const btn of buttons) {
      expect(btn.rawInnerHtml).toMatch(/<span class="sr-only"> /);
    }
  });

  it("gives every repeated Save button in workspace/attendance/page.tsx a unique accessible name", async () => {
    const WorkspaceAttendancePage = await loadPageFn(
      "sp/app/workspace/attendance/page.tsx",
      "WorkspaceAttendancePage",
      {
        WorkspaceSubnav,
        scopedFieldId,
        f: { text: () => ({ optional: () => ({}) }) },
        Link,
        useFormState: defaultUseFormState,
        buildServiceYearAttendance,
        computeMeetingSlotsForMonth,
        currentServiceYearFor,
        addDaysIso,
        saveWorkspaceAttendance: { __action: "saveWorkspaceAttendance" },
        saveWorkspaceMemorial: { __action: "saveWorkspaceMemorial" },
      },
    );

    const db = {
      system: {
        workspace_settings: {
          list: vi.fn(async () => [{ midweekMeetingDay: "thursday", weekendMeetingDay: "sunday" }]),
        },
        special_events: { list: vi.fn(async () => []) },
        attendance_records: { list: vi.fn(async () => []) },
        memorial_attendance: { list: vi.fn(async () => []) },
      },
    };

    const html = renderToHtml(
      await WorkspaceAttendancePage({ db, search: { year: "2026", month: "6" } }),
    );
    const buttons = extractButtons(html);
    const slotButtons = buttons.slice(0, -1);
    const names = buttons.map((b) => b.accessibleName);

    expect(slotButtons.length).toBeGreaterThanOrEqual(8);
    expect(new Set(names).size).toBe(names.length);
    expect(names[names.length - 1]).toBe("Save Memorial counts");
    for (const btn of slotButtons) {
      expect(btn.accessibleName).toMatch(/^Save \d{4}-\d{2}-\d{2} (Midweek|Weekend)$/);
      expect(btn.rawInnerHtml).toMatch(/<span class="sr-only"> /);
    }
  });

  it("gives every repeated Save report button in workspace/reports/page.tsx a unique accessible name", async () => {
    const WorkspaceReportsPage = await loadPageFn(
      "sp/app/workspace/reports/page.tsx",
      "WorkspaceReportsPage",
      {
        WorkspaceSubnav,
        scopedFieldId,
        f: { text: () => ({ optional: () => ({}) }) },
        Link,
        useFormState: defaultUseFormState,
        buildBranchReportSummary,
        buildPeriodKey,
        computeMonthlyS1Totals,
        monthName,
        previousMonthPeriod,
        tenthsToHours,
        markBranchReportSent: { __action: "markBranchReportSent" },
        saveWorkspaceServiceReport: { __action: "saveWorkspaceServiceReport" },
      },
    );

    const db = {
      system: {
        participants: {
          list: vi.fn(async () => [
            { participantUid: "pub-1", displayName: "Alex Rivera", groupLabel: "Group 1", active: true },
            { participantUid: "pub-2", displayName: "Sam Chen", groupLabel: "Group 2", active: true },
          ]),
        },
        service_reports: { list: vi.fn(async () => []) },
        branch_report_submissions: { list: vi.fn(async () => []) },
      },
    };

    const html = renderToHtml(
      await WorkspaceReportsPage({ db, search: { year: "2026", month: "6" } }),
    );
    const buttons = extractButtons(html);
    const names = buttons.map((b) => b.accessibleName);

    expect(names).toEqual([
      "Mark S-1 sent",
      "Save report for Alex Rivera",
      "Save report for Sam Chen",
    ]);
    expect(new Set(names).size).toBe(names.length);
    for (const btn of buttons.slice(1)) {
      expect(btn.rawInnerHtml).toMatch(/<span class="sr-only"> /);
    }
  });

  it("gives every repeated button in workspace/notices/page.tsx a unique accessible name", async () => {
    const WorkspaceNoticesPage = await loadPageFn(
      "sp/app/workspace/notices/page.tsx",
      "WorkspaceNoticesPage",
      {
        DataTable,
        WorkspaceSubnav,
        useFormState: defaultUseFormState,
        eventTypeLabel,
        createWorkspaceSpecialEvent: { __action: "createWorkspaceSpecialEvent" },
        deleteWorkspaceSpecialEvent: { __action: "deleteWorkspaceSpecialEvent" },
        postWorkspaceNotice: { __action: "postWorkspaceNotice" },
        toggleWorkspaceNoticePin: { __action: "toggleWorkspaceNoticePin" },
        turnOffWorkspaceNotice: { __action: "turnOffWorkspaceNotice" },
      },
    );

    const db = {
      system: {
        notices: {
          list: vi.fn(async () => [
            {
              noticeUid: "n-1",
              title: "Assembly reminder",
              category: "general",
              audienceType: "all",
              body: "Doors open at 8:30.",
              authorName: "Alex Rivera",
              isPinned: true,
              isStanding: false,
              expiresAt: "2026-07-01T00:00:00Z",
              turnedOffAt: null,
            },
            {
              noticeUid: "n-2",
              title: "",
              category: "accounts",
              audienceType: "elders",
              body: "Monthly accounts ready.",
              authorName: "Sam Chen",
              isPinned: false,
              isStanding: true,
              expiresAt: "2026-08-01T00:00:00Z",
              turnedOffAt: null,
            },
          ]),
        },
        special_events: {
          list: vi.fn(async () => [
            {
              eventUid: "ev-1",
              eventType: "assembly",
              label: "Circuit Assembly",
              startDate: "2026-07-04",
              endDate: "2026-07-04",
              cancelsMidweek: false,
              cancelsWeekend: true,
            },
            {
              eventUid: "ev-2",
              eventType: "convention",
              label: "Regional Convention",
              startDate: "2026-08-14",
              endDate: "2026-08-16",
              cancelsMidweek: true,
              cancelsWeekend: true,
            },
          ]),
        },
      },
    };

    const html = renderToHtml(await WorkspaceNoticesPage({ db }));
    const buttons = extractButtons(html);
    const names = buttons.map((b) => b.accessibleName);

    expect(names).toEqual([
      "Publish notice",
      "Unpin Assembly reminder",
      "Turn off Assembly reminder",
      "Pin accounts",
      "Turn off accounts",
      "Save special event",
      "Delete Circuit Assembly 2026-07-04",
      "Delete Regional Convention 2026-08-14",
    ]);
    expect(new Set(names).size).toBe(names.length);
    for (const btn of [...buttons.slice(1, 5), ...buttons.slice(6)]) {
      expect(btn.rawInnerHtml).toMatch(/<span class="sr-only"> /);
    }
  });

  it("gives every repeated button in workspace/pioneers/page.tsx a unique accessible name", async () => {
    const WorkspacePioneersPage = await loadPageFn(
      "sp/app/workspace/pioneers/page.tsx",
      "WorkspacePioneersPage",
      {
        WorkspaceSubnav,
        useFormState: defaultUseFormState,
        decideWorkspaceAuxiliaryApplication: { __action: "decideWorkspaceAuxiliaryApplication" },
        setWorkspacePioneerStatus: { __action: "setWorkspacePioneerStatus" },
        indexParticipantsById,
        lookupParticipantDisplayName,
      },
    );

    const db = {
      system: {
        participants: {
          list: vi.fn(async () => [
            { id: 1, participantUid: "p-1", displayName: "Alex Rivera", active: true },
            { id: 2, participantUid: "p-2", displayName: "Sam Chen", active: true },
          ]),
        },
        pioneer_profiles: { list: vi.fn(async () => []) },
        auxiliary_pioneer_applications: {
          list: vi.fn(async () => [
            { applicationUid: "app-1", participantId: 1, year: 2026, month: 7, continuous: false, status: "open" },
            { applicationUid: "app-2", participantId: 2, year: 2026, month: 8, continuous: true, status: "open" },
          ]),
        },
        pioneer_hour_entries: { list: vi.fn(async () => []) },
        pioneer_hour_goals: { list: vi.fn(async () => []) },
      },
    };

    const html = renderToHtml(await WorkspacePioneersPage({ db }));
    const buttons = extractButtons(html);
    const names = buttons.map((b) => b.accessibleName);

    expect(names).toEqual([
      "Approve Alex Rivera 2026-07",
      "Decline Alex Rivera 2026-07",
      "Approve Sam Chen 2026-08",
      "Decline Sam Chen 2026-08",
      "Save status",
    ]);
    expect(new Set(names).size).toBe(names.length);
    for (const btn of buttons.slice(0, 4)) {
      expect(btn.rawInnerHtml).toMatch(/<span class="sr-only"> /);
    }
  });

  it("gives every repeated button in workspace/talks/page.tsx a unique accessible name", async () => {
    const WorkspaceTalksPage = await loadPageFn(
      "sp/app/workspace/talks/page.tsx",
      "WorkspaceTalksPage",
      {
        WorkspaceSubnav,
        useFormState: defaultUseFormState,
        createWorkspaceAwayTalk: { __action: "createWorkspaceAwayTalk" },
        createWorkspacePublicTalk: { __action: "createWorkspacePublicTalk" },
        deleteWorkspaceAwayTalk: { __action: "deleteWorkspaceAwayTalk" },
        deleteWorkspacePublicTalk: { __action: "deleteWorkspacePublicTalk" },
        toggleWorkspacePublicTalkDraft: { __action: "toggleWorkspacePublicTalkDraft" },
      },
    );

    const db = {
      system: {
        public_talks: {
          list: vi.fn(async () => [
            {
              talkUid: "pt-1",
              talkDate: "2026-06-21",
              outlineNumber: 42,
              title: "Keep Your Integrity",
              speakerName: "Alex Rivera",
              speakerCongregation: "Grace Hall",
              songNumber: 12,
              chairmanName: null,
              watchtowerReaderName: null,
              hospitalityGroup: null,
              isDraft: true,
            },
            {
              talkUid: "pt-2",
              talkDate: "2026-06-28",
              outlineNumber: null,
              title: "",
              speakerName: "Sam Chen",
              speakerCongregation: "Hope Hall",
              songNumber: null,
              chairmanName: null,
              watchtowerReaderName: null,
              hospitalityGroup: null,
              isDraft: false,
            },
          ]),
        },
        away_talks: {
          list: vi.fn(async () => [
            {
              awayTalkUid: "at-1",
              talkDate: "2026-07-05",
              speakerName: "Alex Rivera",
              hostCongregation: "Valley Congregation",
              outlineNumber: 18,
              title: "Walk With God",
            },
            {
              awayTalkUid: "at-2",
              talkDate: "2026-07-12",
              speakerName: "Sam Chen",
              hostCongregation: "Harbor Congregation",
              outlineNumber: null,
              title: "",
            },
          ]),
        },
      },
    };

    const html = renderToHtml(await WorkspaceTalksPage({ db }));
    const buttons = extractButtons(html);
    const names = buttons.map((b) => b.accessibleName);

    expect(names).toEqual([
      "Add public talk",
      "Publish 2026-06-21 Keep Your Integrity",
      "Delete 2026-06-21 Keep Your Integrity",
      "Set draft 2026-06-28 Untitled talk",
      "Delete 2026-06-28 Untitled talk",
      "Add away talk",
      "Delete 2026-07-05 Alex Rivera",
      "Delete 2026-07-12 Sam Chen",
    ]);
    expect(new Set(names).size).toBe(names.length);
    for (const btn of [...buttons.slice(1, 5), ...buttons.slice(6)]) {
      expect(btn.rawInnerHtml).toMatch(/<span class="sr-only"> /);
    }
  });

  it("gives every repeated button and worked-date input in workspace/territories/page.tsx unique accessible names", async () => {
    const WorkspaceTerritoriesPage = await loadPageFn(
      "sp/app/workspace/territories/page.tsx",
      "WorkspaceTerritoriesPage",
      {
        WorkspaceSubnav,
        useFormState: defaultUseFormState,
        decideWorkspaceTerritoryRequest: { __action: "decideWorkspaceTerritoryRequest" },
        issueWorkspaceTerritory: { __action: "issueWorkspaceTerritory" },
        returnWorkspaceTerritory: { __action: "returnWorkspaceTerritory" },
      },
    );

    const db = {
      system: {
        territories: {
          list: vi.fn(async () => [
            {
              territoryUid: "t-1",
              code: "T-01",
              label: "North District",
              category: "residential",
              assigneeName: "Alex Rivera",
              checkedOutDate: "2026-06-01",
              dueDate: "2026-10-01",
              lastWorkedDate: null,
            },
            {
              territoryUid: "t-2",
              code: "T-02",
              label: "South Quarter",
              category: "business",
              assigneeName: "Sam Chen",
              checkedOutDate: "2026-06-05",
              dueDate: null,
              lastWorkedDate: null,
            },
          ]),
        },
        territory_requests: {
          list: vi.fn(async () => [
            {
              requestUid: "tr-1",
              participantName: "Alex Rivera",
              territoryUid: "T-03",
              note: "Weekend ministry",
              status: "open",
            },
            {
              requestUid: "tr-2",
              participantName: "Sam Chen",
              territoryUid: null,
              note: "",
              status: "open",
            },
          ]),
        },
        participants: {
          list: vi.fn(async () => [
            { participantUid: "p-1", displayName: "Alex Rivera", active: true },
          ]),
        },
      },
    };

    const html = renderToHtml(await WorkspaceTerritoriesPage({ db }));
    const buttons = extractButtons(html);
    const names = buttons.map((b) => b.accessibleName);

    expect(names).toEqual([
      "Approve Alex Rivera T-03",
      "Decline Alex Rivera T-03",
      "Approve Sam Chen",
      "Decline Sam Chen",
      "Return T-01 North District",
      "Return T-02 South Quarter",
    ]);
    expect(new Set(names).size).toBe(names.length);
    for (const btn of buttons) {
      expect(btn.rawInnerHtml).toMatch(/<span class="sr-only"> /);
    }

    const workedInputs = extractInputsByName(html, "workedDate");
    expect(workedInputs.map((i) => i.ariaLabel)).toEqual([
      "Worked date for T-01 North District",
      "Worked date for T-02 South Quarter",
    ]);
  });

  it("gives every repeated button in workspace/witnessing/page.tsx a unique accessible name", async () => {
    const WorkspaceWitnessingPage = await loadPageFn(
      "sp/app/workspace/witnessing/page.tsx",
      "WorkspaceWitnessingPage",
      {
        WorkspaceSubnav,
        useFormState: defaultUseFormState,
        cancelWitnessingBooking: { __action: "cancelWitnessingBooking" },
        createWitnessingShift: { __action: "createWitnessingShift" },
        deleteWitnessingShift: { __action: "deleteWitnessingShift" },
        getMergedShiftBookedParticipants,
        loadWitnessingBookingsByShift,
        participantUidKey,
      },
    );

    const db = {
      system: {
        public_witnessing_shifts: {
          list: vi.fn(async () => [
            {
              shiftUid: "s-1",
              locationLabel: "Main Square",
              shiftDate: "2026-06-20",
              startTime: "09:00",
              endTime: "11:00",
              capacity: 2,
              bookedJson: "[]",
              active: true,
            },
            {
              shiftUid: "s-2",
              locationLabel: "Harbour Walk",
              shiftDate: "2026-06-21",
              startTime: "13:00",
              endTime: "15:00",
              capacity: 2,
              bookedJson: "[]",
              active: true,
            },
          ]),
        },
        public_witnessing_bookings: {
          list: vi.fn(async () => [
            { shiftUid: "s-1", slotIndex: 0, participantUid: "p-1" },
            { shiftUid: "s-1", slotIndex: 1, participantUid: "p-2" },
            { shiftUid: "s-2", slotIndex: 0, participantUid: "p-1" },
            { shiftUid: "s-2", slotIndex: 1, participantUid: "p-2" },
          ]),
        },
        participants: {
          list: vi.fn(async () => [
            { participantUid: "p-1", displayName: "Alex Rivera" },
            { participantUid: "p-2", displayName: "Sam Chen" },
          ]),
        },
      },
    };

    const html = renderToHtml(await WorkspaceWitnessingPage({ db }));
    const buttons = extractButtons(html);
    const names = buttons.map((b) => b.accessibleName);

    expect(names).toEqual([
      "Add shift",
      "Delete shift Main Square 2026-06-20 09:00",
      "Cancel booking for Alex Rivera at Main Square 2026-06-20 09:00",
      "Cancel booking for Sam Chen at Main Square 2026-06-20 09:00",
      "Delete shift Harbour Walk 2026-06-21 13:00",
      "Cancel booking for Alex Rivera at Harbour Walk 2026-06-21 13:00",
      "Cancel booking for Sam Chen at Harbour Walk 2026-06-21 13:00",
    ]);
    expect(new Set(names).size).toBe(names.length);
    for (const btn of buttons.slice(1)) {
      expect(btn.rawInnerHtml).toMatch(/<span class="sr-only"> /);
    }
  });

  it("gives all 5 repeated button types in workspace/hall/page.tsx unique accessible names", async () => {
    const WorkspaceHallPage = await loadPageFn(
      "sp/app/workspace/hall/page.tsx",
      "WorkspaceHallPage",
      {
        StatusResultCard,
        WorkspaceSubnav,
        Link,
        useFormState: defaultUseFormState,
        assignHallDutyLocalGroup: { __action: "assignHallDutyLocalGroup" },
        createHallBridgePairingCode: { __action: "createHallBridgePairingCode" },
        createOrRotateHallRotaLink: { __action: "createOrRotateHallRotaLink" },
        disableHallRotaLink: { __action: "disableHallRotaLink" },
        joinHallBridge: { __action: "joinHallBridge" },
        reassignHallBridgeHolder: { __action: "reassignHallBridgeHolder" },
        revokeHallBridgePeer: { __action: "revokeHallBridgePeer" },
        syncHallBridgeNow: { __action: "syncHallBridgeNow" },
        syncHallRotaLink: { __action: "syncHallRotaLink" },
      },
    );

    const db = {
      system: {
        hall_bridge_peers: {
          list: vi.fn(async () => [
            {
              id: 1,
              peerId: "grace-hall",
              displayName: "Grace Hall",
              role: "host",
              platform: "spacefast",
              hallName: "Riverside Hall",
              lastSyncAt: "2026-06-15T10:00:00Z",
              revokedAt: null,
            },
            {
              id: 2,
              peerId: "hope-hall",
              displayName: "Hope Hall",
              role: "host",
              platform: "wordpress",
              hallName: "Riverside Hall",
              lastSyncAt: null,
              revokedAt: null,
            },
          ]),
        },
        hall_bridge_duties: {
          list: vi.fn(async () => [
            {
              id: 10,
              hallUid: "hall-1",
              dutyKey: "2026-06-15:cleaning",
              weekStart: "2026-06-15",
              duty: "cleaning",
              holderPeerId: "grace-hall",
              localGroupLabel: "Group 1",
              rowVersion: 1,
            },
            {
              id: 11,
              hallUid: "hall-1",
              dutyKey: "2026-06-22:gardening",
              weekStart: "2026-06-22",
              duty: "gardening",
              holderPeerId: "hope-hall",
              localGroupLabel: null,
              rowVersion: 2,
            },
          ]),
        },
        hall_bridge_cards: {
          list: vi.fn(async () => [
            {
              id: 20,
              bridgeCardId: "card-1",
              code: "M-01",
              title: "Roof inspection",
              defaultHolderPeerId: "grace-hall",
              rowVersion: 1,
              isHighRisk: true,
            },
            {
              id: 21,
              bridgeCardId: "card-2",
              code: "M-02",
              title: "HVAC filters",
              defaultHolderPeerId: "hope-hall",
              rowVersion: 1,
              isHighRisk: false,
            },
          ]),
        },
        hall_bridge_assignments: {
          list: vi.fn(async () => [
            {
              id: 30,
              bridgeAssignmentId: "asg-1",
              code: "M-01",
              scheduledMonth: "2026-07",
              holderPeerId: "grace-hall",
              previousHolderPeerId: null,
              rowVersion: 1,
              status: "scheduled",
            },
            {
              id: 31,
              bridgeAssignmentId: "asg-2",
              code: "M-02",
              scheduledMonth: "2026-08",
              holderPeerId: "hope-hall",
              previousHolderPeerId: "grace-hall",
              rowVersion: 2,
              status: "scheduled",
            },
          ]),
        },
        hall_rota_links: { list: vi.fn(async () => []) },
      },
    };

    const html = renderToHtml(await WorkspaceHallPage({ db }));
    const buttons = extractButtons(html);
    const names = buttons.map((b) => b.accessibleName);

    expect(names).toEqual([
      "Join shared hall",
      "Pull rota now",
      "Create view-only link",
      "Generate pairing code",
      "Sync now Grace Hall",
      "Disconnect Grace Hall",
      "Sync now Hope Hall",
      "Disconnect Hope Hall",
      "Save local group for 2026-06-15 cleaning",
      "Save local group for 2026-06-22 gardening",
      "Reassign default holder for M-01 Roof inspection",
      "Reassign default holder for M-02 HVAC filters",
      "Reassign occurrence for M-01 2026-07",
      "Reassign occurrence for M-02 2026-08",
    ]);
    expect(new Set(names).size).toBe(names.length);
    for (const btn of buttons.slice(4)) {
      expect(btn.rawInnerHtml).toMatch(/<span class="sr-only"> /);
    }
  });
});

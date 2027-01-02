import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindFieldA11y } from "../sp/lib/form-fields";
import { parseMobileDateTimeMs } from "../sp/lib/mobile-auth";
import { eventTypeLabel } from "../sp/lib/mobile-special-events";
import {
  indexParticipantsById,
  lookupParticipantDisplayName,
} from "../sp/lib/participant-lookup";
import { MAX_IMPORT_PARTS_PER_WEEK, MAX_IMPORT_WEEKS } from "../sp/lib/schedule-import";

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

type StatusResultCardComponent = (props: Record<string, unknown>) => unknown;
type ActionNoticeComponent = (props: Record<string, unknown>) => unknown;

async function loadStatusResultCard(): Promise<StatusResultCardComponent> {
  const filePath = resolve(process.cwd(), "sp/components/StatusResultCard.tsx");
  const source = readFileSync(filePath, "utf8");
  const transformed = await transformWithOxc(source, filePath, {
    lang: "tsx",
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+function\s+StatusResultCard/, "function StatusResultCard");

  const factory = new Function("__h", "__Fragment", `${body}\nreturn StatusResultCard;`);
  return factory(h, FRAGMENT) as StatusResultCardComponent;
}

async function loadActionNotice(): Promise<ActionNoticeComponent> {
  const filePath = resolve(process.cwd(), "sp/components/ActionNotice.tsx");
  const source = readFileSync(filePath, "utf8");
  const transformed = await transformWithOxc(source, filePath, {
    lang: "tsx",
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+function\s+ActionNotice/, "function ActionNotice");

  const factory = new Function("__h", "__Fragment", `${body}\nreturn ActionNotice;`);
  return factory(h, FRAGMENT) as ActionNoticeComponent;
}

const AppShell = (props: Record<string, unknown>) => h(FRAGMENT, null, props.children);
const DataTable = (props: Record<string, unknown>) => h("div", { className: "table-wrap", id: props.id });
const FieldError = () => null;
const Link = (props: Record<string, unknown>) => h("a", props, props.children);
const WorkspaceSubnav = (props: Record<string, unknown>) =>
  h("nav", { className: "subnav-pills", "data-active": props.active });
const useFormState = (action: unknown): FormStateEntry =>
  formStates.get(action) ?? { pending: false, error: null, result: null, values: {} };
const mockFieldSchema = {
  text: () => ({ optional: () => ({ kind: "text", optional: true }) }),
};

// Mock action tokens
const mockCreateMobilePairingCode = { __action: "createMobilePairingCode" };
const mockRevokeMobileDevice = { __action: "revokeMobileDevice" };
const mockRevokePairingCode = { __action: "revokePairingCode" };

const mockApplyMigrationBundle = { __action: "applyMigrationBundle" };
const mockPreviewMigrationBundle = { __action: "previewMigrationBundle" };
const mockExportMigrationBundle = { __action: "exportMigrationBundle" };

const mockPreviewScheduleImport = { __action: "previewScheduleImport" };
const mockApplyScheduleImport = { __action: "applyScheduleImport" };

const mockAssignHallDutyLocalGroup = { __action: "assignHallDutyLocalGroup" };
const mockCreateHallBridgePairingCode = { __action: "createHallBridgePairingCode" };
const mockCreateOrRotateHallRotaLink = { __action: "createOrRotateHallRotaLink" };
const mockDisableHallRotaLink = { __action: "disableHallRotaLink" };
const mockJoinHallBridge = { __action: "joinHallBridge" };
const mockReassignHallBridgeHolder = { __action: "reassignHallBridgeHolder" };
const mockRevokeHallBridgePeer = { __action: "revokeHallBridgePeer" };
const mockSyncHallBridgeNow = { __action: "syncHallBridgeNow" };
const mockSyncHallRotaLink = { __action: "syncHallRotaLink" };

const mockCreateFieldServiceArr = { __action: "createWorkspaceFieldServiceArrangement" };
const mockDeleteFieldServiceArr = { __action: "deleteWorkspaceFieldServiceArrangement" };
const mockCreateGroupVisit = { __action: "createWorkspaceGroupVisit" };
const mockDeleteGroupVisit = { __action: "deleteWorkspaceGroupVisit" };

const mockPostNotice = { __action: "postWorkspaceNotice" };
const mockToggleNoticePin = { __action: "toggleWorkspaceNoticePin" };
const mockTurnOffNotice = { __action: "turnOffWorkspaceNotice" };
const mockCreateSpecialEvent = { __action: "createWorkspaceSpecialEvent" };
const mockDeleteSpecialEvent = { __action: "deleteWorkspaceSpecialEvent" };

const mockCreatePublicTalk = { __action: "createWorkspacePublicTalk" };
const mockTogglePublicTalkDraft = { __action: "toggleWorkspacePublicTalkDraft" };
const mockDeletePublicTalk = { __action: "deleteWorkspacePublicTalk" };
const mockCreateAwayTalk = { __action: "createWorkspaceAwayTalk" };
const mockDeleteAwayTalk = { __action: "deleteWorkspaceAwayTalk" };

const mockCreateMeetingWeek = { __action: "createMeetingWeek" };
const mockAddMeetingPart = { __action: "addMeetingPart" };
const mockAssignMeetingPart = { __action: "assignMeetingPart" };

const mockCreateParticipant = { __action: "createParticipant" };
const mockSaveWorkspaceSettings = { __action: "saveWorkspaceSettings" };
const mockToggleParticipantActive = { __action: "toggleParticipantActive" };

async function loadPage(
  relativePath: string,
  fnName: string,
  bindings: Record<string, unknown>,
  isAsync = true,
) {
  const filePath = resolve(process.cwd(), relativePath);
  const source = readFileSync(filePath, "utf8");
  const transformed = await transformWithOxc(source, filePath, {
    lang: "tsx",
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const pattern = isAsync
    ? new RegExp(`export\\s+default\\s+async\\s+function\\s+${fnName}`)
    : new RegExp(`export\\s+default\\s+function\\s+${fnName}`);
  const replacement = isAsync ? `async function ${fnName}` : `function ${fnName}`;
  const body = transformed.code
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+const\s+/g, "const ")
    .replace(pattern, replacement);

  const keys = Object.keys(bindings);
  const values = keys.map((k) => bindings[k]);
  const factory = new Function("__h", "__Fragment", ...keys, `${body}\nreturn ${fnName};`);
  return factory(h, FRAGMENT, ...values) as (props: Record<string, unknown>) => Promise<unknown> | unknown;
}

async function loadDevicesPage(
  StatusResultCard: StatusResultCardComponent,
  ActionNotice: ActionNoticeComponent,
) {
  return loadPage("sp/app/workspace/devices/page.tsx", "WorkspaceDevicesPage", {
    ActionNotice,
    AppShell,
    StatusResultCard,
    WorkspaceSubnav,
    Link,
    useFormState,
    home_url: (path = "") => `https://example.test${path}`,
    indexParticipantsById,
    lookupParticipantDisplayName,
    createMobilePairingCode: mockCreateMobilePairingCode,
    revokeMobileDevice: mockRevokeMobileDevice,
    revokePairingCode: mockRevokePairingCode,
  }) as Promise<(props: Record<string, unknown>) => Promise<unknown>>;
}

async function loadImportPage(StatusResultCard: StatusResultCardComponent) {
  return loadPage("sp/app/workspace/import/page.tsx", "WorkspaceImportPage", {
    AppShell,
    StatusResultCard,
    WorkspaceSubnav,
    Link,
    useFormState,
    parseMobileDateTimeMs,
    applyMigrationBundle: mockApplyMigrationBundle,
    previewMigrationBundle: mockPreviewMigrationBundle,
  }) as Promise<(props: Record<string, unknown>) => Promise<unknown>>;
}

async function loadHallPage(
  StatusResultCard: StatusResultCardComponent,
  ActionNotice: ActionNoticeComponent,
) {
  return loadPage("sp/app/workspace/hall/page.tsx", "WorkspaceHallPage", {
    ActionNotice,
    AppShell,
    StatusResultCard,
    WorkspaceSubnav,
    Link,
    useFormState,
    assignHallDutyLocalGroup: mockAssignHallDutyLocalGroup,
    createHallBridgePairingCode: mockCreateHallBridgePairingCode,
    createOrRotateHallRotaLink: mockCreateOrRotateHallRotaLink,
    disableHallRotaLink: mockDisableHallRotaLink,
    joinHallBridge: mockJoinHallBridge,
    reassignHallBridgeHolder: mockReassignHallBridgeHolder,
    revokeHallBridgePeer: mockRevokeHallBridgePeer,
    syncHallBridgeNow: mockSyncHallBridgeNow,
    syncHallRotaLink: mockSyncHallRotaLink,
  }) as Promise<(props: Record<string, unknown>) => Promise<unknown>>;
}

describe("StatusResultCard component", () => {
  let StatusResultCard: StatusResultCardComponent;

  beforeAll(async () => {
    StatusResultCard = await loadStatusResultCard();
  });

  it("renders h2 by default with aria-labelledby and isolated role=status on summary paragraph", () => {
    const html = renderToHtml(
      StatusResultCard({
        headingId: "result-heading",
        title: "Pairing code ready",
        statusSummary: "Code created for Alex Rivera.",
        children: h("div", { className: "mono-box" }, '{"secret":"abc"}'),
      }),
    );

    expect(html).toContain('<section class="card card-highlight" aria-labelledby="result-heading">');
    expect(html).not.toMatch(/<section[^>]*role="status"/);
    expect(html).toContain('<h2 id="result-heading">Pairing code ready</h2>');
    expect(html).toContain('<p role="status">Code created for Alex Rivera.</p>');
    expect(html).toContain('<div class="mono-box">{&quot;secret&quot;:&quot;abc&quot;}</div>');

    const statusMatches = Array.from(html.matchAll(/<p role="status">([\s\S]*?)<\/p>/g));
    expect(statusMatches).toHaveLength(1);
    expect(statusMatches[0]![1]).toBe("Code created for Alex Rivera.");
    expect(statusMatches[0]![1]).not.toContain("secret");
  });

  it("supports optional headingLevel={3} for nested card contexts", () => {
    const html = renderToHtml(
      StatusResultCard({
        headingId: "nested-result-heading",
        headingLevel: 3,
        title: "Nested result",
        statusSummary: "Completed.",
      }),
    );

    expect(html).toContain('<section class="card card-highlight" aria-labelledby="nested-result-heading">');
    expect(html).toContain('<h3 id="nested-result-heading">Nested result</h3>');
    expect(html).not.toContain("<h2");
    expect(html).toContain('<p role="status">Completed.</p>');
  });
});

describe("ActionNotice component", () => {
  let ActionNotice: ActionNoticeComponent;

  beforeAll(async () => {
    ActionNotice = await loadActionNotice();
  });

  it("renders polite role=status with .notice.notice-ok by default and for ok variant", () => {
    const defaultHtml = renderToHtml(ActionNotice({ message: "Saved." }));
    expect(defaultHtml).toBe('<div class="notice notice-ok" role="status"><p>Saved.</p></div>');

    const okHtml = renderToHtml(ActionNotice({ variant: "ok", message: "Device disconnected." }));
    expect(okHtml).toBe(
      '<div class="notice notice-ok" role="status"><p>Device disconnected.</p></div>',
    );
  });

  it("renders role=alert with .notice.notice-error for error variant", () => {
    const errorHtml = renderToHtml(
      ActionNotice({ variant: "error", message: "Unable to complete request." }),
    );
    expect(errorHtml).toBe(
      '<div class="notice notice-error" role="alert"><p>Unable to complete request.</p></div>',
    );
  });
});

describe("Workspace result cards accessibility", () => {
  let StatusResultCard: StatusResultCardComponent;
  let ActionNotice: ActionNoticeComponent;
  let WorkspaceDevicesPage: (props: Record<string, unknown>) => Promise<unknown>;
  let WorkspaceImportPage: (props: Record<string, unknown>) => Promise<unknown>;
  let WorkspaceHallPage: (props: Record<string, unknown>) => Promise<unknown>;
  let WorkspaceExportPage: (props: Record<string, unknown>) => unknown;
  let WorkspaceScheduleImportPage: (props: Record<string, unknown>) => unknown;

  beforeAll(async () => {
    StatusResultCard = await loadStatusResultCard();
    ActionNotice = await loadActionNotice();
    WorkspaceDevicesPage = await loadDevicesPage(StatusResultCard, ActionNotice);
    WorkspaceImportPage = await loadImportPage(StatusResultCard);
    WorkspaceHallPage = await loadHallPage(StatusResultCard, ActionNotice);
    WorkspaceExportPage = await loadPage(
      "sp/app/workspace/export/page.tsx",
      "WorkspaceExportPage",
      {
        AppShell,
        StatusResultCard,
        WorkspaceSubnav,
        useFormState,
        exportMigrationBundle: mockExportMigrationBundle,
      },
      false,
    );
    WorkspaceScheduleImportPage = await loadPage(
      "sp/app/workspace/schedule/import/page.tsx",
      "WorkspaceScheduleImportPage",
      {
        AppShell,
        StatusResultCard,
        WorkspaceSubnav,
        Link,
        useFormState,
        MAX_IMPORT_PARTS_PER_WEEK,
        MAX_IMPORT_WEEKS,
        previewScheduleImport: mockPreviewScheduleImport,
        applyScheduleImport: mockApplyScheduleImport,
      },
      false,
    );
  });

  beforeEach(() => {
    formStates.clear();
  });

  it("renders WorkspaceDevicesPage pairState.result with StatusResultCard, h2, and isolated role=status", async () => {
    formStates.set(mockCreateMobilePairingCode, {
      pending: false,
      error: null,
      result: {
        participantName: "Alex Rivera",
        clientType: "android",
        mode: "admin",
        expiresAt: "2026-06-15T12:15:00Z",
        qrDataUri: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
        serverUrl: "https://example.test/clm-mobile/v1",
        pairingCode: "a".repeat(43),
        qrPayload: '{"v":2,"code":"secret-json"}',
      },
      values: {},
    });

    const db = {
      participants: { list: vi.fn(async () => [{ id: 1, displayName: "Alex Rivera", roleKind: "elder", active: true }]) },
      mobile_pairing_grants: { list: vi.fn(async () => []) },
      mobile_devices: { list: vi.fn(async () => []) },
    };

    const html = renderToHtml(await WorkspaceDevicesPage({ db, search: {}, params: {}, user: null }));

    assertValidHeadingOutline(html);
    expect(html).not.toMatch(/<section[^>]*class="card card-highlight"[^>]*role="status"/);
    expect(html).toContain(
      '<section class="card card-highlight" aria-labelledby="pairing-code-result-heading">',
    );
    expect(html).toContain(
      '<h2 id="pairing-code-result-heading">One-time pairing code created (shown once)</h2>',
    );

    const statusMatches = Array.from(html.matchAll(/<p role="status">([\s\S]*?)<\/p>/g));
    expect(statusMatches).toHaveLength(1);
    expect(statusMatches[0]![1]).toContain("Alex Rivera");
    expect(statusMatches[0]![1]).toContain("2026-06-15T12:15:00Z");
    expect(statusMatches[0]![1]).not.toContain("<details");
    expect(statusMatches[0]![1]).not.toContain("<img");
    expect(statusMatches[0]![1]).not.toContain("secret-json");

    expect(html).toContain('<div class="qr-frame">');
    expect(html).toContain('<details class="qr-details">');
    expect(html).toContain('aria-label="QR payload JSON (contract v2)"');
  });

  it("renders WorkspaceImportPage previewState.result with StatusResultCard, h2, h3 deferred modules, and isolated role=status", async () => {
    formStates.set(mockPreviewMigrationBundle, {
      pending: false,
      error: null,
      result: {
        congregationName: "Riverside Congregation",
        exportedAt: "2026-06-15T10:00:00Z",
        participantsToCreate: 40,
        participantsToUpdate: 5,
        weeksToCreate: 12,
        weeksToUpdate: 0,
        partsToCreate: 84,
        partsToUpdate: 0,
        devicesToCreate: 10,
        devicesToUpdate: 2,
        adminDevicesToCreate: 1,
        adminDevicesToUpdate: 0,
        devicesSkippedRevoked: 2,
        deferredModules: [{ module: "legacy_notes", count: 7 }],
        extendedCounts: {
          fieldServiceReports: 3,
          meetingAttendance: 4,
          notices: 2,
          specialEvents: 1,
          publicTalks: 5,
          territories: 6,
          fieldServiceArrangements: 2,
          groupVisits: 1,
        },
      },
      values: {},
    });

    const html = renderToHtml(
      await WorkspaceImportPage({ db: {}, search: {}, params: {}, user: null }),
    );

    assertValidHeadingOutline(html);
    expect(html).not.toMatch(/<section[^>]*class="card card-highlight"[^>]*role="status"/);
    expect(html).toContain(
      '<section class="card card-highlight" aria-labelledby="import-preview-result-heading">',
    );
    expect(html).toContain(
      '<h2 id="import-preview-result-heading">Dry-run preview: Riverside Congregation</h2>',
    );
    expect(html).toContain("<h3>Legacy modules not yet imported on this platform</h3>");
    expect(html).not.toContain("<h4>Legacy modules not yet imported on this platform</h4>");

    const statusMatches = Array.from(html.matchAll(/<p role="status">([\s\S]*?)<\/p>/g));
    expect(statusMatches).toHaveLength(1);
    expect(statusMatches[0]![1]).toContain("Riverside Congregation");
    expect(statusMatches[0]![1]).toContain("No database changes were made.");
    expect(statusMatches[0]![1]).not.toContain("stat-grid");
    expect(statusMatches[0]![1]).not.toContain("legacy_notes");

    expect(html).toContain('<div class="stat-grid">');
  });

  it("renders WorkspaceHallPage rotaCreateResult and pairingResult with StatusResultCard, h2, and isolated role=status", async () => {
    formStates.set(mockCreateOrRotateHallRotaLink, {
      pending: false,
      error: null,
      result: {
        rotated: true,
        key: "secret-rota-key",
        rotaUrl: "https://example.test/clm/hall-rota/#k=secret-rota-key",
        endpointUrl: "https://example.test/clm-mobile/v1/hall-rota",
        updatedAt: "2026-06-15T12:00:00Z",
      },
      values: {},
    });
    formStates.set(mockCreateHallBridgePairingCode, {
      pending: false,
      error: null,
      result: {
        hallName: "Riverside Kingdom Hall",
        hostPeerId: "riverside",
        baseUrl: "https://example.test/clm-hall-bridge/v1",
        pairingPayload: '{"hostPeerId":"riverside","token":"secret-bridge-token"}',
        token: "secret-bridge-token",
        expiresAt: "2026-06-15T12:15:00Z",
      },
      values: {},
    });

    const db = {
      system: {
        hall_bridge_peers: { list: vi.fn(async () => []) },
        hall_bridge_duties: { list: vi.fn(async () => []) },
        hall_bridge_cards: { list: vi.fn(async () => []) },
        hall_bridge_assignments: { list: vi.fn(async () => []) },
        hall_rota_links: { list: vi.fn(async () => []) },
      },
    };

    const html = renderToHtml(await WorkspaceHallPage({ db, search: {}, params: {}, user: null }));

    assertValidHeadingOutline(html);
    expect(html).not.toMatch(/<section[^>]*class="card card-highlight"[^>]*role="status"/);

    expect(html).toContain(
      '<section class="card card-highlight" aria-labelledby="hall-rota-link-result-heading">',
    );
    expect(html).toContain(
      '<h2 id="hall-rota-link-result-heading">View-only hall rota link rotated</h2>',
    );
    expect(html).toContain(
      '<section class="card card-highlight" aria-labelledby="hall-pairing-result-heading">',
    );
    expect(html).toContain(
      '<h2 id="hall-pairing-result-heading">One-time pairing code created</h2>',
    );

    const statusMatches = Array.from(html.matchAll(/<p role="status">([\s\S]*?)<\/p>/g));
    expect(statusMatches).toHaveLength(2);
    expect(statusMatches[0]![1]).toContain("View-only hall rota link rotated");
    expect(statusMatches[0]![1]).not.toContain("secret-rota-key");
    expect(statusMatches[1]![1]).toContain("2026-06-15T12:15:00Z");
    expect(statusMatches[1]![1]).not.toContain("secret-bridge-token");
    expect(statusMatches[1]![1]).not.toContain("<textarea");

    expect(html).toContain("secret-rota-key");
    expect(html).toContain('aria-label="Pairing payload JSON"');
  });

  it("renders WorkspaceExportPage exportState.result with StatusResultCard, valid outline, and isolated role=status excluding secrets", () => {
    formStates.set(mockExportMigrationBundle, {
      pending: false,
      error: null,
      result: {
        exportedAt: "2026-06-15T10:30:00Z",
        generatedKey: true,
        transferKey: "super-secret-transfer-key-hex",
        envelopeJson: '{"version":"clm-migration-v1","ciphertext":"secret-blob"}',
        counts: {
          participants: 42,
          meetingWeeks: 8,
          meetingParts: 56,
          mobileDevices: 14,
          skippedRevokedDevices: 3,
        },
        deferredModules: [{ module: "shepherding_calls", count: 4 }],
      },
      values: {},
    });

    const html = renderToHtml(WorkspaceExportPage({ user: null }));

    assertValidHeadingOutline(html);
    expect(html).not.toMatch(/<section[^>]*role="status"/);
    expect(html).toContain(
      '<section class="card card-highlight" aria-labelledby="export-backup-result-heading">',
    );
    expect(html).toContain(
      '<h2 id="export-backup-result-heading">Backup ready (2026-06-15T10:30:00Z)</h2>',
    );
    expect(html).toContain("<h3>Additional module counts recorded in manifest</h3>");

    const statusMatches = Array.from(html.matchAll(/<p role="status">([\s\S]*?)<\/p>/g));
    expect(statusMatches).toHaveLength(1);
    expect(statusMatches[0]![1]).toContain("2026-06-15T10:30:00Z");
    expect(statusMatches[0]![1]).toContain("42 participants");
    expect(statusMatches[0]![1]).toContain("8 weeks");
    expect(statusMatches[0]![1]).toContain("56 parts");
    expect(statusMatches[0]![1]).toContain("14 active paired devices");
    expect(statusMatches[0]![1]).not.toContain("super-secret-transfer-key-hex");
    expect(statusMatches[0]![1]).not.toContain("secret-blob");
    expect(statusMatches[0]![1]).not.toContain("shepherding_calls");

    expect(html).toContain('id="exportKeyOut"');
    expect(html).toContain("super-secret-transfer-key-hex");
    expect(html).toContain('id="exportEnvelopeOut"');
    expect(html).toContain("secret-blob");
  });

  it("renders WorkspaceScheduleImportPage previewResult with StatusResultCard, h2 heading, and isolated role=status excluding stat grid and table", () => {
    formStates.set(mockPreviewScheduleImport, {
      pending: false,
      error: null,
      result: {
        weeksToCreate: 2,
        weeksToUpdate: 1,
        partsToCreate: 12,
        partsToUpdate: 4,
        weeks: [
          {
            weekUid: "wk-1",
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

    const html = renderToHtml(WorkspaceScheduleImportPage({ user: null }));

    assertValidHeadingOutline(html);
    expect(html).not.toMatch(/<section[^>]*class="card card-highlight"[^>]*role="status"/);
    expect(html).toContain(
      '<section class="card card-highlight" aria-labelledby="schedule-import-preview-heading">',
    );
    expect(html).toContain('<h2 id="schedule-import-preview-heading">Dry-run preview</h2>');
    expect(html).not.toContain("<h3>Dry-run preview</h3>");

    const statusMatches = Array.from(html.matchAll(/<p role="status">([\s\S]*?)<\/p>/g));
    expect(statusMatches).toHaveLength(1);
    expect(statusMatches[0]![1]).toContain("2 week(s) to create");
    expect(statusMatches[0]![1]).toContain("1 to update");
    expect(statusMatches[0]![1]).toContain("12 part(s) to create");
    expect(statusMatches[0]![1]).toContain("4 to update");
    expect(statusMatches[0]![1]).toContain("No database changes were made.");
    expect(statusMatches[0]![1]).not.toContain("stat-grid");
    expect(statusMatches[0]![1]).not.toContain("print-table");
    expect(statusMatches[0]![1]).not.toContain("JANUARY 4-10");

    expect(html).toContain('<div class="stat-grid">');
    expect(html).toContain('<table class="print-table">');
  });
});

describe("Workspace secondary action announcements (ActionNotice)", () => {
  let StatusResultCard: StatusResultCardComponent;
  let ActionNotice: ActionNoticeComponent;
  let WorkspaceFieldServicePage: (props: Record<string, unknown>) => Promise<unknown>;
  let WorkspaceNoticesPage: (props: Record<string, unknown>) => Promise<unknown>;
  let WorkspaceTalksPage: (props: Record<string, unknown>) => Promise<unknown>;
  let WorkspaceHallPage: (props: Record<string, unknown>) => Promise<unknown>;
  let WorkspaceSchedulePage: (props: Record<string, unknown>) => Promise<unknown>;
  let WorkspacePage: (props: Record<string, unknown>) => Promise<unknown>;
  let WorkspaceDevicesPage: (props: Record<string, unknown>) => Promise<unknown>;

  beforeAll(async () => {
    StatusResultCard = await loadStatusResultCard();
    ActionNotice = await loadActionNotice();

    WorkspaceFieldServicePage = (await loadPage(
      "sp/app/workspace/field-service/page.tsx",
      "WorkspaceFieldServicePage",
      {
        ActionNotice,
        AppShell,
        WorkspaceSubnav,
        useFormState,
        createWorkspaceFieldServiceArrangement: mockCreateFieldServiceArr,
        deleteWorkspaceFieldServiceArrangement: mockDeleteFieldServiceArr,
        createWorkspaceGroupVisit: mockCreateGroupVisit,
        deleteWorkspaceGroupVisit: mockDeleteGroupVisit,
      },
    )) as (props: Record<string, unknown>) => Promise<unknown>;

    WorkspaceNoticesPage = (await loadPage(
      "sp/app/workspace/notices/page.tsx",
      "WorkspaceNoticesPage",
      {
        ActionNotice,
        AppShell,
        DataTable,
        WorkspaceSubnav,
        useFormState,
        eventTypeLabel,
        postWorkspaceNotice: mockPostNotice,
        toggleWorkspaceNoticePin: mockToggleNoticePin,
        turnOffWorkspaceNotice: mockTurnOffNotice,
        createWorkspaceSpecialEvent: mockCreateSpecialEvent,
        deleteWorkspaceSpecialEvent: mockDeleteSpecialEvent,
      },
    )) as (props: Record<string, unknown>) => Promise<unknown>;

    WorkspaceTalksPage = (await loadPage(
      "sp/app/workspace/talks/page.tsx",
      "WorkspaceTalksPage",
      {
        ActionNotice,
        AppShell,
        WorkspaceSubnav,
        useFormState,
        createWorkspacePublicTalk: mockCreatePublicTalk,
        toggleWorkspacePublicTalkDraft: mockTogglePublicTalkDraft,
        deleteWorkspacePublicTalk: mockDeletePublicTalk,
        createWorkspaceAwayTalk: mockCreateAwayTalk,
        deleteWorkspaceAwayTalk: mockDeleteAwayTalk,
      },
    )) as (props: Record<string, unknown>) => Promise<unknown>;

    WorkspaceHallPage = await loadHallPage(StatusResultCard, ActionNotice);

    WorkspaceSchedulePage = (await loadPage(
      "sp/app/workspace/schedule/page.tsx",
      "WorkspaceSchedulePage",
      {
        ActionNotice,
        AppShell,
        WorkspaceSubnav,
        f: mockFieldSchema,
        Link,
        useFormState,
        indexParticipantsById,
        lookupParticipantDisplayName,
        createMeetingWeek: mockCreateMeetingWeek,
        addMeetingPart: mockAddMeetingPart,
        assignMeetingPart: mockAssignMeetingPart,
      },
    )) as (props: Record<string, unknown>) => Promise<unknown>;

    WorkspacePage = (await loadPage("sp/app/workspace/page.tsx", "WorkspacePage", {
      ActionNotice,
      AppShell,
      WorkspaceSubnav,
      Link,
      useFormState,
      home_url: (path = "") => `https://example.test${path}`,
      FieldError,
      bindFieldA11y,
      createParticipant: mockCreateParticipant,
      saveWorkspaceSettings: mockSaveWorkspaceSettings,
      toggleParticipantActive: mockToggleParticipantActive,
    })) as (props: Record<string, unknown>) => Promise<unknown>;

    WorkspaceDevicesPage = await loadDevicesPage(StatusResultCard, ActionNotice);
  });

  beforeEach(() => {
    formStates.clear();
  });

  it("announces deleteArrState and deleteVisitState on WorkspaceFieldServicePage", async () => {
    const db = {
      system: {
        field_service_arrangements: { list: vi.fn(async () => []) },
        field_service_dates: { list: vi.fn(async () => []) },
        group_visits: { list: vi.fn(async () => []) },
      },
    };

    formStates.set(mockDeleteFieldServiceArr, {
      pending: false,
      error: null,
      result: { ok: true, deleted: true },
      values: {},
    });
    const arrHtml = renderToHtml(await WorkspaceFieldServicePage({ db, user: null }));
    assertValidHeadingOutline(arrHtml);
    expect(arrHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Field service arrangement deleted.</p></div>',
    );

    formStates.clear();
    formStates.set(mockDeleteGroupVisit, {
      pending: false,
      error: null,
      result: { ok: true, deleted: true },
      values: {},
    });
    const visitHtml = renderToHtml(await WorkspaceFieldServicePage({ db, user: null }));
    expect(visitHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Group visit deleted.</p></div>',
    );
  });

  it("announces pinState, offState, and deleteEventState on WorkspaceNoticesPage", async () => {
    const db = {
      system: {
        notices: { list: vi.fn(async () => []) },
        special_events: { list: vi.fn(async () => []) },
      },
    };

    formStates.set(mockToggleNoticePin, {
      pending: false,
      error: null,
      result: { noticeUid: "n1", isPinned: true },
      values: {},
    });
    const pinHtml = renderToHtml(await WorkspaceNoticesPage({ db, user: null }));
    assertValidHeadingOutline(pinHtml);
    expect(pinHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Notice pinned.</p></div>',
    );

    formStates.set(mockToggleNoticePin, {
      pending: false,
      error: null,
      result: { noticeUid: "n1", isPinned: false },
      values: {},
    });
    const unpinHtml = renderToHtml(await WorkspaceNoticesPage({ db, user: null }));
    expect(unpinHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Notice unpinned.</p></div>',
    );

    formStates.clear();
    formStates.set(mockTurnOffNotice, {
      pending: false,
      error: null,
      result: { noticeUid: "n1" },
      values: {},
    });
    const offHtml = renderToHtml(await WorkspaceNoticesPage({ db, user: null }));
    expect(offHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Notice turned off.</p></div>',
    );

    formStates.clear();
    formStates.set(mockDeleteSpecialEvent, {
      pending: false,
      error: null,
      result: { deleted: true },
      values: {},
    });
    const delHtml = renderToHtml(await WorkspaceNoticesPage({ db, user: null }));
    expect(delHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Special event deleted.</p></div>',
    );
  });

  it("announces toggleDraftState, deleteTalkState, and deleteAwayState on WorkspaceTalksPage", async () => {
    const db = {
      system: {
        public_talks: { list: vi.fn(async () => []) },
        away_talks: { list: vi.fn(async () => []) },
      },
    };

    formStates.set(mockTogglePublicTalkDraft, {
      pending: false,
      error: null,
      result: { ok: true, talkUid: "t1", isDraft: true },
      values: {},
    });
    const draftHtml = renderToHtml(await WorkspaceTalksPage({ db, user: null }));
    assertValidHeadingOutline(draftHtml);
    expect(draftHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Public talk set to draft.</p></div>',
    );

    formStates.set(mockTogglePublicTalkDraft, {
      pending: false,
      error: null,
      result: { ok: true, talkUid: "t1", isDraft: false },
      values: {},
    });
    const pubHtml = renderToHtml(await WorkspaceTalksPage({ db, user: null }));
    expect(pubHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Public talk published.</p></div>',
    );

    formStates.clear();
    formStates.set(mockDeletePublicTalk, {
      pending: false,
      error: null,
      result: { ok: true, deleted: true },
      values: {},
    });
    const delTalkHtml = renderToHtml(await WorkspaceTalksPage({ db, user: null }));
    expect(delTalkHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Public talk deleted.</p></div>',
    );

    formStates.clear();
    formStates.set(mockDeleteAwayTalk, {
      pending: false,
      error: null,
      result: { ok: true, deleted: true },
      values: {},
    });
    const delAwayHtml = renderToHtml(await WorkspaceTalksPage({ db, user: null }));
    expect(delAwayHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Away talk deleted.</p></div>',
    );
  });

  it("announces revokeState, dutyState, and reassignState on WorkspaceHallPage", async () => {
    const db = {
      system: {
        hall_bridge_peers: { list: vi.fn(async () => []) },
        hall_bridge_duties: { list: vi.fn(async () => []) },
        hall_bridge_cards: { list: vi.fn(async () => []) },
        hall_bridge_assignments: { list: vi.fn(async () => []) },
        hall_rota_links: { list: vi.fn(async () => []) },
      },
    };

    formStates.set(mockRevokeHallBridgePeer, {
      pending: false,
      error: null,
      result: { ok: true, peerId: "lakeside" },
      values: {},
    });
    const revokeHtml = renderToHtml(await WorkspaceHallPage({ db, user: null }));
    assertValidHeadingOutline(revokeHtml);
    expect(revokeHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Disconnected hall bridge peer lakeside.</p></div>',
    );

    formStates.clear();
    formStates.set(mockAssignHallDutyLocalGroup, {
      pending: false,
      error: null,
      result: { ok: true, dutyKey: "2026-06-15:clean", localGroupLabel: "Group 2" },
      values: {},
    });
    const dutyHtml = renderToHtml(await WorkspaceHallPage({ db, user: null }));
    expect(dutyHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Saved local group Group 2.</p></div>',
    );

    formStates.clear();
    formStates.set(mockReassignHallBridgeHolder, {
      pending: false,
      error: null,
      result: { ok: true, resourceKind: "card", bridgeId: "card_1", holderPeerId: "lakeside" },
      values: {},
    });
    const reassignHtml = renderToHtml(await WorkspaceHallPage({ db, user: null }));
    expect(reassignHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Reassigned hall duty holder to lakeside.</p></div>',
    );
  });

  it("announces partState on WorkspaceSchedulePage", async () => {
    const db = {
      meeting_weeks: { list: vi.fn(async () => []) },
      participants: { list: vi.fn(async () => []) },
      meeting_parts: { list: vi.fn(async () => []) },
    };

    formStates.set(mockAddMeetingPart, {
      pending: false,
      error: null,
      result: { ok: true, partId: 99 },
      values: {},
    });
    const html = renderToHtml(await WorkspaceSchedulePage({ db, search: {}, user: null }));
    assertValidHeadingOutline(html);
    expect(html).toContain(
      '<div class="notice notice-ok" role="status"><p>Meeting part added.</p></div>',
    );
  });

  it("announces toggleState on WorkspacePage", async () => {
    const db = {
      workspace_settings: { list: vi.fn(async () => []) },
      participants: { list: vi.fn(async () => []) },
      meeting_weeks: { count: vi.fn(async () => 0) },
      mobile_devices: { list: vi.fn(async () => []) },
    };

    formStates.set(mockToggleParticipantActive, {
      pending: false,
      error: null,
      result: { ok: true, participantId: 1, active: false },
      values: {},
    });
    const pausedHtml = renderToHtml(await WorkspacePage({ db, user: null }));
    assertValidHeadingOutline(pausedHtml);
    expect(pausedHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Person paused.</p></div>',
    );

    formStates.set(mockToggleParticipantActive, {
      pending: false,
      error: null,
      result: { ok: true, participantId: 1, active: true },
      values: {},
    });
    const activeHtml = renderToHtml(await WorkspacePage({ db, user: null }));
    expect(activeHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Person activated.</p></div>',
    );
  });

  it("announces revokeGrantState and revokeDeviceState on WorkspaceDevicesPage", async () => {
    const db = {
      participants: { list: vi.fn(async () => []) },
      mobile_pairing_grants: { list: vi.fn(async () => []) },
      mobile_devices: { list: vi.fn(async () => []) },
    };

    formStates.set(mockRevokePairingCode, {
      pending: false,
      error: null,
      result: { ok: true, grantId: 10 },
      values: {},
    });
    const grantHtml = renderToHtml(await WorkspaceDevicesPage({ db, user: null }));
    assertValidHeadingOutline(grantHtml);
    expect(grantHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Pairing code revoked.</p></div>',
    );

    formStates.clear();
    formStates.set(mockRevokeMobileDevice, {
      pending: false,
      error: null,
      result: { ok: true, deviceId: 20 },
      values: {},
    });
    const deviceHtml = renderToHtml(await WorkspaceDevicesPage({ db, user: null }));
    expect(deviceHtml).toContain(
      '<div class="notice notice-ok" role="status"><p>Device disconnected.</p></div>',
    );
  });
});

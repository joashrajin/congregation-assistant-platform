import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionButton } from "../sp/components/ActionButton";
import { parseMobileDateTimeMs } from "../sp/lib/mobile-auth";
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

const AppShell = (props: Record<string, unknown>) => h(FRAGMENT, null, props.children);
const Link = (props: Record<string, unknown>) => h("a", props, props.children);
const WorkspaceSubnav = (props: Record<string, unknown>) =>
  h("nav", { className: "subnav-pills", "data-active": props.active });
const useFormState = (action: unknown): FormStateEntry =>
  formStates.get(action) ?? { pending: false, error: null, result: null, values: {} };

// Mock action tokens
const mockCreateMobilePairingCode = { __action: "createMobilePairingCode" };
const mockRevokeMobileDevice = { __action: "revokeMobileDevice" };
const mockRevokePairingCode = { __action: "revokePairingCode" };

const mockApplyMigrationBundle = { __action: "applyMigrationBundle" };
const mockPreviewMigrationBundle = { __action: "previewMigrationBundle" };

const mockAssignHallDutyLocalGroup = { __action: "assignHallDutyLocalGroup" };
const mockCreateHallBridgePairingCode = { __action: "createHallBridgePairingCode" };
const mockCreateOrRotateHallRotaLink = { __action: "createOrRotateHallRotaLink" };
const mockDisableHallRotaLink = { __action: "disableHallRotaLink" };
const mockJoinHallBridge = { __action: "joinHallBridge" };
const mockReassignHallBridgeHolder = { __action: "reassignHallBridgeHolder" };
const mockRevokeHallBridgePeer = { __action: "revokeHallBridgePeer" };
const mockSyncHallBridgeNow = { __action: "syncHallBridgeNow" };
const mockSyncHallRotaLink = { __action: "syncHallRotaLink" };

async function loadDevicesPage(StatusResultCard: StatusResultCardComponent) {
  const filePath = resolve(process.cwd(), "sp/app/workspace/devices/page.tsx");
  const source = readFileSync(filePath, "utf8");
  const transformed = await transformWithOxc(source, filePath, {
    lang: "tsx",
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+const\s+/g, "const ")
    .replace(/export\s+default\s+async\s+function\s+WorkspaceDevicesPage/, "async function WorkspaceDevicesPage");

  const home_url = (path = "") => `https://example.test${path}`;
  const factory = new Function(
    "__h",
    "__Fragment",
    "AppShell",
    "StatusResultCard",
    "WorkspaceSubnav",
    "Link",
    "useFormState",
    "home_url",
    "indexParticipantsById",
    "lookupParticipantDisplayName",
    "createMobilePairingCode",
    "revokeMobileDevice",
    "revokePairingCode",
    `${body}\nreturn WorkspaceDevicesPage;`,
  );

  return factory(
    h,
    FRAGMENT,
    AppShell,
    StatusResultCard,
    WorkspaceSubnav,
    Link,
    useFormState,
    home_url,
    indexParticipantsById,
    lookupParticipantDisplayName,
    mockCreateMobilePairingCode,
    mockRevokeMobileDevice,
    mockRevokePairingCode,
  ) as (props: Record<string, unknown>) => Promise<unknown>;
}

async function loadImportPage(StatusResultCard: StatusResultCardComponent) {
  const filePath = resolve(process.cwd(), "sp/app/workspace/import/page.tsx");
  const source = readFileSync(filePath, "utf8");
  const transformed = await transformWithOxc(source, filePath, {
    lang: "tsx",
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+const\s+/g, "const ")
    .replace(
      /export\s+default\s+async\s+function\s+WorkspaceImportPage/,
      "async function WorkspaceImportPage",
    );

  const factory = new Function(
    "__h",
    "__Fragment",
    "AppShell",
    "StatusResultCard",
    "WorkspaceSubnav",
    "Link",
    "useFormState",
    "parseMobileDateTimeMs",
    "applyMigrationBundle",
    "previewMigrationBundle",
    `${body}\nreturn WorkspaceImportPage;`,
  );

  return factory(
    h,
    FRAGMENT,
    AppShell,
    StatusResultCard,
    WorkspaceSubnav,
    Link,
    useFormState,
    parseMobileDateTimeMs,
    mockApplyMigrationBundle,
    mockPreviewMigrationBundle,
  ) as (props: Record<string, unknown>) => Promise<unknown>;
}

async function loadHallPage(StatusResultCard: StatusResultCardComponent) {
  const filePath = resolve(process.cwd(), "sp/app/workspace/hall/page.tsx");
  const source = readFileSync(filePath, "utf8");
  const transformed = await transformWithOxc(source, filePath, {
    lang: "tsx",
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+const\s+/g, "const ")
    .replace(/export\s+default\s+async\s+function\s+WorkspaceHallPage/, "async function WorkspaceHallPage");

  const factory = new Function(
    "__h",
    "__Fragment",
    "ActionButton",
    "AppShell",
    "StatusResultCard",
    "WorkspaceSubnav",
    "Link",
    "useFormState",
    "assignHallDutyLocalGroup",
    "createHallBridgePairingCode",
    "createOrRotateHallRotaLink",
    "disableHallRotaLink",
    "joinHallBridge",
    "reassignHallBridgeHolder",
    "revokeHallBridgePeer",
    "syncHallBridgeNow",
    "syncHallRotaLink",
    `${body}\nreturn WorkspaceHallPage;`,
  );

  return factory(
    h,
    FRAGMENT,
    ActionButton,
    AppShell,
    StatusResultCard,
    WorkspaceSubnav,
    Link,
    useFormState,
    mockAssignHallDutyLocalGroup,
    mockCreateHallBridgePairingCode,
    mockCreateOrRotateHallRotaLink,
    mockDisableHallRotaLink,
    mockJoinHallBridge,
    mockReassignHallBridgeHolder,
    mockRevokeHallBridgePeer,
    mockSyncHallBridgeNow,
    mockSyncHallRotaLink,
  ) as (props: Record<string, unknown>) => Promise<unknown>;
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

describe("Workspace result cards accessibility", () => {
  let StatusResultCard: StatusResultCardComponent;
  let WorkspaceDevicesPage: (props: Record<string, unknown>) => Promise<unknown>;
  let WorkspaceImportPage: (props: Record<string, unknown>) => Promise<unknown>;
  let WorkspaceHallPage: (props: Record<string, unknown>) => Promise<unknown>;

  beforeAll(async () => {
    StatusResultCard = await loadStatusResultCard();
    WorkspaceDevicesPage = await loadDevicesPage(StatusResultCard);
    WorkspaceImportPage = await loadImportPage(StatusResultCard);
    WorkspaceHallPage = await loadHallPage(StatusResultCard);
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
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { getAppMode } from "../sp/lib/app-mode";
import {
  ariaCurrentPage,
  isNavPathActive,
  isShellNavItemActive,
  normalizeNavPath,
} from "../sp/lib/nav-state";

interface VNode {
  tag: string | symbol | ((props: Record<string, unknown>) => unknown);
  props: Record<string, unknown>;
  children: unknown[];
}

const FRAGMENT = Symbol("Fragment");
const VOID_TAGS = new Set(["img", "input", "br", "hr", "meta", "link"]);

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
  for (const [key, value] of Object.entries(vnode.props)) {
    if (key === "children" || value === undefined || value === false || value === null) continue;
    const attrName = key === "className" ? "class" : key;
    if (value === true) {
      attrs.push(attrName);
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

async function loadAppShell(): Promise<
  (props: {
    currentPath: string;
    user?: { id: number; name: string; role: string } | null;
    children?: unknown;
  }) => unknown
> {
  const fullPath = resolve(process.cwd(), "sp/components/AppShell.tsx");
  const source = readFileSync(fullPath, "utf8");
  const transformed = await transformWithOxc(source, fullPath, {
    lang: "tsx",
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+interface\s+AppShellProps\s*\{[\s\S]*?\}/g, "")
    .replace("export function AppShell", "function AppShell");

  const Link = (props: Record<string, unknown>) =>
    h(
      "a",
      {
        href: props.href,
        className: props.className,
        "aria-current": props["aria-current"],
      },
      props.children,
    );

  const factory = new Function(
    "__h",
    "__Fragment",
    "Link",
    "getAppMode",
    "ariaCurrentPage",
    "isShellNavItemActive",
    `${body}\nreturn AppShell;`,
  );

  return factory(h, FRAGMENT, Link, getAppMode, ariaCurrentPage, isShellNavItemActive) as (props: {
    currentPath: string;
    user?: { id: number; name: string; role: string } | null;
    children?: unknown;
  }) => unknown;
}

function extractNavSection(html: string, ariaLabel: string): string {
  const re = new RegExp(`<nav[^>]*aria-label="${ariaLabel}"[^>]*>([\\s\\S]*?)</nav>`);
  const match = re.exec(html);
  return match ? match[1] : "";
}

function extractActiveHrefs(navHtml: string): string[] {
  return Array.from(navHtml.matchAll(/<a[^>]*href="([^"]+)"[^>]*aria-current="page"[^>]*>/g)).map(
    (m) => m[1],
  );
}

describe("sp/lib/nav-state", () => {
  it("normalizes trailing slashes, duplicate slashes, query strings, and fragments", () => {
    expect(normalizeNavPath("")).toBe("/");
    expect(normalizeNavPath("/")).toBe("/");
    expect(normalizeNavPath("///")).toBe("/");
    expect(normalizeNavPath("/workspace/")).toBe("/workspace");
    expect(normalizeNavPath("/workspace/schedule/")).toBe("/workspace/schedule");
    expect(normalizeNavPath("/workspace//devices///")).toBe("/workspace/devices");
    expect(normalizeNavPath("workspace/hall/")).toBe("/workspace/hall");
    expect(normalizeNavPath("/workspace/schedule/?week=4#parts")).toBe("/workspace/schedule");
    expect(normalizeNavPath("  /apply/  ")).toBe("/apply");
  });

  it("supports exact matching and segment-bounded prefix matching", () => {
    expect(isNavPathActive("/workspace/", "/workspace")).toBe(true);
    expect(isNavPathActive("/workspace/schedule", "/workspace")).toBe(false);
    expect(isNavPathActive("/workspace/schedule", "/workspace", { matchPrefix: true })).toBe(true);
    expect(isNavPathActive("/workspace/prints/schedule/", "/workspace", { matchPrefix: true })).toBe(
      true,
    );
    expect(isNavPathActive("/workspace-extra", "/workspace", { matchPrefix: true })).toBe(false);
    // Root path never prefix-matches non-root routes
    expect(isNavPathActive("/apply", "/", { matchPrefix: true })).toBe(false);
    expect(isNavPathActive("/", "/", { matchPrefix: true })).toBe(true);
  });

  it("handles platform vs congregation mode matching rules", () => {
    // Platform mode: /workspace prefix-matches sub-routes, others are exact
    expect(isShellNavItemActive("/workspace", "/workspace", "platform")).toBe(true);
    expect(isShellNavItemActive("/workspace/schedule/", "/workspace", "platform")).toBe(true);
    expect(isShellNavItemActive("/workspace/devices", "/workspace", "platform")).toBe(true);
    expect(isShellNavItemActive("/workspace/prints/schedule", "/workspace", "platform")).toBe(true);
    expect(isShellNavItemActive("/apply/", "/apply", "platform")).toBe(true);
    expect(isShellNavItemActive("/apply", "/", "platform")).toBe(false);
    expect(isShellNavItemActive("/not-found", "/", "platform")).toBe(false);
    expect(isShellNavItemActive("/verify", "/apply", "platform")).toBe(false);

    // Congregation mode: exact-path matching only
    expect(isShellNavItemActive("/workspace", "/workspace", "congregation")).toBe(true);
    expect(isShellNavItemActive("/workspace/schedule", "/workspace", "congregation")).toBe(false);
    expect(isShellNavItemActive("/workspace/schedule/", "/workspace/schedule", "congregation")).toBe(
      true,
    );
    expect(isShellNavItemActive("/workspace/devices", "/workspace/devices", "congregation")).toBe(
      true,
    );
    expect(isShellNavItemActive("/workspace/devices", "/workspace", "congregation")).toBe(false);
    expect(isShellNavItemActive("/workspace/hall", "/workspace", "congregation")).toBe(false);
  });

  it("returns 'page' or undefined from ariaCurrentPage", () => {
    expect(ariaCurrentPage(true)).toBe("page");
    expect(ariaCurrentPage(false)).toBeUndefined();
  });
});

describe("AppShell server-rendered navigation", () => {
  const originalMode = process.env.CLM_APP_MODE;

  afterEach(() => {
    if (originalMode === undefined) {
      delete process.env.CLM_APP_MODE;
    } else {
      process.env.CLM_APP_MODE = originalMode;
    }
  });

  it("marks matching links with aria-current='page' in platform mode for admin routes and workspace sub-routes", async () => {
    delete process.env.CLM_APP_MODE;
    const AppShell = await loadAppShell();
    const admin = { id: 1, name: "Admin", role: "admin" };

    const cases: Array<{ path: string; primary: string[]; mobile: string[] }> = [
      { path: "/", primary: ["/"], mobile: ["/"] },
      { path: "/workspace", primary: ["/workspace"], mobile: ["/workspace"] },
      { path: "/workspace/schedule", primary: ["/workspace"], mobile: ["/workspace"] },
      { path: "/workspace/devices/", primary: ["/workspace"], mobile: ["/workspace"] },
      { path: "/admin/applications", primary: ["/admin/applications"], mobile: ["/admin/applications"] },
      { path: "/apply", primary: ["/apply"], mobile: ["/apply"] },
      { path: "/self-host", primary: ["/self-host"], mobile: [] },
      { path: "/account", primary: ["/account"], mobile: ["/account"] },
      { path: "/not-found", primary: [], mobile: [] },
      { path: "/verify", primary: [], mobile: [] },
    ];

    for (const c of cases) {
      const html = renderToHtml(AppShell({ currentPath: c.path, user: admin, children: "Body" }));
      const primaryNav = extractNavSection(html, "Primary navigation");
      const mobileNav = extractNavSection(html, "Mobile navigation");
      expect(extractActiveHrefs(primaryNav)).toEqual(c.primary);
      expect(extractActiveHrefs(mobileNav)).toEqual(c.mobile);
    }
  });

  it("marks /self-host active in mobile navigation for non-admin users in platform mode", async () => {
    delete process.env.CLM_APP_MODE;
    const AppShell = await loadAppShell();
    const html = renderToHtml(AppShell({ currentPath: "/self-host", user: null, children: "Body" }));
    const primaryNav = extractNavSection(html, "Primary navigation");
    const mobileNav = extractNavSection(html, "Mobile navigation");
    expect(extractActiveHrefs(primaryNav)).toEqual(["/self-host"]);
    expect(extractActiveHrefs(mobileNav)).toEqual(["/self-host"]);
  });

  it("uses exact matching in congregation mode for Workspace, Schedule, Devices, and Account", async () => {
    process.env.CLM_APP_MODE = "congregation";
    const AppShell = await loadAppShell();
    const admin = { id: 1, name: "Admin", role: "admin" };

    const cases: Array<{ path: string; primary: string[]; mobile: string[] }> = [
      { path: "/", primary: ["/"], mobile: [] },
      { path: "/workspace", primary: ["/workspace"], mobile: ["/workspace"] },
      { path: "/workspace/schedule", primary: ["/workspace/schedule"], mobile: ["/workspace/schedule"] },
      { path: "/workspace/devices", primary: ["/workspace/devices"], mobile: ["/workspace/devices"] },
      { path: "/account", primary: ["/account"], mobile: ["/account"] },
      { path: "/not-found", primary: [], mobile: [] },
    ];

    for (const c of cases) {
      const html = renderToHtml(AppShell({ currentPath: c.path, user: admin, children: "Body" }));
      const primaryNav = extractNavSection(html, "Primary navigation");
      const mobileNav = extractNavSection(html, "Mobile navigation");
      expect(extractActiveHrefs(primaryNav)).toEqual(c.primary);
      expect(extractActiveHrefs(mobileNav)).toEqual(c.mobile);
    }
  });
});

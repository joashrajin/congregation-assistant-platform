import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { describe, expect, it } from "vitest";

import { ariaCurrentPage, isShellNavItemActive } from "../sp/lib/nav-state";

interface VNode {
  tag: string | symbol | ((props: Record<string, unknown>) => unknown);
  props: Record<string, unknown>;
  children: unknown[];
}

const FRAGMENT = Symbol("Fragment");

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
    const attrName = key === "className" ? "class" : key === "tabIndex" ? "tabindex" : key;
    if (value === true) {
      attrs.push(attrName);
    } else {
      attrs.push(`${attrName}="${escapeHtml(String(value))}"`);
    }
  }
  const inner = vnode.children.map((c) => renderToHtml(c)).join("");
  return `<${tag}${attrs.length > 0 ? ` ${attrs.join(" ")}` : ""}>${inner}</${tag}>`;
}

async function loadLayout(platformMode: boolean): Promise<
  (props: { children?: unknown; user?: { role?: string } | null }) => unknown
> {
  const fullPath = resolve(process.cwd(), "sp/components/AppShell.tsx");
  const source = readFileSync(fullPath, "utf8");
  const transformed = await transformWithOxc(source, fullPath, {
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .replace(/import\s+["'][^"']+["'];?/g, "")
    .replace(/export\s+const\s+/g, "const ")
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
  const getAppMode = () => (platformMode ? "platform" : "congregation");

  const factory = new Function(
    "__h",
    "__Fragment",
    "Link",
    "getAppMode",
    "ariaCurrentPage",
    "isShellNavItemActive",
    `${body}\nreturn AppShell;`,
  );

  const AppShell = factory(
    h,
    FRAGMENT,
    Link,
    getAppMode,
    ariaCurrentPage,
    isShellNavItemActive,
  ) as (props: { currentPath: string; children?: unknown; user?: { role?: string } | null }) => unknown;

  return (props) => AppShell({ currentPath: "/", ...props });
}

describe("Root Layout skip link and main landmark", () => {
  it("renders a skip link targeting #main-content and a programmatically focusable main landmark in platform mode", async () => {
    const Layout = await loadLayout(true);
    const html = renderToHtml(Layout({ children: h("h1", null, "Apply"), user: null }));

    expect(html).toContain('<a class="skip-link" href="#main-content">Skip to main content</a>');
    expect(html).toContain('<main id="main-content" tabindex="-1">');
  });

  it("renders a programmatically focusable main landmark in congregation mode", async () => {
    const Layout = await loadLayout(false);
    const html = renderToHtml(
      Layout({ children: h("h1", null, "Workspace"), user: { role: "admin" } }),
    );

    expect(html).toContain('<a class="skip-link" href="#main-content">Skip to main content</a>');
    expect(html).toContain('<main id="main-content" tabindex="-1">');
  });

  it("styles #main-content with scroll-margin-top, inset focus-visible ring, and suppressed pointer focus outline", () => {
    const css = readFileSync(resolve(process.cwd(), "sp/app/site.css"), "utf8");

    expect(css).toMatch(/#main-content\s*\{[^}]*scroll-margin-top:\s*calc\([^)]*env\(safe-area-inset-top\)\)/);
    expect(css).toMatch(/#main-content:focus:not\(:focus-visible\)\s*\{[^}]*outline:\s*none/);
    expect(css).toMatch(/#main-content:focus-visible\s*\{[^}]*outline-offset:\s*-3px/);
  });
});

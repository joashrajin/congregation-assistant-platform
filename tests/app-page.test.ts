import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { describe, expect, it } from "vitest";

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

function formatStyle(style: Record<string, string | number>): string {
  return Object.entries(style)
    .map(([key, value]) => {
      const cssProp = key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
      return `${cssProp}:${value}`;
    })
    .join(";");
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
    if (attrName === "style" && typeof value === "object") {
      attrs.push(`style="${escapeHtml(formatStyle(value as Record<string, string | number>))}"`);
    } else if (value === true) {
      attrs.push(attrName);
    } else {
      attrs.push(`${attrName}="${escapeHtml(String(value))}"`);
    }
  }
  const inner = vnode.children.map((c) => renderToHtml(c)).join("");
  return `<${tag}${attrs.length > 0 ? ` ${attrs.join(" ")}` : ""}>${inner}</${tag}>`;
}

async function loadAppPage(): Promise<() => unknown> {
  const fullPath = resolve(process.cwd(), "sp/app/app/page.tsx");
  const source = readFileSync(fullPath, "utf8");
  const transformed = await transformWithOxc(source, fullPath, {
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .replace(/export\s+const\s+/g, "const ")
    .replace("export default function MobileWebAppShellPage", "function MobileWebAppShellPage");

  const AppShell = (props: Record<string, unknown>) => h(FRAGMENT, null, props.children);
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
    "AppShell",
    "Link",
    `${body}\nreturn MobileWebAppShellPage;`,
  );

  const Page = factory(h, FRAGMENT, AppShell, Link) as (props: Record<string, unknown>) => unknown;
  return () => Page({});
}

describe("MobileWebAppShellPage (/app)", () => {
  it("renders in-flow subnav-pills navigation without fixed positioning or extra wrapper bottom padding", async () => {
    const MobileWebAppShellPage = await loadAppPage();
    const html = renderToHtml(MobileWebAppShellPage());

    expect(html).toContain('<nav class="subnav-pills" aria-label="App navigation">');
    expect(html).not.toContain("position:fixed");
    expect(html).not.toContain("padding-bottom:4.5rem");

    const navMatch = html.match(/<nav class="subnav-pills" aria-label="App navigation">([\s\S]*?)<\/nav>/);
    expect(navMatch).not.toBeNull();
    const navHtml = navMatch![1];

    const hrefs = Array.from(navHtml.matchAll(/href="([^"]+)"/g)).map((m) => m[1]);
    expect(hrefs).toEqual([
      "/app",
      "/workspace/schedule",
      "/workspace/notices",
      "/workspace/reports",
      "/workspace/hall",
    ]);
  });

  it('sets aria-current="page" on the active Home link', async () => {
    const MobileWebAppShellPage = await loadAppPage();
    const html = renderToHtml(MobileWebAppShellPage());

    const currentMatches = Array.from(
      html.matchAll(/<a href="([^"]+)" class="pill-link pill-link-active" aria-current="page">/g),
    ).map((m) => m[1]);
    expect(currentMatches).toEqual(["/app"]);
  });

  it("uses .button on the primary interactive companion CTA instead of undefined .btn", async () => {
    const MobileWebAppShellPage = await loadAppPage();
    const html = renderToHtml(MobileWebAppShellPage());

    expect(html).toContain('<a href="/app/client" class="button">Launch interactive companion</a>');
    expect(html).not.toContain('class="btn"');
  });

  it("provides a valid h1 -> h2 -> h3 heading hierarchy with a section h2 before the five h3 cards", async () => {
    const MobileWebAppShellPage = await loadAppPage();
    const html = renderToHtml(MobileWebAppShellPage());

    const headings = Array.from(html.matchAll(/<(h[1-6])\b[^>]*>(.*?)<\/\1>/g)).map((m) => ({
      level: Number(m[1][1]),
      text: m[2],
    }));

    expect(headings.map((h) => h.level)).toEqual([1, 2, 2, 3, 3, 3, 3, 3]);
    expect(headings[0].text).toBe("Mobile Companion");
    expect(headings[1].text).toBe("Connect your phone or iPad");
    expect(headings[2].text).toBe("Companion features");
  });
});

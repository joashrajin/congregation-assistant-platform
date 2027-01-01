import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { describe, expect, it } from "vitest";
import { ariaCurrentPage, isNavPathActive } from "../sp/lib/nav-state";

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
    const attrName = key === "className" ? "class" : key;
    if (value === true) {
      attrs.push(attrName);
    } else {
      attrs.push(`${attrName}="${escapeHtml(String(value))}"`);
    }
  }
  const inner = vnode.children.map((c) => renderToHtml(c)).join("");
  return `<${tag}${attrs.length > 0 ? ` ${attrs.join(" ")}` : ""}>${inner}</${tag}>`;
}

async function loadWorkspaceSubnav(): Promise<
  (props: { active: string }) => unknown
> {
  const fullPath = resolve(process.cwd(), "sp/components/WorkspaceSubnav.tsx");
  const source = readFileSync(fullPath, "utf8");
  const transformed = await transformWithOxc(source, fullPath, {
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .replace(/export\s+type\s+WorkspaceSection\s*=[\s\S]*?;/g, "")
    .replace("export function WorkspaceSubnav", "function WorkspaceSubnav");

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
    "isNavPathActive",
    "ariaCurrentPage",
    `${body}\nreturn WorkspaceSubnav;`,
  );

  return factory(h, FRAGMENT, Link, isNavPathActive, ariaCurrentPage) as (props: {
    active: string;
  }) => unknown;
}

const EXPECTED_SECTIONS: Array<{ key: string; href: string }> = [
  { key: "people", href: "/workspace" },
  { key: "schedule", href: "/workspace/schedule" },
  { key: "schedule-import", href: "/workspace/schedule/import" },
  { key: "talks", href: "/workspace/talks" },
  { key: "territories", href: "/workspace/territories" },
  { key: "pioneers", href: "/workspace/pioneers" },
  { key: "field-service", href: "/workspace/field-service" },
  { key: "witnessing", href: "/workspace/witnessing" },
  { key: "notices", href: "/workspace/notices" },
  { key: "requests", href: "/workspace/requests" },
  { key: "care", href: "/workspace/care" },
  { key: "attendance", href: "/workspace/attendance" },
  { key: "reports", href: "/workspace/reports" },
  { key: "prints", href: "/workspace/prints" },
  { key: "devices", href: "/workspace/devices" },
  { key: "hall", href: "/workspace/hall" },
  { key: "import", href: "/workspace/import" },
  { key: "export", href: "/workspace/export" },
];

describe("WorkspaceSubnav", () => {
  it("renders all 18 expected workspace links with no-print class on nav", async () => {
    const WorkspaceSubnav = await loadWorkspaceSubnav();
    const html = renderToHtml(WorkspaceSubnav({ active: "people" }));

    expect(html).toContain('class="subnav-pills no-print"');
    expect(html).toContain('aria-label="Workspace sections"');

    const hrefs = Array.from(html.matchAll(/href="([^"]+)"/g)).map((m) => m[1]);
    expect(hrefs).toEqual(EXPECTED_SECTIONS.map((s) => s.href));
    expect(hrefs).toHaveLength(18);
  });

  it("marks only the active section with pill-link-active and aria-current='page'", async () => {
    const WorkspaceSubnav = await loadWorkspaceSubnav();

    for (const section of EXPECTED_SECTIONS) {
      const html = renderToHtml(WorkspaceSubnav({ active: section.key }));
      const activeMatches = Array.from(
        html.matchAll(/<a href="([^"]+)" class="pill-link pill-link-active" aria-current="page">/g),
      ).map((m) => m[1]);
      expect(activeMatches).toEqual([section.href]);

      const ariaCurrentMatches = Array.from(
        html.matchAll(/href="([^"]+)"[^>]*aria-current="page"/g),
      ).map((m) => m[1]);
      expect(ariaCurrentMatches).toEqual([section.href]);
    }
  });
});

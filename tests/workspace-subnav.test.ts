import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { beforeAll, describe, expect, it } from "vitest";
import type { WorkspaceSection } from "../sp/components/WorkspaceSubnav";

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
    const key = rawKey === "className" ? "class" : rawKey;
    attrs += rawVal === true ? ` ${key}` : ` ${key}="${escapeHtml(String(rawVal))}"`;
  }
  return `<${tag}${attrs}>${renderToHtml(vnode.props.children)}</${tag}>`;
}

async function loadWorkspaceSubnav(): Promise<(props: { active: WorkspaceSection }) => unknown> {
  const filePath = resolve(process.cwd(), "sp/components/WorkspaceSubnav.tsx");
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
    .replace(/export\s+function\s+WorkspaceSubnav/, "function WorkspaceSubnav");

  const Link = (props: Record<string, unknown>) => h("a", props, props.children);
  const factory = new Function("__h", "__Fragment", "Link", `${body}\nreturn WorkspaceSubnav;`);
  return factory(h, FRAGMENT, Link) as (props: { active: WorkspaceSection }) => unknown;
}

describe("WorkspaceSubnav", () => {
  let WorkspaceSubnav: (props: { active: WorkspaceSection }) => unknown;

  beforeAll(async () => {
    WorkspaceSubnav = await loadWorkspaceSubnav();
  });

  const sections: Array<{ active: WorkspaceSection; href: string; label: string }> = [
    { active: "people", href: "/workspace", label: "People &amp; settings" },
    { active: "schedule", href: "/workspace/schedule", label: "Schedule" },
    { active: "notices", href: "/workspace/notices", label: "Notices &amp; events" },
    { active: "attendance", href: "/workspace/attendance", label: "Attendance" },
    { active: "devices", href: "/workspace/devices", label: "Mobile devices" },
    { active: "hall", href: "/workspace/hall", label: "Shared hall" },
    { active: "import", href: "/workspace/import", label: "Import" },
  ];

  it.each(sections)(
    "renders identical subnav-pills markup with only $active active",
    ({ active }) => {
      const html = renderToHtml(WorkspaceSubnav({ active }));
      const expectedLinks = sections
        .map((s) => {
          const cls = s.active === active ? "pill-link pill-link-active" : "pill-link";
          return `<a class="${cls}" href="${s.href}">${s.label}</a>`;
        })
        .join("");

      expect(html).toBe(
        `<nav class="subnav-pills" aria-label="Workspace sections">${expectedLinks}</nav>`,
      );
    },
  );

  it("is used by all seven workspace pages without duplicated inline nav blocks", () => {
    const pages: Array<{ file: string; active: WorkspaceSection }> = [
      { file: "sp/app/workspace/page.tsx", active: "people" },
      { file: "sp/app/workspace/schedule/page.tsx", active: "schedule" },
      { file: "sp/app/workspace/notices/page.tsx", active: "notices" },
      { file: "sp/app/workspace/attendance/page.tsx", active: "attendance" },
      { file: "sp/app/workspace/devices/page.tsx", active: "devices" },
      { file: "sp/app/workspace/hall/page.tsx", active: "hall" },
      { file: "sp/app/workspace/import/page.tsx", active: "import" },
    ];

    for (const page of pages) {
      const content = readFileSync(resolve(process.cwd(), page.file), "utf8");
      expect(content).toContain(`<WorkspaceSubnav active="${page.active}" />`);
      expect(content).not.toContain('aria-label="Workspace sections"');
    }
  });
});

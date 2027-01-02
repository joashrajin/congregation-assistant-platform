import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { describe, expect, it } from "vitest";
import { eventTypeLabel } from "../sp/lib/mobile-special-events";

interface VNode {
  tag: string | symbol | ((props: Record<string, unknown>) => unknown);
  props: Record<string, unknown>;
  children: unknown[];
}

const FRAGMENT = Symbol("Fragment");
const VOID_TAGS = new Set(["input", "br", "hr", "img", "meta", "link"]);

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
  for (const [rawKey, value] of Object.entries(vnode.props)) {
    if (
      rawKey === "children" ||
      rawKey === "key" ||
      rawKey === "style" ||
      value === undefined ||
      value === false ||
      value === null
    ) {
      continue;
    }
    const attrName =
      rawKey === "className"
        ? "class"
        : rawKey === "htmlFor"
          ? "for"
          : rawKey === "tabIndex"
            ? "tabindex"
            : rawKey === "defaultValue"
              ? "value"
              : rawKey === "defaultChecked"
                ? "checked"
                : rawKey;
    if (value === true) {
      attrs.push(attrName);
    } else if (typeof value === "function") {
      attrs.push(`${attrName}="[action]"`);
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

async function loadDataTable(): Promise<(props: Record<string, unknown>) => unknown> {
  const fullPath = resolve(process.cwd(), "sp/components/DataTable.tsx");
  const source = readFileSync(fullPath, "utf8");
  const transformed = await transformWithOxc(source, fullPath, {
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .replace("export function DataTable", "function DataTable");

  const factory = new Function("__h", "__Fragment", `${body}\nreturn DataTable;`);
  return factory(h, FRAGMENT) as (props: Record<string, unknown>) => unknown;
}

async function loadActionButton(): Promise<(props: Record<string, unknown>) => unknown> {
  const fullPath = resolve(process.cwd(), "sp/components/ActionButton.tsx");
  const source = readFileSync(fullPath, "utf8");
  const transformed = await transformWithOxc(source, fullPath, {
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .replace("export function ActionButton", "function ActionButton");

  const factory = new Function("__h", "__Fragment", `${body}\nreturn ActionButton;`);
  return factory(h, FRAGMENT) as (props: Record<string, unknown>) => unknown;
}

async function loadPage(
  relativePath: string,
  bindings: Record<string, unknown>,
): Promise<(props: Record<string, unknown>) => Promise<unknown>> {
  const fullPath = resolve(process.cwd(), relativePath);
  const source = readFileSync(fullPath, "utf8");
  const transformed = await transformWithOxc(source, fullPath, {
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .replace(/export\s+const\s+\w+\s*=[\s\S]*?;\n/g, "")
    .replace(/export\s+default\s+async\s+function\s+(\w+)/, "async function PageComponent");

  const AppShell = (props: Record<string, unknown>) => h(FRAGMENT, null, props.children);
  const allBindings = { AppShell, ...bindings };
  const names = Object.keys(allBindings);
  const values = Object.values(allBindings);
  const factory = new Function(
    "__h",
    "__Fragment",
    ...names,
    `${body}\nreturn PageComponent;`,
  );
  return factory(h, FRAGMENT, ...values) as (
    props: Record<string, unknown>,
  ) => Promise<unknown>;
}

describe("DataTable component", () => {
  it("renders scrollable region, aria-labelledby, caption, col headers, row headers, and JSX cells", async () => {
    const DataTable = await loadDataTable();
    const html = renderToHtml(
      DataTable({
        id: "demo-table",
        caption: "Demo items",
        columns: [
          { key: "code", header: "Code", isRowHeader: true },
          { key: "name", header: "Name" },
          { key: "action", header: "Action" },
        ],
        rows: [
          {
            key: "r1",
            cells: [
              "M-01",
              "Inspect fire extinguisher",
              h("form", { action: () => {} }, h("button", { type: "submit" }, "Delete")),
            ],
          },
        ],
      }),
    );

    expect(html).toContain(
      '<div class="table-wrap" tabindex="0" role="region" aria-labelledby="demo-table-caption">',
    );
    expect(html).toContain('<caption id="demo-table-caption">Demo items</caption>');
    expect(html).toContain('<th scope="col">Code</th>');
    expect(html).toContain('<th scope="col">Name</th>');
    expect(html).toContain('<th scope="col">Action</th>');
    expect(html).toContain('<th scope="row">M-01</th>');
    expect(html).toContain("<td>Inspect fire extinguisher</td>");
    expect(html).toContain('<button type="submit">Delete</button>');
  });

  it("applies sr-only class when captionHidden is true and derives captionId from caption when id is omitted", async () => {
    const DataTable = await loadDataTable();
    const html = renderToHtml(
      DataTable({
        caption: "Scheduled special events",
        captionHidden: true,
        className: "extra-wrap",
        columns: [{ key: "col1", header: "Column 1" }],
        rows: [{ key: "1", cells: ["Value"] }],
      }),
    );

    expect(html).toContain(
      '<div class="table-wrap extra-wrap" tabindex="0" role="region" aria-labelledby="scheduled-special-events-caption">',
    );
    expect(html).toContain(
      '<caption id="scheduled-special-events-caption" class="sr-only">Scheduled special events</caption>',
    );
  });

  it("throws when caption is empty or columns array is empty", async () => {
    const DataTable = await loadDataTable();

    expect(() =>
      DataTable({
        caption: "   ",
        columns: [{ key: "a", header: "A" }],
        rows: [],
      }),
    ).toThrow(/caption/i);

    expect(() =>
      DataTable({
        caption: "Valid caption",
        columns: [],
        rows: [],
      }),
    ).toThrow(/column/i);
  });
});

describe("Workspace pages using DataTable", () => {
  const emptyFormState = () => ({ pending: false, error: null, result: null, values: {} });
  const stubLink = (props: Record<string, unknown>) =>
    h("a", { href: props.href, className: props.className }, props.children);
  const stubSubnav = () => h("nav", { className: "subnav-pills" }, "Subnav");
  const stubAction = () => {};

  it("renders notices/page.tsx Special events table through DataTable with preserved Delete form", async () => {
    const DataTable = await loadDataTable();
    const ActionButton = await loadActionButton();
    const Page = await loadPage("sp/app/workspace/notices/page.tsx", {
      ActionButton,
      DataTable,
      WorkspaceSubnav: stubSubnav,
      Link: stubLink,
      useFormState: emptyFormState,
      eventTypeLabel,
      createWorkspaceSpecialEvent: stubAction,
      deleteWorkspaceSpecialEvent: stubAction,
      postWorkspaceNotice: stubAction,
      toggleWorkspaceNoticePin: stubAction,
      turnOffWorkspaceNotice: stubAction,
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            notices: { list: async () => [] },
            special_events: {
              list: async () => [
                {
                  eventUid: "ev-1",
                  eventType: "convention",
                  label: "Regional Convention",
                  startDate: "2026-07-10",
                  endDate: "2026-07-12",
                  cancelsMidweek: true,
                  cancelsWeekend: true,
                },
              ],
            },
          },
        },
      }),
    );

    expect(html).toContain(
      '<div class="table-wrap" tabindex="0" role="region" aria-labelledby="special-events-caption">',
    );
    expect(html).toContain(
      '<caption id="special-events-caption" class="sr-only">Scheduled special events</caption>',
    );
    expect(html).toContain('<th scope="col">Dates</th>');
    expect(html).toContain('<th scope="col">Type</th>');
    expect(html).toContain('<th scope="col">Label</th>');
    expect(html).toContain('<th scope="col">Cancellations</th>');
    expect(html).toContain('<th scope="col">Action</th>');
    expect(html).toContain('<th scope="row">2026-07-10 – 2026-07-12</th>');
    expect(html).toContain("<td>Regional Convention</td>");
    expect(html).toContain("<td>Midweek &amp; weekend</td>");
    expect(html).toContain('<input type="hidden" name="eventUid" value="ev-1">');
    expect(html).toContain(
      '<button type="submit" class="btn btn-secondary">Delete<span class="sr-only"> Regional Convention 2026-07-10</span></button>',
    );
  });

  it("renders hall/cards/page.tsx Task cards and Recent assignments tables through DataTable", async () => {
    const DataTable = await loadDataTable();
    const Page = await loadPage("sp/app/workspace/hall/cards/page.tsx", {
      DataTable,
      WorkspaceSubnav: stubSubnav,
      Link: stubLink,
      useFormState: emptyFormState,
      createHallMaintenanceAssignment: stubAction,
      createHallMaintenanceCard: stubAction,
    });

    const html = renderToHtml(
      await Page({
        db: {
          system: {
            hall_bridge_cards: {
              list: async () => [
                {
                  bridgeCardId: "card-1",
                  code: "M-01",
                  title: "Roof gutter inspection",
                  category: "roof",
                  frequencyMonths: 6,
                  isHighRisk: true,
                  defaultHolderPeerId: "north",
                },
              ],
            },
            hall_bridge_assignments: {
              list: async () => [
                {
                  bridgeAssignmentId: "asg-1",
                  code: "M-01",
                  scheduledMonth: "2026-08",
                  dueDate: "2026-08-15",
                  holderPeerId: "north",
                  status: "scheduled",
                },
              ],
            },
            hall_bridge_peers: {
              list: async () => [],
            },
          },
        },
      }),
    );

    expect(html).toContain(
      '<div class="table-wrap" tabindex="0" role="region" aria-labelledby="hall-task-cards-caption">',
    );
    expect(html).toContain(
      '<caption id="hall-task-cards-caption" class="sr-only">Maintenance task cards</caption>',
    );
    expect(html).toContain('<th scope="col">Code</th>');
    expect(html).toContain('<th scope="col">Title</th>');
    expect(html).toContain('<th scope="col">Category</th>');
    expect(html).toContain('<th scope="col">Every</th>');
    expect(html).toContain('<th scope="col">Risk</th>');
    expect(html).toContain('<th scope="row">M-01</th>');
    expect(html).toContain("<td>Roof gutter inspection</td>");
    expect(html).toContain("<td>6 mo</td>");
    expect(html).toContain("<td>High</td>");

    expect(html).toContain(
      '<div class="table-wrap" tabindex="0" role="region" aria-labelledby="hall-recent-assignments-caption">',
    );
    expect(html).toContain(
      '<caption id="hall-recent-assignments-caption" class="sr-only">Recent maintenance assignments</caption>',
    );
    expect(html).toContain('<th scope="col">Month</th>');
    expect(html).toContain('<th scope="col">Holder</th>');
    expect(html).toContain('<th scope="col">Status</th>');
    expect(html).toContain('<th scope="row">2026-08</th>');
    expect(html).toContain("<td>north</td>");
    expect(html).toContain("<td>scheduled</td>");
  });
});

describe("sp/app/site.css table and accessibility styles", () => {
  it("defines .sr-only, .table-wrap, .table-wrap:focus-visible, and base table rules", () => {
    const css = readFileSync(resolve(process.cwd(), "sp/app/site.css"), "utf8");
    expect(css).toContain(".sr-only");
    expect(css).toContain(".table-wrap {");
    expect(css).toContain("overflow-x: auto;");
    expect(css).toContain("max-width: 100%;");
    expect(css).toContain(".table-wrap:focus-visible");
    expect(css).toContain("outline: 3px solid var(--focus-ring);");
    expect(css).toContain("outline-offset: 2px;");
    expect(css).toContain("table {");
    expect(css).toContain("caption {");
    expect(css).toContain("thead th {");
  });
});

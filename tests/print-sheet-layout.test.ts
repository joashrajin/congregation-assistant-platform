import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { describe, expect, it } from "vitest";
import { csvDataUri, type PrintableTableData } from "../sp/lib/print-exports";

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

function formatStyleObject(style: Record<string, unknown>): string {
  const declarations: string[] = [];
  for (const [prop, val] of Object.entries(style)) {
    if (val === undefined || val === null) continue;
    const cssProp = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
    declarations.push(`${cssProp}: ${String(val)}`);
  }
  return declarations.join("; ");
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
    if (
      key === "children" ||
      key === "key" ||
      value === undefined ||
      value === false ||
      value === null
    ) {
      continue;
    }
    const attrName =
      key === "className" ? "class" : key === "tabIndex" ? "tabindex" : key;
    if (key === "style" && typeof value === "object") {
      const cssText = formatStyleObject(value as Record<string, unknown>);
      if (cssText !== "") {
        attrs.push(`style="${escapeHtml(cssText)}"`);
      }
    } else if (value === true) {
      attrs.push(attrName);
    } else {
      attrs.push(`${attrName}="${escapeHtml(String(value))}"`);
    }
  }
  const inner = vnode.children.map((c) => renderToHtml(c)).join("");
  return `<${tag}${attrs.length > 0 ? ` ${attrs.join(" ")}` : ""}>${inner}</${tag}>`;
}

interface PrintSheetLayoutRenderProps {
  tableData: PrintableTableData;
  congregationName: string;
  metaSummary: string;
  csvFilename: string;
  rowKeyPrefix: string;
  rowHeaderColumnIndex?: number;
  emptyMessage?: string;
  toolbarActions?: unknown;
  beforeTable?: unknown;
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

async function loadPrintSheetLayout(): Promise<
  (props: PrintSheetLayoutRenderProps) => unknown
> {
  const DataTable = await loadDataTable();
  const fullPath = resolve(process.cwd(), "sp/components/PrintSheetLayout.tsx");
  const source = readFileSync(fullPath, "utf8");
  const transformed = await transformWithOxc(source, fullPath, {
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .replace("export function PrintSheetLayout", "function PrintSheetLayout");

  const Link = (props: Record<string, unknown>) =>
    h(
      "a",
      {
        href: props.href,
        className: props.className,
      },
      props.children,
    );

  const factory = new Function(
    "__h",
    "__Fragment",
    "Link",
    "csvDataUri",
    "DataTable",
    `${body}\nreturn PrintSheetLayout;`,
  );

  return factory(h, FRAGMENT, Link, csvDataUri, DataTable) as (
    props: PrintSheetLayoutRenderProps,
  ) => unknown;
}

const SAMPLE_TABLE: PrintableTableData = {
  title: "Meeting Schedule",
  headers: ["Week", "Part", "Assignee"],
  rows: [
    ["JAN 4-10", "Bible Reading", "Alex Example"],
    ["JAN 11-17", "Talk", "Sam Sample"],
  ],
  csv: "Week,Part,Assignee\nJAN 4-10,Bible Reading,Alex Example\nJAN 11-17,Talk,Sam Sample",
};

describe("PrintSheetLayout", () => {
  it("renders toolbar back link, optional toolbarActions, CSV download attributes, and print meta", async () => {
    const PrintSheetLayout = await loadPrintSheetLayout();
    const tree = PrintSheetLayout({
      tableData: SAMPLE_TABLE,
      congregationName: "North Congregation",
      metaSummary: "2 week(s)",
      csvFilename: "meeting-schedule.csv",
      rowKeyPrefix: "sched",
      toolbarActions: h("a", { className: "pill-link", href: "/workspace/schedule" }, "Edit schedule"),
    });
    const html = renderToHtml(tree);

    expect(html).toContain('<div class="print-toolbar no-print">');
    expect(html).toContain('<a href="/workspace/prints" class="pill-link">← Printable sheets</a>');
    expect(html).toContain('<a class="pill-link" href="/workspace/schedule">Edit schedule</a>');
    expect(html).toContain(
      `<a class="button button-secondary" href="${csvDataUri(SAMPLE_TABLE.csv)}" download="meeting-schedule.csv">Download CSV</a>`,
    );

    const backIdx = html.indexOf("← Printable sheets");
    const actionIdx = html.indexOf("Edit schedule");
    const downloadIdx = html.indexOf("Download CSV");
    expect(backIdx).toBeGreaterThan(-1);
    expect(actionIdx).toBeGreaterThan(backIdx);
    expect(downloadIdx).toBeGreaterThan(actionIdx);

    expect(html).toContain('<section class="print-sheet">');
    expect(html).toContain("<h1>Meeting Schedule</h1>");
    expect(html).toContain(
      '<p class="print-meta">North Congregation · 2 week(s) · Use browser Print (<code>Ctrl+P</code> / <code>⌘+P</code>) to print or save as PDF.</p>',
    );
  });

  it("renders table through DataTable with print variant, caption, col/row scopes, and rowKeyPrefix keys without top margin when beforeTable is omitted", async () => {
    const PrintSheetLayout = await loadPrintSheetLayout();
    const tree = PrintSheetLayout({
      tableData: SAMPLE_TABLE,
      congregationName: "North Congregation",
      metaSummary: "2 week(s)",
      csvFilename: "meeting-schedule.csv",
      rowKeyPrefix: "sched",
    });
    const html = renderToHtml(tree);

    expect(html).toContain(
      '<div class="print-table-wrap" tabindex="0" role="region" aria-labelledby="sched-caption"><table class="print-table">',
    );
    expect(html).toContain(
      '<caption id="sched-caption" class="sr-only">Meeting Schedule</caption>',
    );
    expect(html).not.toContain("margin-top: 1rem");
    expect(html).toContain('<th scope="col">Week</th>');
    expect(html).toContain('<th scope="col">Part</th>');
    expect(html).toContain('<th scope="col">Assignee</th>');
    expect(html).toContain('<th scope="row">JAN 4-10</th>');
    expect(html).toContain('<th scope="row">JAN 11-17</th>');
    expect(html).toContain("<td>Alex Example</td>");
    expect(html).toContain("<td>Sam Sample</td>");
  });

  it("supports custom rowHeaderColumnIndex for identifying columns other than index 0", async () => {
    const PrintSheetLayout = await loadPrintSheetLayout();
    const html = renderToHtml(
      PrintSheetLayout({
        tableData: SAMPLE_TABLE,
        congregationName: "North Congregation",
        metaSummary: "2 week(s)",
        csvFilename: "meeting-schedule.csv",
        rowKeyPrefix: "sched",
        rowHeaderColumnIndex: 1,
      }),
    );

    expect(html).toContain("<td>JAN 4-10</td>");
    expect(html).toContain('<th scope="row">Bible Reading</th>');
    expect(html).toContain('<th scope="row">Talk</th>');
  });

  it("renders beforeTable above .print-table-wrap and applies marginTop: 1rem", async () => {
    const PrintSheetLayout = await loadPrintSheetLayout();
    const tree = PrintSheetLayout({
      tableData: SAMPLE_TABLE,
      congregationName: "North Congregation",
      metaSummary: "Period: 2026-12",
      csvFilename: "s1-branch-report-2026-12.csv",
      rowKeyPrefix: "s1",
      beforeTable: h("div", { className: "stat-grid" }, "Summary cards"),
    });
    const html = renderToHtml(tree);

    expect(html).toContain('<div class="stat-grid">Summary cards</div>');
    expect(html).toContain(
      '<div class="print-table-wrap" style="margin-top: 1rem" tabindex="0" role="region" aria-labelledby="s1-caption">',
    );
    expect(html.indexOf("stat-grid")).toBeLessThan(html.indexOf("print-table-wrap"));
  });

  it("renders eyebrow-note empty state when emptyMessage is provided and rows are empty", async () => {
    const PrintSheetLayout = await loadPrintSheetLayout();
    const emptyTable: PrintableTableData = {
      title: "Territory Record Sheet",
      headers: ["Code", "Territory"],
      rows: [],
      csv: "Code,Territory",
    };

    const html = renderToHtml(
      PrintSheetLayout({
        tableData: emptyTable,
        congregationName: "Congregation",
        metaSummary: "0 territory record(s)",
        csvFilename: "territory-record-sheet.csv",
        rowKeyPrefix: "terr",
        emptyMessage: "No territory records found.",
      }),
    );

    expect(html).toContain('<p class="eyebrow-note">No territory records found.</p>');
    expect(html).not.toContain('class="print-table-wrap"');
  });

  it("renders the table instead of an empty note when emptyMessage is omitted", async () => {
    const PrintSheetLayout = await loadPrintSheetLayout();
    const emptyTable: PrintableTableData = {
      title: "S-1 Branch Report",
      headers: ["Section", "Value"],
      rows: [],
      csv: "Section,Value",
    };

    const html = renderToHtml(
      PrintSheetLayout({
        tableData: emptyTable,
        congregationName: "Congregation",
        metaSummary: "Period: 2026-12",
        csvFilename: "s1-branch-report-2026-12.csv",
        rowKeyPrefix: "s1",
      }),
    );

    expect(html).toContain(
      '<div class="print-table-wrap" tabindex="0" role="region" aria-labelledby="s1-caption"><table class="print-table">',
    );
    expect(html).not.toContain('class="eyebrow-note"');
  });
});

import { Link, type ReactNode } from "spacepress/app";
import { csvDataUri, type PrintableTableData } from "../lib/print-exports";
import { DataTable } from "./DataTable";

export interface PrintSheetLayoutProps {
  tableData: PrintableTableData;
  congregationName: string;
  metaSummary: string;
  csvFilename: string;
  rowKeyPrefix: string;
  rowHeaderColumnIndex?: number;
  emptyMessage?: string;
  toolbarActions?: ReactNode;
  beforeTable?: ReactNode;
}

export function PrintSheetLayout({
  tableData,
  congregationName,
  metaSummary,
  csvFilename,
  rowKeyPrefix,
  rowHeaderColumnIndex = 0,
  emptyMessage,
  toolbarActions,
  beforeTable,
}: PrintSheetLayoutProps) {
  const downloadHref = csvDataUri(tableData.csv);
  const hasToolbarActions = toolbarActions !== undefined && toolbarActions !== null;
  const hasBeforeTable = beforeTable !== undefined && beforeTable !== null;
  const showEmptyState =
    emptyMessage !== undefined && emptyMessage !== "" && tableData.rows.length === 0;
  const columns = tableData.headers.map((header, colIdx) => ({
    key: `${rowKeyPrefix}-col-${String(colIdx)}`,
    header,
    isRowHeader: colIdx === rowHeaderColumnIndex,
  }));
  const rows = tableData.rows.map((row, rowIdx) => ({
    key: `${rowKeyPrefix}-${String(rowIdx)}`,
    cells: row,
  }));

  return (
    <>
      <div className="print-toolbar no-print">
        <Link className="pill-link" href="/workspace/prints">
          ← Printable sheets
        </Link>
        {hasToolbarActions ? toolbarActions : null}
        <a className="button button-secondary" href={downloadHref} download={csvFilename}>
          Download CSV
        </a>
      </div>

      <section className="print-sheet">
        <h1>{tableData.title}</h1>
        <p className="print-meta">
          {congregationName} · {metaSummary} · Use browser Print (<code>Ctrl+P</code> /{" "}
          <code>⌘+P</code>) to print or save as PDF.
        </p>

        {hasBeforeTable ? beforeTable : null}

        {showEmptyState ? (
          <p className="eyebrow-note">{emptyMessage}</p>
        ) : (
          <DataTable
            variant="print"
            id={rowKeyPrefix}
            caption={tableData.title}
            captionHidden
            style={hasBeforeTable ? { marginTop: "1rem" } : undefined}
            columns={columns}
            rows={rows}
          />
        )}
      </section>
    </>
  );
}

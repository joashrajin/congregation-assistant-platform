import { Link, type ReactNode } from "spacepress/app";
import { csvDataUri, type PrintableTableData } from "../lib/print-exports";

export interface PrintSheetLayoutProps {
  tableData: PrintableTableData;
  congregationName: string;
  metaSummary: string;
  csvFilename: string;
  rowKeyPrefix: string;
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
  emptyMessage,
  toolbarActions,
  beforeTable,
}: PrintSheetLayoutProps) {
  const downloadHref = csvDataUri(tableData.csv);
  const hasToolbarActions = toolbarActions !== undefined && toolbarActions !== null;
  const hasBeforeTable = beforeTable !== undefined && beforeTable !== null;
  const showEmptyState =
    emptyMessage !== undefined && emptyMessage !== "" && tableData.rows.length === 0;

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
          <div
            className="print-table-wrap"
            style={hasBeforeTable ? { marginTop: "1rem" } : undefined}
          >
            <table className="print-table">
              <thead>
                <tr>
                  {tableData.headers.map((header) => (
                    <th key={header} scope="col">
                      {header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tableData.rows.map((row, rowIdx) => (
                  <tr key={`${rowKeyPrefix}-${String(rowIdx)}`}>
                    {row.map((cell, cellIdx) => (
                      <td key={`${rowKeyPrefix}-${String(rowIdx)}-${String(cellIdx)}`}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

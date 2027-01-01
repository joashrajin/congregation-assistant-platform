import { AppShell } from "../../../../components/AppShell";
import { Link, type PageProps } from "spacepress/app";
import {
  csvDataUri,
  formatTerritoriesPrintExport,
} from "../../../../lib/print-exports";

export const access = "admin";

export const metadata = {
  title: "Print: Territory record sheet",
  description: "Printable congregation territory assignment and coverage record sheet.",
  robots: { index: false, follow: false },
};

export default async function PrintTerritoriesPage({ db, user }: PageProps) {
  const [settingsRows, territories] = await Promise.all([
    db.system.workspace_settings.list({
      where: { singletonKey: "default" },
      limit: 1,
      columns: { congregationName: true },
    }),
    db.system.territories.list({
      orderBy: { code: "asc" },
      limit: 500,
    }),
  ]);

  const settings = settingsRows[0];
  const congregationName = settings ? settings.congregationName : "Congregation";
  const tableData = formatTerritoriesPrintExport(territories);
  const downloadHref = csvDataUri(tableData.csv);

  return (
    <AppShell currentPath="/workspace/prints/territories" user={user}>
      <div className="print-toolbar no-print">
        <Link className="pill-link" href="/workspace/prints">
          ← Printable sheets
        </Link>
        <a
          className="button button-secondary"
          href={downloadHref}
          download="territory-record-sheet.csv"
        >
          Download CSV
        </a>
      </div>

      <section className="print-sheet">
        <h1>{tableData.title}</h1>
        <p className="print-meta">
          {congregationName} · {territories.length} territory record(s) · Use browser Print (
          <code>Ctrl+P</code> / <code>⌘+P</code>) to print or save as PDF.
        </p>

        {tableData.rows.length === 0 ? (
          <p className="eyebrow-note">No territory records found.</p>
        ) : (
          <div className="print-table-wrap">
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
                  <tr key={`terr-${String(rowIdx)}`}>
                    {row.map((cell, cellIdx) => (
                      <td key={`terr-${String(rowIdx)}-${String(cellIdx)}`}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </AppShell>
  );
}

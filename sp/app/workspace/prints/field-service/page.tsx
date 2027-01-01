import { AppShell } from "../../../../components/AppShell";
import { Link, type PageProps } from "spacepress/app";
import {
  csvDataUri,
  formatFieldServicePrintExport,
} from "../../../../lib/print-exports";

export const access = "admin";

export const metadata = {
  title: "Print: Field service & group visits",
  description: "Printable field service arrangements and scheduled group overseer visits.",
  robots: { index: false, follow: false },
};

export default async function PrintFieldServicePage({ db, user }: PageProps) {
  const [settingsRows, arrangements, visits] = await Promise.all([
    db.system.workspace_settings.list({
      where: { singletonKey: "default" },
      limit: 1,
      columns: { congregationName: true },
    }),
    db.system.field_service_arrangements.list({
      orderBy: { weekday: "asc" },
      limit: 100,
    }),
    db.system.group_visits.list({
      orderBy: { visitDate: "asc" },
      limit: 100,
    }),
  ]);

  const settings = settingsRows[0];
  const congregationName = settings ? settings.congregationName : "Congregation";
  const tableData = formatFieldServicePrintExport(arrangements, visits);
  const downloadHref = csvDataUri(tableData.csv);

  return (
    <AppShell currentPath="/workspace/prints/field-service" user={user}>
      <div className="print-toolbar no-print">
        <Link className="pill-link" href="/workspace/prints">
          ← Printable sheets
        </Link>
        <a
          className="button button-secondary"
          href={downloadHref}
          download="field-service-and-visits.csv"
        >
          Download CSV
        </a>
      </div>

      <section className="print-sheet">
        <h1>{tableData.title}</h1>
        <p className="print-meta">
          {congregationName} · {arrangements.length} arrangement(s), {visits.length} group visit(s)
          · Use browser Print (<code>Ctrl+P</code> / <code>⌘+P</code>) to print or save as PDF.
        </p>

        {tableData.rows.length === 0 ? (
          <p className="eyebrow-note">No field service arrangements or group visits recorded yet.</p>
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
                  <tr key={`fs-${String(rowIdx)}`}>
                    {row.map((cell, cellIdx) => (
                      <td key={`fs-${String(rowIdx)}-${String(cellIdx)}`}>{cell}</td>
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

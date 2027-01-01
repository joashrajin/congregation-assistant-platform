import { AppShell } from "../../../../components/AppShell";
import { Link, type PageProps } from "spacepress/app";
import {
  csvDataUri,
  formatPublicTalksPrintExport,
} from "../../../../lib/print-exports";

export const access = "admin";

export const metadata = {
  title: "Print: Public talks & away talks",
  description: "Printable public talk programme and outgoing away talks sheet.",
  robots: { index: false, follow: false },
};

export default async function PrintPublicTalksPage({ db, user }: PageProps) {
  const [settingsRows, talks, awayTalks] = await Promise.all([
    db.system.workspace_settings.list({
      where: { singletonKey: "default" },
      limit: 1,
      columns: { congregationName: true },
    }),
    db.system.public_talks.list({
      orderBy: { talkDate: "asc" },
      limit: 100,
    }),
    db.system.away_talks.list({
      orderBy: { talkDate: "asc" },
      limit: 100,
    }),
  ]);

  const settings = settingsRows[0];
  const congregationName = settings ? settings.congregationName : "Congregation";
  const tableData = formatPublicTalksPrintExport(talks, awayTalks);
  const downloadHref = csvDataUri(tableData.csv);

  return (
    <AppShell currentPath="/workspace/prints/public-talks" user={user}>
      <div className="print-toolbar no-print">
        <Link className="pill-link" href="/workspace/prints">
          ← Printable sheets
        </Link>
        <a
          className="button button-secondary"
          href={downloadHref}
          download="public-talk-programme.csv"
        >
          Download CSV
        </a>
      </div>

      <section className="print-sheet">
        <h1>{tableData.title}</h1>
        <p className="print-meta">
          {congregationName} · {talks.length} home talk(s), {awayTalks.length} away talk(s) · Use
          browser Print (<code>Ctrl+P</code> / <code>⌘+P</code>) to print or save as PDF.
        </p>

        {tableData.rows.length === 0 ? (
          <p className="eyebrow-note">No public talks or away talks scheduled yet.</p>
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
                  <tr key={`talks-${String(rowIdx)}`}>
                    {row.map((cell, cellIdx) => (
                      <td key={`talks-${String(rowIdx)}-${String(cellIdx)}`}>{cell}</td>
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

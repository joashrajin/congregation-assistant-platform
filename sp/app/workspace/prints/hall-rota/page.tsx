import { AppShell } from "../../../../components/AppShell";
import { Link, type PageProps } from "spacepress/app";
import {
  csvDataUri,
  formatHallRotaPrintExport,
} from "../../../../lib/print-exports";

export const access = "admin";

export const metadata = {
  title: "Print: Shared hall rota",
  description: "Printable shared Kingdom Hall cleaning and gardening rota.",
  robots: { index: false, follow: false },
};

export default async function PrintHallRotaPage({ db, user }: PageProps) {
  const [settingsRows, peers, duties] = await Promise.all([
    db.system.workspace_settings.list({
      where: { singletonKey: "default" },
      limit: 1,
      columns: { congregationName: true },
    }),
    db.system.hall_bridge_peers.list({
      orderBy: { displayName: "asc" },
      limit: 50,
      columns: { id: true, peerId: true, displayName: true, hallName: true },
    }),
    db.system.hall_bridge_duties.list({
      orderBy: { weekStart: "asc" },
      limit: 200,
      columns: {
        id: true,
        weekStart: true,
        duty: true,
        holderPeerId: true,
        localGroupLabel: true,
      },
    }),
  ]);

  const settings = settingsRows[0];
  const congregationName = settings ? settings.congregationName : "Congregation";
  const peerNamesById: Record<string, string> = {};
  for (let i = 0; i < peers.length; i += 1) {
    const peer = peers[i];
    if (peer) peerNamesById[`p:${peer.peerId}`] = peer.displayName;
  }

  const tableData = formatHallRotaPrintExport(duties, peerNamesById);
  const downloadHref = csvDataUri(tableData.csv);

  return (
    <AppShell currentPath="/workspace/prints/hall-rota" user={user}>
      <div className="print-toolbar no-print">
        <Link className="pill-link" href="/workspace/prints">
          ← Printable sheets
        </Link>
        <Link className="pill-link" href="/workspace/hall">
          Manage hall rota
        </Link>
        <a className="button button-secondary" href={downloadHref} download="shared-hall-rota.csv">
          Download CSV
        </a>
      </div>

      <section className="print-sheet">
        <h1>{tableData.title}</h1>
        <p className="print-meta">
          {congregationName} · {duties.length} duty entry/entries · Use browser Print (
          <code>Ctrl+P</code> / <code>⌘+P</code>) to print or save as PDF.
        </p>

        {tableData.rows.length === 0 ? (
          <p className="eyebrow-note">No shared hall rota duties recorded yet.</p>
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
                  <tr key={`rota-${String(rowIdx)}`}>
                    {row.map((cell, cellIdx) => (
                      <td key={`rota-${String(rowIdx)}-${String(cellIdx)}`}>{cell}</td>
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

import { AppShell } from "../../../../components/AppShell";
import { PrintSheetLayout } from "../../../../components/PrintSheetLayout";
import { Link, type PageProps } from "spacepress/app";
import {
  formatHallRotaPrintExport,
  resolveCongregationName,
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

  const congregationName = resolveCongregationName(settingsRows);
  const peerNamesById: Record<string, string> = {};
  for (let i = 0; i < peers.length; i += 1) {
    const peer = peers[i];
    if (peer) peerNamesById[`p:${peer.peerId}`] = peer.displayName;
  }

  const tableData = formatHallRotaPrintExport(duties, peerNamesById);

  return (
    <AppShell currentPath="/workspace/prints/hall-rota" user={user}>
      <PrintSheetLayout
        tableData={tableData}
        congregationName={congregationName}
        metaSummary={`${String(duties.length)} duty entry/entries`}
        csvFilename="shared-hall-rota.csv"
        rowKeyPrefix="rota"
        emptyMessage="No shared hall rota duties recorded yet."
        toolbarActions={
          <Link className="pill-link" href="/workspace/hall">
            Manage hall rota
          </Link>
        }
      />
    </AppShell>
  );
}

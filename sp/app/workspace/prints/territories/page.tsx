import { AppShell } from "../../../../components/AppShell";
import { PrintSheetLayout } from "../../../../components/PrintSheetLayout";
import type { PageProps } from "spacepress/app";
import {
  formatTerritoriesPrintExport,
  resolveCongregationName,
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

  const congregationName = resolveCongregationName(settingsRows);
  const tableData = formatTerritoriesPrintExport(territories);

  return (
    <AppShell currentPath="/workspace/prints/territories" user={user}>
      <PrintSheetLayout
        tableData={tableData}
        congregationName={congregationName}
        metaSummary={`${String(territories.length)} territory record(s)`}
        csvFilename="territory-record-sheet.csv"
        rowKeyPrefix="terr"
        emptyMessage="No territory records found."
      />
    </AppShell>
  );
}

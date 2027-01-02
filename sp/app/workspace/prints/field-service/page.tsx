import { AppShell } from "../../../../components/AppShell";
import { PrintSheetLayout } from "../../../../components/PrintSheetLayout";
import type { PageProps } from "spacepress/app";
import {
  formatFieldServicePrintExport,
  resolveCongregationName,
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

  const congregationName = resolveCongregationName(settingsRows);
  const tableData = formatFieldServicePrintExport(arrangements, visits);

  return (
    <AppShell currentPath="/workspace/prints/field-service" user={user}>
      <PrintSheetLayout
        tableData={tableData}
        congregationName={congregationName}
        metaSummary={`${String(arrangements.length)} arrangement(s), ${String(visits.length)} group visit(s)`}
        csvFilename="field-service-and-visits.csv"
        rowKeyPrefix="fs"
        rowHeaderColumnIndex={1}
        emptyMessage="No field service arrangements or group visits recorded yet."
      />
    </AppShell>
  );
}

import { AppShell } from "../../../../components/AppShell";
import { PrintSheetLayout } from "../../../../components/PrintSheetLayout";
import type { PageProps } from "spacepress/app";
import {
  formatPublicTalksPrintExport,
  resolveCongregationName,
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

  const congregationName = resolveCongregationName(settingsRows);
  const tableData = formatPublicTalksPrintExport(talks, awayTalks);

  return (
    <AppShell currentPath="/workspace/prints/public-talks" user={user}>
      <PrintSheetLayout
        tableData={tableData}
        congregationName={congregationName}
        metaSummary={`${String(talks.length)} home talk(s), ${String(awayTalks.length)} away talk(s)`}
        csvFilename="public-talk-programme.csv"
        rowKeyPrefix="talks"
        rowHeaderColumnIndex={1}
        emptyMessage="No public talks or away talks scheduled yet."
      />
    </AppShell>
  );
}

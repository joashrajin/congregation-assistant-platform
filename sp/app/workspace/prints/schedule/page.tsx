import { AppShell } from "../../../../components/AppShell";
import { PrintSheetLayout } from "../../../../components/PrintSheetLayout";
import { f } from "spacepress";
import { Link, type PageProps } from "spacepress/app";
import { indexParticipantsById } from "../../../../lib/participant-lookup";
import {
  formatSchedulePrintExport,
  resolveCongregationName,
} from "../../../../lib/print-exports";

export const access = "admin";

export const metadata = {
  title: "Print: Meeting schedule",
  description: "Printable midweek and weekend meeting schedule sheet.",
  robots: { index: false, follow: false },
};

export const search = {
  month: f.text().optional(),
};

export default async function PrintSchedulePage({
  db,
  search: query,
  user,
}: PageProps<"workspace/prints/schedule", { month?: string }>) {
  const monthFilter = (query?.month ?? "").trim();
  const hasValidMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(monthFilter);

  const [settingsRows, weeks, participants] = await Promise.all([
    db.system.workspace_settings.list({
      where: { singletonKey: "default" },
      limit: 1,
      columns: { congregationName: true },
    }),
    hasValidMonth
      ? db.system.meeting_weeks.list({
          where: { archived: false, scheduleMonth: monthFilter },
          orderBy: { meetingDate: "asc" },
          limit: 12,
        })
      : db.system.meeting_weeks.list({
          where: { archived: false },
          orderBy: { meetingDate: "asc" },
          limit: 24,
        }),
    db.system.participants.list({
      where: { active: true },
      orderBy: { displayName: "asc" },
      limit: 500,
      columns: { id: true, participantUid: true, displayName: true },
    }),
  ]);

  const weekIds: number[] = [];
  for (let i = 0; i < weeks.length; i += 1) {
    const w = weeks[i];
    if (w) weekIds.push(w.id);
  }

  const parts =
    weekIds.length > 0
      ? await db.system.meeting_parts.list({
          where: { weekId: { in: weekIds } },
          orderBy: { partNumber: "asc" },
          limit: 1000,
        })
      : [];

  const congregationName = resolveCongregationName(settingsRows);
  const participantsById = indexParticipantsById(participants);
  const tableData = formatSchedulePrintExport(weeks, parts, participantsById);
  const metaSummary = hasValidMonth
    ? `Month: ${monthFilter} · ${String(weeks.length)} week(s)`
    : `${String(weeks.length)} week(s)`;

  return (
    <AppShell currentPath="/workspace/prints/schedule" user={user}>
      <PrintSheetLayout
        tableData={tableData}
        congregationName={congregationName}
        metaSummary={metaSummary}
        csvFilename="meeting-schedule.csv"
        rowKeyPrefix="sched"
        emptyMessage="No meeting weeks found for this view."
        toolbarActions={
          <Link className="pill-link" href="/workspace/schedule">
            Edit schedule
          </Link>
        }
      />
    </AppShell>
  );
}

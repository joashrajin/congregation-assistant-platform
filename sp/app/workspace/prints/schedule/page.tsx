import { AppShell } from "../../../../components/AppShell";
import { f } from "spacepress";
import { Link, type PageProps } from "spacepress/app";
import { indexParticipantsById } from "../../../../lib/participant-lookup";
import {
  csvDataUri,
  formatSchedulePrintExport,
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

  const settings = settingsRows[0];
  const congregationName = settings ? settings.congregationName : "Congregation";
  const participantsById = indexParticipantsById(participants);
  const tableData = formatSchedulePrintExport(weeks, parts, participantsById);
  const downloadHref = csvDataUri(tableData.csv);

  return (
    <AppShell currentPath="/workspace/prints/schedule" user={user}>
      <div className="print-toolbar no-print">
        <Link className="pill-link" href="/workspace/prints">
          ← Printable sheets
        </Link>
        <Link className="pill-link" href="/workspace/schedule">
          Edit schedule
        </Link>
        <a className="button button-secondary" href={downloadHref} download="meeting-schedule.csv">
          Download CSV
        </a>
      </div>

      <section className="print-sheet">
        <h1>{tableData.title}</h1>
        <p className="print-meta">
          {congregationName}
          {hasValidMonth ? ` · Month: ${monthFilter}` : ""} · {weeks.length} week(s) · Use browser
          Print (<code>Ctrl+P</code> / <code>⌘+P</code>) to print or save as PDF.
        </p>

        {tableData.rows.length === 0 ? (
          <p className="eyebrow-note">No meeting weeks found for this view.</p>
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
                  <tr key={`sched-${String(rowIdx)}`}>
                    {row.map((cell, cellIdx) => (
                      <td key={`sched-${String(rowIdx)}-${String(cellIdx)}`}>{cell}</td>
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

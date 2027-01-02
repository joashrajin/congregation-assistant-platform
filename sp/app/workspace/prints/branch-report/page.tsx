import { AppShell } from "../../../../components/AppShell";
import { PrintSheetLayout } from "../../../../components/PrintSheetLayout";
import { f } from "spacepress";
import { Link, type PageProps } from "spacepress/app";
import {
  buildPeriodKey,
  computeMonthlyS1Totals,
  monthName,
  nextMonthFirstIso,
  previousMonthPeriod,
} from "../../../../lib/mobile-field-service";
import {
  formatBranchReportPrintExport,
  resolveCongregationName,
} from "../../../../lib/print-exports";

export const access = "admin";

export const metadata = {
  title: "Print: S-1 branch report & attendance",
  description: "Printable monthly S-1 branch report and meeting attendance summary.",
  robots: { index: false, follow: false },
};

export const search = {
  month: f.text().optional(),
  year: f.text().optional(),
};

export default async function PrintBranchReportPage({
  db,
  search: query,
  user,
}: PageProps<"workspace/prints/branch-report", { month?: string; year?: string }>) {
  const today = new Date().toISOString().slice(0, 10);
  const prev = previousMonthPeriod(today);
  const qMonth = Number((query?.month ?? "").trim());
  const qYear = Number((query?.year ?? "").trim());
  const month = Number.isInteger(qMonth) && qMonth >= 1 && qMonth <= 12 ? qMonth : prev.month;
  const year = Number.isInteger(qYear) && qYear >= 2000 && qYear <= 2100 ? qYear : prev.year;
  const periodKey = buildPeriodKey(year, month);
  const periodLabel = `${monthName(month)} ${String(year)}`;
  const monthStart = `${periodKey}-01`;
  const nextMonthStart = nextMonthFirstIso(year, month);

  const [branchReportBatch, memorialRows] = await Promise.all([
    Promise.all([
      db.system.workspace_settings.list({
        where: { singletonKey: "default" },
        limit: 1,
        columns: { congregationName: true },
      }),
      db.system.service_reports.list({ where: { year, month }, limit: 500 }),
      db.system.branch_report_submissions.list({ where: { periodKey }, limit: 1 }),
      db.system.attendance_records.list({
        where: { meetingDate: { gte: monthStart, lt: nextMonthStart } },
        orderBy: { meetingDate: "desc" },
        limit: 40,
      }),
    ]),
    db.system.memorial_attendance.list({ where: { year }, limit: 1 }),
  ]);
  const [settingsRows, reports, submissionRows, attendanceRows] = branchReportBatch;

  const congregationName = resolveCongregationName(settingsRows);
  const totals = computeMonthlyS1Totals(reports);
  const submission = submissionRows[0] ?? null;
  const memorialRow = memorialRows[0] ?? null;

  const tableData = formatBranchReportPrintExport(
    periodLabel,
    totals,
    submission,
    attendanceRows,
    memorialRow,
  );

  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;

  return (
    <AppShell currentPath="/workspace/prints/branch-report" user={user}>
      <PrintSheetLayout
        tableData={tableData}
        congregationName={congregationName}
        metaSummary={`Period: ${periodKey}`}
        csvFilename={`s1-branch-report-${periodKey}.csv`}
        rowKeyPrefix="s1"
        rowHeaderColumnIndex={1}
        toolbarActions={
          <>
            <Link
              className="pill-link"
              href={`/workspace/prints/branch-report?year=${prevYear}&month=${prevMonth}`}
            >
              Previous month
            </Link>
            <Link
              className="pill-link"
              href={`/workspace/prints/branch-report?year=${nextYear}&month=${nextMonth}`}
            >
              Next month
            </Link>
          </>
        }
        beforeTable={
          <div className="stat-grid">
            <div className="stat-card">
              <span className="stat-label">Total reports</span>
              <span className="stat-value">{totals.totalReports}</span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Active publishers</span>
              <span className="stat-value">{totals.publishersReporting}</span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Aux pioneers</span>
              <span className="stat-value">{totals.auxiliaryPioneers}</span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Hours / Studies</span>
              <span className="stat-value">
                {totals.totalHours}h · {totals.totalBibleStudies}
              </span>
            </div>
          </div>
        }
      />
    </AppShell>
  );
}

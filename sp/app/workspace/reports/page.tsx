import { f } from "spacepress";
import { Link, useFormState, type PageProps } from "spacepress/app";
import { WorkspaceSubnav } from "../../../components/WorkspaceSubnav";
import { scopedFieldId } from "../../../lib/form-fields";
import {
  buildBranchReportSummary,
  buildPeriodKey,
  computeMonthlyS1Totals,
  monthName,
  previousMonthPeriod,
  tenthsToHours,
  type ServiceReportRowLike,
} from "../../../lib/mobile-field-service";
import { markBranchReportSent, saveWorkspaceServiceReport } from "../../../module-actions";

export const access = "admin";

export const metadata = {
  title: "Field Service Reports",
  description:
    "Review monthly publisher reports, group progress, and S-1 branch submission status.",
  robots: { index: false, follow: false },
};

export const search = {
  month: f.text().optional(),
  year: f.text().optional(),
};

export default async function WorkspaceReportsPage({
  db,
  search: query,
}: PageProps<"workspace/reports", { month?: string; year?: string }>) {
  const saveState = useFormState(saveWorkspaceServiceReport);
  const sendState = useFormState(markBranchReportSent);

  const today = new Date().toISOString().slice(0, 10);
  const prev = previousMonthPeriod(today);
  const qMonth = Number((query?.month ?? "").trim());
  const qYear = Number((query?.year ?? "").trim());
  const month = Number.isInteger(qMonth) && qMonth >= 1 && qMonth <= 12 ? qMonth : prev.month;
  const year = Number.isInteger(qYear) && qYear >= 2000 && qYear <= 2100 ? qYear : prev.year;
  const periodKey = buildPeriodKey(year, month);

  const [participants, reports, submissionRows] = await Promise.all([
    db.system.participants.list({
      where: { active: true },
      orderBy: { displayName: "asc" },
      limit: 500,
    }),
    db.system.service_reports.list({ where: { year, month }, limit: 500 }),
    db.system.branch_report_submissions.list({ where: { periodKey }, limit: 1 }),
  ]);

  const totals = computeMonthlyS1Totals(reports);
  const submission = submissionRows[0] ?? null;
  const branchSummary = buildBranchReportSummary(
    submission,
    submission ? submission.lateReportCount : 0,
    0,
    0,
  );

  const byUid: Record<string, ServiceReportRowLike> = {};
  for (let i = 0; i < reports.length; i += 1) {
    const r = reports[i];
    if (r) byUid[`p:${r.participantUid}`] = r;
  }

  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;

  return (
    <>
      <h1>Field Service Reports</h1>
      <p className="lead">
        Track monthly publisher reports, record entries from the Secretary&apos;s phone, and mark
        the <strong>S-1</strong> branch report as sent.
      </p>

      <WorkspaceSubnav active="reports" />

      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "0.75rem",
          flexWrap: "wrap",
          marginBottom: "1rem",
        }}
      >
        <h2>
          {monthName(month)} {year}
        </h2>
        <div style={{ display: "flex", gap: "0.5rem" }}>
          <Link
            className="btn btn-secondary"
            href={`/workspace/reports?year=${prevYear}&month=${prevMonth}`}
          >
            Previous month
          </Link>
          <Link
            className="btn btn-secondary"
            href={`/workspace/reports?year=${nextYear}&month=${nextMonth}`}
          >
            Next month
          </Link>
        </div>
      </div>

      <div className="stat-grid">
        <div className="stat-card">
          <span className="stat-label">Reported</span>
          <span className="stat-value">
            {totals.totalReports} / {participants.length}
          </span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Active publishers</span>
          <span className="stat-value">{totals.publishersReporting}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Auxiliary pioneers</span>
          <span className="stat-value">{totals.auxiliaryPioneers}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Hours / Studies</span>
          <span className="stat-value">
            {totals.totalHours}h · {totals.totalBibleStudies}
          </span>
        </div>
      </div>

      {(saveState.error || sendState.error) && (
        <div className="notice notice-error" role="alert">
          <p>{saveState.error?.message ?? sendState.error?.message}</p>
        </div>
      )}
      {saveState.result && (
        <div className="notice notice-ok" role="status">
          <p>Field service report saved.</p>
        </div>
      )}
      {sendState.result && (
        <div className="notice notice-ok" role="status">
          <p>S-1 branch report marked as sent.</p>
        </div>
      )}

      {branchSummary && (
        <div className="notice notice-ok" role="status">
          <p>{branchSummary.note}</p>
        </div>
      )}

      <section className="section">
        <h2>S-1 branch report</h2>
        <form className="card" action={markBranchReportSent}>
          <input type="hidden" name="month" value={String(month)} />
          <input type="hidden" name="year" value={String(year)} />
          <div className="field-grid">
            <div className="field">
              <label htmlFor="lateReportCount">Late reports included from earlier months</label>
              <input
                id="lateReportCount"
                name="lateReportCount"
                type="number"
                min={0}
                max={200}
                defaultValue={submission ? String(submission.lateReportCount) : "0"}
              />
            </div>
          </div>
          <button type="submit" className="btn">
            {submission && submission.state === "sent" ? "Update S-1 sent status" : "Mark S-1 sent"}
          </button>
        </form>
      </section>

      <section className="section">
        <h2>Publishers ({participants.length})</h2>
        {participants.length === 0 ? (
          <p className="eyebrow-note">No active participants yet.</p>
        ) : (
          <div className="card-stack">
            {participants.map((p) => {
              const rep = Object.hasOwn(byUid, `p:${p.participantUid}`)
                ? byUid[`p:${p.participantUid}`]
                : undefined;
              const hoursVal = rep ? tenthsToHours(rep.hoursTenths) : null;
              const creditVal = rep ? tenthsToHours(rep.creditHoursTenths) : null;
              return (
                <form key={p.participantUid} className="card" action={saveWorkspaceServiceReport}>
                  <input type="hidden" name="participantUid" value={p.participantUid} />
                  <input type="hidden" name="month" value={String(month)} />
                  <input type="hidden" name="year" value={String(year)} />
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      gap: "0.5rem",
                      flexWrap: "wrap",
                      marginBottom: "0.5rem",
                    }}
                  >
                    <strong>
                      {p.displayName}
                      {p.groupLabel ? ` · ${p.groupLabel}` : ""}
                    </strong>
                    <span className={rep ? "status-pill status-ok" : "status-pill"}>
                      {rep ? `Saved (${rep.submittedBy})` : "Missing"}
                    </span>
                  </div>
                  <div className="field-grid">
                    <div className="field">
                      <label>
                        <input
                          type="checkbox"
                          name="sharedInMinistry"
                          value="1"
                          defaultChecked={rep ? rep.sharedInMinistry : false}
                        />{" "}
                        Shared in ministry
                      </label>
                      <label style={{ marginLeft: "1rem" }}>
                        <input
                          type="checkbox"
                          name="auxiliaryPioneer"
                          value="1"
                          defaultChecked={rep ? rep.auxiliaryPioneer : false}
                        />{" "}
                        Aux pioneer
                      </label>
                    </div>
                    <div className="field">
                      <label htmlFor={scopedFieldId(p.participantUid, "bibleStudies")}>
                        Bible studies
                      </label>
                      <input
                        id={scopedFieldId(p.participantUid, "bibleStudies")}
                        name="bibleStudies"
                        type="number"
                        min={0}
                        max={200}
                        defaultValue={rep ? String(rep.bibleStudies) : "0"}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={scopedFieldId(p.participantUid, "hours")}>Hours</label>
                      <input
                        id={scopedFieldId(p.participantUid, "hours")}
                        name="hours"
                        type="number"
                        step="0.5"
                        min={0}
                        max={744}
                        defaultValue={hoursVal !== null ? String(hoursVal) : ""}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={scopedFieldId(p.participantUid, "creditHours")}>
                        Credit hours
                      </label>
                      <input
                        id={scopedFieldId(p.participantUid, "creditHours")}
                        name="creditHours"
                        type="number"
                        step="0.5"
                        min={0}
                        max={744}
                        defaultValue={creditVal !== null ? String(creditVal) : ""}
                      />
                    </div>
                  </div>
                  <div className="field">
                    <label htmlFor={scopedFieldId(p.participantUid, "remarks")}>
                      Secretary remarks (optional)
                    </label>
                    <input
                      id={scopedFieldId(p.participantUid, "remarks")}
                      name="remarks"
                      type="text"
                      maxLength={1000}
                      defaultValue={rep && rep.remarks ? rep.remarks : ""}
                    />
                  </div>
                  <button type="submit" className="btn">
                    Save report
                  </button>
                </form>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}

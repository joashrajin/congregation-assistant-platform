import { AppShell } from "../../../../components/AppShell";
import { StatusResultCard } from "../../../../components/StatusResultCard";
import { Link, useFormState, type PageProps } from "spacepress/app";
import { WorkspaceSubnav } from "../../../../components/WorkspaceSubnav";
import {
  MAX_IMPORT_PARTS_PER_WEEK,
  MAX_IMPORT_WEEKS,
} from "../../../../lib/schedule-import";
import {
  applyScheduleImport,
  previewScheduleImport,
  type ApplyScheduleImportResult,
  type PreviewScheduleImportResult,
} from "../../../../schedule-import-actions";

export const access = "admin";

export const metadata = {
  title: "Bulk schedule import",
  description: "Preview and idempotently import structured meeting schedules from JSON.",
  robots: { index: false, follow: false },
};

const EXAMPLE_PAYLOAD = `{
  "weeks": [
    {
      "weekDate": "JANUARY 4-10",
      "meetingDate": "2027-01-07",
      "weekendDate": "2027-01-10",
      "bibleReading": "Genesis 1-2",
      "parts": [
        { "section": "treasures", "partNumber": 1, "title": "Treasures from God's Word", "duration": 10 },
        { "section": "treasures", "partNumber": 2, "title": "Spiritual Gems", "duration": 10 },
        { "section": "treasures", "partNumber": 3, "title": "Bible Reading", "duration": 4 },
        { "section": "ministry", "partNumber": 4, "title": "Starting a Conversation", "duration": 3, "requiresAssistant": true },
        { "section": "living", "partNumber": 7, "title": "Congregation Bible Study", "duration": 30 },
        { "section": "weekend", "partNumber": 1, "title": "Public Talk Chairman", "duration": 30 }
      ]
    }
  ]
}`;

export default function WorkspaceScheduleImportPage({ user }: PageProps) {
  const previewState = useFormState(previewScheduleImport);
  const applyState = useFormState(applyScheduleImport);
  const previewResult = previewState.result
    ? (previewState.result as PreviewScheduleImportResult)
    : null;
  const applyResult = applyState.result
    ? (applyState.result as ApplyScheduleImportResult)
    : null;

  const applyJsonDefault =
    applyState.values.scheduleJson ?? previewState.values.scheduleJson ?? "";

  return (
    <AppShell currentPath="/workspace/schedule/import" user={user}>
      <h1>Bulk schedule import</h1>
      <p className="lead">
        Paste a structured JSON schedule to run a dry-run preview before importing. Re-importing the
        same meeting dates updates headings and part titles idempotently while keeping existing
        participant assignments intact.
      </p>

      <WorkspaceSubnav active="schedule-import" />

      <div className="print-toolbar no-print">
        <Link className="pill-link" href="/workspace/prints/schedule">
          Printable schedule
        </Link>
      </div>

      <div className="notice">
        <p>
          <strong>Limits:</strong> Up to {MAX_IMPORT_WEEKS} weeks per import and{" "}
          {MAX_IMPORT_PARTS_PER_WEEK} parts per week. <code>meetingDate</code> and optional{" "}
          <code>weekendDate</code> must be valid <code>YYYY-MM-DD</code> dates.
        </p>
      </div>

      {previewState.error ? (
        <div className="notice notice-error" role="alert">
          <p>{previewState.error.message}</p>
        </div>
      ) : null}

      {previewResult ? (
        <StatusResultCard
          headingId="schedule-import-preview-heading"
          title="Dry-run preview"
          statusSummary={`Dry-run preview ready: ${previewResult.weeksToCreate} week(s) to create, ${previewResult.weeksToUpdate} to update; ${previewResult.partsToCreate} part(s) to create, ${previewResult.partsToUpdate} to update. No database changes were made.`}
        >
          <div className="stat-grid">
            <div className="stat-card">
              <span className="stat-label">Weeks to create</span>
              <span className="stat-value">+{previewResult.weeksToCreate}</span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Weeks to update</span>
              <span className="stat-value">~{previewResult.weeksToUpdate}</span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Parts to create</span>
              <span className="stat-value">+{previewResult.partsToCreate}</span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Parts to update</span>
              <span className="stat-value">~{previewResult.partsToUpdate}</span>
            </div>
          </div>

          <div className="print-table-wrap" style={{ marginTop: "0.85rem" }}>
            <table className="print-table">
              <thead>
                <tr>
                  <th scope="col">Action</th>
                  <th scope="col">Week</th>
                  <th scope="col">Midweek</th>
                  <th scope="col">Weekend</th>
                  <th scope="col">Parts</th>
                </tr>
              </thead>
              <tbody>
                {previewResult.weeks.map((week) => (
                  <tr key={week.weekUid}>
                    <td>
                      <span
                        className={
                          week.action === "create"
                            ? "status-pill status-ok"
                            : "status-pill status-warn"
                        }
                      >
                        {week.action}
                      </span>
                    </td>
                    <td>{week.weekDate}</td>
                    <td>{week.meetingDate}</td>
                    <td>{week.weekendDate}</td>
                    <td>{week.partCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </StatusResultCard>
      ) : null}

      {applyState.error ? (
        <div className="notice notice-error" role="alert">
          <p>{applyState.error.message}</p>
        </div>
      ) : null}

      {applyResult ? (
        <section className="notice notice-ok" role="status">
          <p>
            <strong>Schedule import complete.</strong> Weeks: +{applyResult.weeksCreated} / ~
            {applyResult.weeksUpdated} · Parts: +{applyResult.partsCreated} / ~
            {applyResult.partsUpdated}.
          </p>
        </section>
      ) : null}

      <section className="section">
        <h2>1. Preview schedule JSON (dry run)</h2>
        <form className="card" action={previewScheduleImport}>
          <div className="field">
            <label htmlFor="previewScheduleJson">Structured schedule JSON</label>
            <textarea
              id="previewScheduleJson"
              name="scheduleJson"
              rows={8}
              required
              spellCheck={false}
              defaultValue={previewState.values.scheduleJson ?? ""}
              placeholder={EXAMPLE_PAYLOAD}
            />
          </div>
          <button className="button button-secondary button-full" type="submit">
            Preview schedule import
          </button>
        </form>
      </section>

      <section className="section">
        <h2>2. Apply schedule import</h2>
        <form className="card" action={applyScheduleImport}>
          <div className="field">
            <label htmlFor="applyScheduleJson">Structured schedule JSON</label>
            <textarea
              id="applyScheduleJson"
              name="scheduleJson"
              rows={8}
              required
              spellCheck={false}
              defaultValue={applyJsonDefault}
              placeholder={EXAMPLE_PAYLOAD}
            />
          </div>
          <div className="checkbox-row">
            <input
              id="confirmImport"
              name="confirmImport"
              type="checkbox"
              value="on"
              required
            />
            <label htmlFor="confirmImport">
              I reviewed the dry-run preview and confirm I want to upsert these meeting weeks and
              parts into the schedule.
            </label>
          </div>
          <button className="button button-full" type="submit">
            Apply schedule import
          </button>
        </form>
      </section>
    </AppShell>
  );
}

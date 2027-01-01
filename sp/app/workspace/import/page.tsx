import { StatusResultCard } from "../../../components/StatusResultCard";
import { WorkspaceSubnav } from "../../../components/WorkspaceSubnav";
import { Link, useFormState, type PageProps } from "spacepress/app";
import {
  applyMigrationBundle,
  previewMigrationBundle,
} from "../../../workspace-actions";

export const access = "admin";

export const metadata = {
  title: "Import from WordPress",
  description: "Preview and apply an encrypted clm-migration-v1 WordPress congregation backup.",
  robots: { index: false, follow: false },
};

export default function WorkspaceImportPage(_props: PageProps) {
  const previewState = useFormState(previewMigrationBundle);
  const applyState = useFormState(applyMigrationBundle);

  return (
    <>
      <h1>Import from WordPress</h1>
      <p className="lead">
        Move a congregation from the WordPress plugin using an encrypted{" "}
        <code>clm-migration-v1</code> backup envelope without making paired phones reconnect from
        scratch.
      </p>

      <WorkspaceSubnav active="import" />

      <div className="notice notice-warn">
        <p>
          <strong>Zero-re-pair checklist before cutover:</strong>
        </p>
        <ol className="steps-list">
          <li>
            Copy the WordPress site&apos;s existing <code>CLM_TOKEN_KEY</code> (bare,{" "}
            <code>hex:</code>, or <code>base64:</code>) into Space Variables so imported devices
            keep authenticating.
          </li>
          <li>
            Keep a <strong>fresh</strong>, distinct <code>CLM_DATA_KEY</code> on this Space (do not
            reuse the old WordPress data key).
          </li>
          <li>
            After importing, point the congregation&apos;s custom domain here with a rewrite from{" "}
            <code>/wp-json/clm-mobile/v1/*</code> to <code>/clm-mobile/v1/*</code> (preserving
            method, headers, body, and query string), or re-pair once directly against{" "}
            <code>/clm-mobile/v1</code>.
          </li>
        </ol>
      </div>

      {previewState.error && (
        <div className="notice notice-error" role="alert">
          <p>{previewState.error.message}</p>
        </div>
      )}

      {previewState.result && (
        <StatusResultCard
          headingId="import-preview-result-heading"
          title={`Dry-run preview: ${previewState.result.congregationName}`}
          statusSummary={`Dry-run preview ready for ${previewState.result.congregationName}. Exported ${previewState.result.exportedAt}. No database changes were made.`}
        >
          <div className="stat-grid">
            <div className="stat-card">
              <span className="stat-label">People</span>
              <span className="stat-value">
                +{previewState.result.participantsToCreate} / ~{previewState.result.participantsToUpdate}
              </span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Weeks</span>
              <span className="stat-value">
                +{previewState.result.weeksToCreate} / ~{previewState.result.weeksToUpdate}
              </span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Parts</span>
              <span className="stat-value">
                +{previewState.result.partsToCreate} / ~{previewState.result.partsToUpdate}
              </span>
            </div>
            <div className="stat-card">
              <span className="stat-label">Devices</span>
              <span className="stat-value">
                +{previewState.result.devicesToCreate} / ~{previewState.result.devicesToUpdate}
              </span>
            </div>
          </div>
          {previewState.result.adminDevicesToCreate + previewState.result.adminDevicesToUpdate >
            0 && (
            <p className="eyebrow-note">
              Includes privileged admin devices: +{previewState.result.adminDevicesToCreate} / ~
              {previewState.result.adminDevicesToUpdate}.
            </p>
          )}
          {previewState.result.devicesSkippedRevoked > 0 && (
            <div className="notice notice-warn">
              <p>
                {previewState.result.devicesSkippedRevoked} previously revoked device(s) in this
                backup will be skipped and remain disconnected. Issue a new pairing code if you
                want to reconnect a revoked phone.
              </p>
            </div>
          )}
          {previewState.result.deferredModules.length > 0 && (
            <div className="section">
              <h3>Legacy modules not yet imported on this platform</h3>
              <ul>
                {previewState.result.deferredModules.map((item) => (
                  <li key={item.module}>
                    <code>{item.module}</code>: {item.count} row(s)
                  </li>
                ))}
              </ul>
            </div>
          )}
          {previewState.result.extendedCounts && (
            <p className="eyebrow-note">
              Extended modules included: reports ({previewState.result.extendedCounts.fieldServiceReports}),{" "}
              attendance ({previewState.result.extendedCounts.meetingAttendance}),{" "}
              notices ({previewState.result.extendedCounts.notices}),{" "}
              events ({previewState.result.extendedCounts.specialEvents}),{" "}
              public talks ({previewState.result.extendedCounts.publicTalks}),{" "}
              territories ({previewState.result.extendedCounts.territories}),{" "}
              field service ({previewState.result.extendedCounts.fieldServiceArrangements}),{" "}
              group visits ({previewState.result.extendedCounts.groupVisits}).
            </p>
          )}
        </StatusResultCard>
      )}

      {applyState.error && (
        <div className="notice notice-error" role="alert">
          <p>{applyState.error.message}</p>
        </div>
      )}

      {applyState.result && (
        <section className="notice notice-ok" role="status">
          <p>
            <strong>Import complete for {applyState.result.congregationName}.</strong> People: +
            {applyState.result.participantsCreated} / ~{applyState.result.participantsUpdated} ·
            Weeks: +{applyState.result.weeksCreated} / ~{applyState.result.weeksUpdated} · Parts: +
            {applyState.result.partsCreated} / ~{applyState.result.partsUpdated} · Devices: +
            {applyState.result.devicesCreated} / ~{applyState.result.devicesUpdated}.
          </p>
          {applyState.result.extendedApplied && (
            <p className="eyebrow-note">
              Extended modules imported — Reports: +{applyState.result.extendedApplied.fieldServiceReports.created}/~
              {applyState.result.extendedApplied.fieldServiceReports.updated} · Attendance: +
              {applyState.result.extendedApplied.meetingAttendance.created}/~
              {applyState.result.extendedApplied.meetingAttendance.updated} · Notices: +
              {applyState.result.extendedApplied.notices.created}/~
              {applyState.result.extendedApplied.notices.updated} · Events: +
              {applyState.result.extendedApplied.specialEvents.created}/~
              {applyState.result.extendedApplied.specialEvents.updated} · Talks: +
              {applyState.result.extendedApplied.publicTalks.created}/~
              {applyState.result.extendedApplied.publicTalks.updated} · Territories: +
              {applyState.result.extendedApplied.territories.created}/~
              {applyState.result.extendedApplied.territories.updated} · Field service: +
              {applyState.result.extendedApplied.fieldServiceArrangements.created}/~
              {applyState.result.extendedApplied.fieldServiceArrangements.updated} · Group visits: +
              {applyState.result.extendedApplied.groupVisits.created}/~
              {applyState.result.extendedApplied.groupVisits.updated}.
            </p>
          )}
          {applyState.result.devicesSkippedRevoked > 0 && (
            <p className="eyebrow-note">
              {applyState.result.devicesSkippedRevoked} previously revoked device(s) were skipped
              and remain disconnected. Issue a new pairing code to reconnect a revoked phone.
            </p>
          )}
          {applyState.result.deferredModules.length > 0 && (
            <p className="eyebrow-note">
              Deferred modules remaining on WordPress:{" "}
              {applyState.result.deferredModules
                .map((item) => `${item.module} (${String(item.count)})`)
                .join(", ")}
              .
            </p>
          )}
        </section>
      )}

      <section className="section">
        <h2>1. Preview encrypted backup (dry run)</h2>
        <form className="card" action={previewMigrationBundle}>
          <div className="field">
            <label htmlFor="previewBundleJson">Encrypted bundle JSON (.clm-migration.enc)</label>
            <textarea
              id="previewBundleJson"
              name="bundleJson"
              rows={6}
              required
              spellCheck={false}
              defaultValue={previewState.values.bundleJson ?? ""}
            />
          </div>
          <div className="field">
            <label htmlFor="previewTransferKey">One-time 32-byte transfer key</label>
            <input
              id="previewTransferKey"
              name="transferKey"
              type="password"
              required
              autoComplete="off"
              spellCheck={false}
            />
            <p className="field-hint">
              Never saved or logged. Supports 64-char hex, base64, <code>hex:</code>, or{" "}
              <code>base64:</code>.
            </p>
          </div>
          <button className="button button-secondary button-full" type="submit">
            Preview backup contents
          </button>
        </form>
      </section>

      <section className="section">
        <h2>2. Apply migration import</h2>
        <form className="card" action={applyMigrationBundle}>
          <div className="field">
            <label htmlFor="applyBundleJson">Encrypted bundle JSON (.clm-migration.enc)</label>
            <textarea
              id="applyBundleJson"
              name="bundleJson"
              rows={6}
              required
              spellCheck={false}
              defaultValue={applyState.values.bundleJson ?? ""}
            />
          </div>
          <div className="field">
            <label htmlFor="applyTransferKey">One-time 32-byte transfer key</label>
            <input
              id="applyTransferKey"
              name="transferKey"
              type="password"
              required
              autoComplete="off"
              spellCheck={false}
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
              I reviewed the dry-run summary and confirm I want to upsert these congregation records
              and paired device bindings into this workspace.
            </label>
          </div>
          <button className="button button-full" type="submit">
            Apply migration import
          </button>
        </form>
      </section>
    </>
  );
}

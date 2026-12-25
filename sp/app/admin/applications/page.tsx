import { useFormState, type PageProps } from "spacepress/app";
import { reviewApplication } from "../../../actions";
import { runCryptoSelfTest } from "../../../lib/crypto";

export const access = "admin";

export const metadata = {
  title: "Review queue",
  description: "Operator review queue for verified congregation onboarding applications.",
  robots: { index: false, follow: false },
};

export default async function AdminApplicationsPage({ db }: PageProps) {
  const reviewState = useFormState(reviewApplication);
  const cryptoHealth = runCryptoSelfTest();

  const [pendingReview, pendingVerificationCount, congregations, auditEvents] = await Promise.all([
    db.congregation_applications.list({
      where: { status: "pending_review" },
      orderBy: { createdAt: "asc" },
      limit: 50,
    }),
    db.congregation_applications.count({
      where: { status: "pending_verification" },
    }),
    db.congregations.list({
      orderBy: { createdAt: "desc" },
      limit: 50,
    }),
    db.audit_events.list({
      orderBy: { createdAt: "desc" },
      limit: 30,
    }),
  ]);

  const cryptoReady =
    cryptoHealth.dataKeyConfigured &&
    cryptoHealth.tokenKeyConfigured &&
    cryptoHealth.keysDistinct &&
    cryptoHealth.roundTripVerified;

  return (
    <>
      <h1>Operator review queue</h1>
      <p className="lead">
        Review email-verified congregation applications and check encryption key readiness.
      </p>

      {reviewState.result && (
        <div className="notice notice-ok" role="status">
          <p>
            Application #{reviewState.result.applicationId} marked as{" "}
            <strong>{reviewState.result.status}</strong>.
          </p>
        </div>
      )}

      {reviewState.error && (
        <div className="notice notice-error" role="alert">
          <p>{reviewState.error.message}</p>
        </div>
      )}

      <section className="section">
        <h2>Security and key readiness</h2>
        <div
          className={cryptoReady ? "notice notice-ok" : "notice notice-warn"}
          role="status"
        >
          <p>
            {cryptoReady
              ? "CLM_DATA_KEY and CLM_TOKEN_KEY are configured, distinct, and passed the AES-256-GCM + HKDF round-trip check."
              : "Applications and verification are paused until distinct 32-byte CLM_DATA_KEY and CLM_TOKEN_KEY environment variables are configured on this host."}
          </p>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Check</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>CLM_DATA_KEY</code> present (32 bytes)
                </td>
                <td>
                  <span className={cryptoHealth.dataKeyConfigured ? "status-pill status-ok" : "status-pill status-warn"}>
                    {cryptoHealth.dataKeyConfigured ? "ok" : "missing"}
                  </span>
                </td>
              </tr>
              <tr>
                <td>
                  <code>CLM_TOKEN_KEY</code> present (32 bytes)
                </td>
                <td>
                  <span className={cryptoHealth.tokenKeyConfigured ? "status-pill status-ok" : "status-pill status-warn"}>
                    {cryptoHealth.tokenKeyConfigured ? "ok" : "missing"}
                  </span>
                </td>
              </tr>
              <tr>
                <td>Keys are distinct</td>
                <td>
                  <span className={cryptoHealth.keysDistinct ? "status-pill status-ok" : "status-pill status-warn"}>
                    {cryptoHealth.keysDistinct ? "ok" : "not met"}
                  </span>
                </td>
              </tr>
              <tr>
                <td>AES-256-GCM + HKDF self-test</td>
                <td>
                  <span className={cryptoHealth.roundTripVerified ? "status-pill status-ok" : "status-pill status-err"}>
                    {cryptoHealth.roundTripVerified ? "verified" : "failed"}
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="section">
        <h2>Pending review ({pendingReview.length})</h2>
        <p className="eyebrow-note">
          Applications awaiting email verification: {pendingVerificationCount}
        </p>

        {pendingReview.length === 0 ? (
          <p>No verified applications are waiting for review.</p>
        ) : (
          pendingReview.map((app) => (
            <article className="review-item" key={app.id}>
              <h3>
                {app.congregationName} (<code>{app.requestedSlug}</code>)
              </h3>
              <dl className="meta-grid">
                <div>
                  <dt>Reference</dt>
                  <dd>#{app.id}</dd>
                </div>
                <div>
                  <dt>Location / timezone</dt>
                  <dd>
                    {app.country} · {app.timezone}
                  </dd>
                </div>
                <div>
                  <dt>Applicant</dt>
                  <dd>
                    {app.applicantName} ({app.applicantRole})
                  </dd>
                </div>
                <div>
                  <dt>Applicant email</dt>
                  <dd>{app.applicantEmail}</dd>
                </div>
                <div>
                  <dt>Coordinator</dt>
                  <dd>
                    {app.coordinatorName ?? "Same as applicant"}
                    {app.coordinatorEmail ? ` (${app.coordinatorEmail})` : ""}
                  </dd>
                </div>
                <div>
                  <dt>Terms accepted</dt>
                  <dd>
                    {app.agreementVersion} · {app.agreementAcceptedAt}
                  </dd>
                </div>
              </dl>

              {app.verificationNotes && (
                <p>
                  <strong>Notes:</strong> {app.verificationNotes}
                </p>
              )}

              <div className="decision-row">
                <form className="decision-note" action={reviewApplication}>
                  <input type="hidden" name="applicationId" value={String(app.id)} />
                  <input type="hidden" name="decision" value="approve" />
                  <div className="field">
                    <label htmlFor={`note-approve-${app.id}`}>Approval note (optional)</label>
                    <input id={`note-approve-${app.id}`} name="decisionNote" type="text" maxLength={600} />
                  </div>
                  <button className="button" type="submit">
                    Approve and queue
                  </button>
                </form>

                <form className="decision-note" action={reviewApplication}>
                  <input type="hidden" name="applicationId" value={String(app.id)} />
                  <input type="hidden" name="decision" value="decline" />
                  <div className="field">
                    <label htmlFor={`note-decline-${app.id}`}>Decline note (optional)</label>
                    <input id={`note-decline-${app.id}`} name="decisionNote" type="text" maxLength={600} />
                  </div>
                  <button className="button button-danger" type="submit">
                    Decline
                  </button>
                </form>
              </div>
            </article>
          ))
        )}
      </section>

      <section className="section">
        <h2>Congregations ({congregations.length})</h2>
        {congregations.length === 0 ? (
          <p>No congregations have been approved yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Slug</th>
                  <th>Name</th>
                  <th>Country</th>
                  <th>Timezone</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {congregations.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <code>{c.slug}</code>
                    </td>
                    <td>{c.name}</td>
                    <td>{c.country}</td>
                    <td>{c.timezone}</td>
                    <td>
                      <span className="status-pill">{c.status}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="section">
        <h2>Recent audit events</h2>
        {auditEvents.length === 0 ? (
          <p>No audit events recorded yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Time (UTC)</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>Outcome</th>
                  <th>Summary</th>
                </tr>
              </thead>
              <tbody>
                {auditEvents.map((ev) => (
                  <tr key={ev.id}>
                    <td>{ev.createdAt}</td>
                    <td>
                      <code>{ev.action}</code>
                    </td>
                    <td>
                      {ev.targetType}
                      {ev.targetId ? ` #${ev.targetId}` : ""}
                    </td>
                    <td>
                      <span className="status-pill">{ev.outcome}</span>
                    </td>
                    <td>{ev.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

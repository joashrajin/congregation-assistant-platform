import { notFound, useFormState, type PageProps } from "spacepress/app";
import {
  recordCongregationProvisioning,
  resendApplicationVerification,
  reviewApplication,
} from "../../../actions";
import { isPlatformMode } from "../../../lib/app-mode";
import { runCryptoSelfTest } from "../../../lib/crypto";

export const access = "admin";

export const metadata = {
  title: "Review queue",
  description: "Mobile-first operator review queue and congregation provisioning controls.",
  robots: { index: false, follow: false },
};

export default async function AdminApplicationsPage({ db }: PageProps) {
  if (!isPlatformMode()) {
    notFound();
  }
  const reviewState = useFormState(reviewApplication);
  const resendState = useFormState(resendApplicationVerification);
  const provState = useFormState(recordCongregationProvisioning);
  const cryptoHealth = runCryptoSelfTest();

  const [pendingReview, pendingVerification, congregations, auditEvents] = await Promise.all([
    db.congregation_applications.list({
      where: { status: "pending_review" },
      orderBy: { createdAt: "asc" },
      limit: 50,
    }),
    db.congregation_applications.list({
      where: { status: "pending_verification" },
      orderBy: { createdAt: "desc" },
      limit: 50,
    }),
    db.congregations.list({
      orderBy: { createdAt: "desc" },
      limit: 50,
    }),
    db.audit_events.list({
      orderBy: { createdAt: "desc" },
      limit: 25,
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
        Approve verified congregation requests, resend verification emails, and record Space
        provisioning right from your phone.
      </p>

      {reviewState.result && (
        <div className="notice notice-ok" role="status">
          <p>
            Application #{reviewState.result.applicationId} marked{" "}
            <strong>{reviewState.result.status}</strong>.
          </p>
        </div>
      )}
      {reviewState.error && (
        <div className="notice notice-error" role="alert">
          <p>{reviewState.error.message}</p>
        </div>
      )}

      {resendState.result && (
        <div className="notice notice-ok" role="status">
          <p>Sent a fresh verification link for application #{resendState.result.applicationId}.</p>
        </div>
      )}
      {resendState.error && (
        <div className="notice notice-error" role="alert">
          <p>{resendState.error.message}</p>
        </div>
      )}

      {provState.result && (
        <div className="notice notice-ok" role="status">
          <p>
            Updated congregation #{provState.result.congregationId} status to{" "}
            <strong>{provState.result.status}</strong>.
          </p>
        </div>
      )}
      {provState.error && (
        <div className="notice notice-error" role="alert">
          <p>{provState.error.message}</p>
        </div>
      )}

      <section className="section">
        <h2>Security and key readiness</h2>
        <div className={cryptoReady ? "notice notice-ok" : "notice notice-warn"} role="status">
          <p>
            {cryptoReady
              ? "CLM_DATA_KEY and CLM_TOKEN_KEY are configured, distinct, and passed AES-256-GCM + HKDF verification."
              : "Applications and mobile pairing stay paused until distinct 32-byte CLM_DATA_KEY and CLM_TOKEN_KEY variables are set."}
          </p>
        </div>
        <div className="stat-grid">
          <div className="stat-card">
            <span className="stat-label">CLM_DATA_KEY</span>
            <span
              className={
                cryptoHealth.dataKeyConfigured ? "status-pill status-ok" : "status-pill status-warn"
              }
            >
              {cryptoHealth.dataKeyConfigured ? "ok" : "missing"}
            </span>
          </div>
          <div className="stat-card">
            <span className="stat-label">CLM_TOKEN_KEY</span>
            <span
              className={
                cryptoHealth.tokenKeyConfigured
                  ? "status-pill status-ok"
                  : "status-pill status-warn"
              }
            >
              {cryptoHealth.tokenKeyConfigured ? "ok" : "missing"}
            </span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Distinct keys</span>
            <span
              className={
                cryptoHealth.keysDistinct ? "status-pill status-ok" : "status-pill status-warn"
              }
            >
              {cryptoHealth.keysDistinct ? "ok" : "not met"}
            </span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Envelope test</span>
            <span
              className={
                cryptoHealth.roundTripVerified ? "status-pill status-ok" : "status-pill status-err"
              }
            >
              {cryptoHealth.roundTripVerified ? "verified" : "failed"}
            </span>
          </div>
        </div>
      </section>

      <section className="section">
        <h2>Pending review ({pendingReview.length})</h2>
        {pendingReview.length === 0 ? (
          <p>No email-verified applications are waiting for review.</p>
        ) : (
          <div className="card-list">
            {pendingReview.map((app) => (
              <article className="card" key={app.id}>
                <div className="card-header">
                  <h3>
                    {app.congregationName} (<code>{app.requestedSlug}</code>)
                  </h3>
                  <span className="status-pill status-warn">Ref #{app.id}</span>
                </div>
                <dl className="meta-grid">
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
                  <form action={reviewApplication}>
                    <input type="hidden" name="applicationId" value={String(app.id)} />
                    <input type="hidden" name="decision" value="approve" />
                    <div className="field">
                      <label htmlFor={`note-approve-${app.id}`}>Approval note (optional)</label>
                      <input
                        id={`note-approve-${app.id}`}
                        name="decisionNote"
                        type="text"
                        maxLength={600}
                      />
                    </div>
                    <button className="button button-full" type="submit">
                      Approve and queue
                      <span className="sr-only"> {app.congregationName}</span>
                    </button>
                  </form>

                  <form action={reviewApplication}>
                    <input type="hidden" name="applicationId" value={String(app.id)} />
                    <input type="hidden" name="decision" value="decline" />
                    <div className="field">
                      <label htmlFor={`note-decline-${app.id}`}>Decline note (optional)</label>
                      <input
                        id={`note-decline-${app.id}`}
                        name="decisionNote"
                        type="text"
                        maxLength={600}
                      />
                    </div>
                    <button className="button button-danger button-full" type="submit">
                      Decline
                      <span className="sr-only"> {app.congregationName}</span>
                    </button>
                  </form>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="section">
        <h2>Awaiting email verification ({pendingVerification.length})</h2>
        {pendingVerification.length === 0 ? (
          <p>No unverified applications waiting.</p>
        ) : (
          <div className="card-list">
            {pendingVerification.map((app) => (
              <article className="card" key={app.id}>
                <div className="card-header">
                  <h3>
                    {app.congregationName} (<code>{app.requestedSlug}</code>)
                  </h3>
                  <span className="status-pill">unverified</span>
                </div>
                <p className="eyebrow-note">
                  {app.applicantName} ({app.applicantRole}) · {app.applicantEmail} · submitted{" "}
                  {app.createdAt}
                </p>
                <div className="decision-row">
                  <form action={resendApplicationVerification}>
                    <input type="hidden" name="applicationId" value={String(app.id)} />
                    <button className="button button-secondary button-full" type="submit">
                      Resend verification email
                      <span className="sr-only"> for {app.congregationName}</span>
                    </button>
                  </form>

                  <form action={reviewApplication}>
                    <input type="hidden" name="applicationId" value={String(app.id)} />
                    <input type="hidden" name="decision" value="decline" />
                    <div className="field">
                      <label htmlFor={`note-decline-unverified-${app.id}`}>
                        Decline note (optional)
                      </label>
                      <input
                        id={`note-decline-unverified-${app.id}`}
                        name="decisionNote"
                        type="text"
                        maxLength={600}
                      />
                    </div>
                    <button className="button button-danger button-full" type="submit">
                      Decline
                      <span className="sr-only"> {app.congregationName}</span>
                    </button>
                  </form>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="section">
        <h2>Congregations ({congregations.length})</h2>
        {congregations.length === 0 ? (
          <p>No congregations have been approved yet.</p>
        ) : (
          <div className="card-list">
            {congregations.map((c) => (
              <article className="card" key={c.id}>
                <div className="card-header">
                  <h3>
                    {c.name} (<code>{c.slug}</code>)
                  </h3>
                  <span
                    className={
                      c.status === "active"
                        ? "status-pill status-ok"
                        : c.status === "suspended"
                          ? "status-pill status-err"
                          : "status-pill status-warn"
                    }
                  >
                    {c.status}
                  </span>
                </div>
                <p className="eyebrow-note">
                  {c.country} · {c.timezone}
                </p>
                <form action={recordCongregationProvisioning}>
                  <input type="hidden" name="congregationId" value={String(c.id)} />
                  <div className="field-grid">
                    <div className="field">
                      <label htmlFor={`prov-status-${c.id}`}>Status</label>
                      <select id={`prov-status-${c.id}`} name="status" defaultValue={c.status}>
                        <option value="provisioning">provisioning</option>
                        <option value="active">active</option>
                        <option value="suspended">suspended</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor={`prov-space-${c.id}`}>Space ID (optional)</label>
                      <input
                        id={`prov-space-${c.id}`}
                        name="spaceId"
                        type="text"
                        maxLength={64}
                        defaultValue={c.spaceId ?? ""}
                      />
                    </div>
                  </div>
                  <div className="field">
                    <label htmlFor={`prov-url-${c.id}`}>Site URL (https://, optional)</label>
                    <input
                      id={`prov-url-${c.id}`}
                      name="siteUrl"
                      type="text"
                      maxLength={255}
                      defaultValue={c.siteUrl ?? ""}
                    />
                  </div>
                  <button className="button button-secondary button-full" type="submit">
                    Save provisioning details
                    <span className="sr-only"> for {c.name}</span>
                  </button>
                </form>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="section">
        <h2>Approved Space provisioning checklist</h2>
        <div className="card">
          <ol className="steps-list">
            <li>
              Create a dedicated Space for the congregation and connect GitHub push-to-deploy.
            </li>
            <li>
              Generate two distinct 32-byte keys (<code>openssl rand -hex 32</code>) and set{" "}
              <code>CLM_DATA_KEY</code> and <code>CLM_TOKEN_KEY</code> in Environment Variables.
            </li>
            <li>
              Optional: set <code>CLM_VAPID_PUBLIC_KEY</code> and <code>CLM_VAPID_PRIVATE_KEY</code>{" "}
              to activate Web/Android push notifications.
            </li>
            <li>
              Expose only <code>/clm-mobile/v1/**</code> and <code>/clm-hall-bridge/v1/**</code> in
              public path grants — keep <code>/</code> and <code>/workspace/</code> gated.
            </li>
            <li>
              Record the Space ID and <code>https://</code> URL above and flip status to{" "}
              <code>active</code>.
            </li>
            <li>
              If migrating from WordPress, hand the Coordinator the encrypted migration bundle
              import link at <code>/workspace/import</code>.
            </li>
          </ol>
        </div>
      </section>

      <section className="section">
        <h2>Recent audit events</h2>
        {auditEvents.length === 0 ? (
          <p>No audit events recorded yet.</p>
        ) : (
          <div className="card-list">
            {auditEvents.map((ev) => (
              <article className="card" key={ev.id}>
                <div className="card-header">
                  <code>{ev.action}</code>
                  <span className="status-pill">{ev.outcome}</span>
                </div>
                <p>{ev.summary}</p>
                <p className="eyebrow-note">
                  {ev.createdAt} · {ev.targetType}
                  {ev.targetId ? ` #${ev.targetId}` : ""}
                </p>
              </article>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

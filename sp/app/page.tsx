import { Link } from "spacepress/app";

export const metadata = {
  title: "Congregation Assistant Platform",
  description:
    "Request an isolated hosted workspace for your congregation or self-host Congregation Assistant on WordPress.",
  canonical: "/",
};

export default function Home() {
  return (
    <>
      <section className="hero">
        <p className="eyebrow-note">Open-source platform · Milestone 1 onboarding portal</p>
        <h1>Separate workspaces for every congregation.</h1>
        <p className="lead">
          Congregation Assistant gives each approved congregation its own database and access
          boundary. Coordinators or Secretaries can request a hosted instance below, or any
          congregation can self-host the compiled plugin on WordPress.
        </p>
        <div className="actions">
          <Link className="button" href="/apply">
            Request a congregation workspace
          </Link>
          <Link className="button button-secondary" href="/self-host">
            Read the self-hosting guide
          </Link>
        </div>
      </section>

      <section className="section">
        <h2>How onboarding works</h2>
        <p>
          Hosted workspaces are provisioned only after identity verification and manual operator
          review.
        </p>
        <ol className="steps-list">
          <li>
            <strong>Submit an application.</strong> The Coordinator or Secretary fills in
            congregation details, requests a slug, and accepts the operator privacy terms. When a
            Secretary applies, Coordinator contact details are required.
          </li>
          <li>
            <strong>Verify email ownership.</strong> We send a one-use link that expires after 24
            hours. Only a keyed HMAC-SHA256 digest of that token is stored on the server.
          </li>
          <li>
            <strong>Review and provisioning.</strong> After review approval, the platform reserves
            your slug and queues an isolated congregation Space and database (automated provisioning
            arrives in Milestone 2).
          </li>
        </ol>
      </section>

      <section className="section">
        <h2>Built for isolation and self-hosting</h2>
        <div className="spec-grid">
          <div className="spec-item">
            <h3>No shared publisher database</h3>
            <p>
              This control plane stores only onboarding requests, directory metadata, and
              privacy-safe audit events. Publisher records stay inside each congregation’s own
              instance.
            </p>
          </div>
          <div className="spec-item">
            <h3>Envelope encryption ready</h3>
            <p>
              Sensitive payloads use <code>AES-256-GCM</code> with <code>HKDF-SHA256</code>{" "}
              per-purpose keys and context-bound AAD. Operations fail closed when runtime keys are
              missing or identical.
            </p>
          </div>
          <div className="spec-item">
            <h3>Compiles to WordPress plugins</h3>
            <p>
              The same SpacePress codebase deploys to Spacefast and compiles to standard PHP 8
              WordPress plugins, keeping single-congregation self-hosting first-class.
            </p>
          </div>
          <div className="spec-item">
            <h3>Audit logs without personal data</h3>
            <p>
              Operational events record action names, target IDs, and outcomes without writing
              emails, personal names, or tokens into log summaries.
            </p>
          </div>
        </div>
      </section>
    </>
  );
}

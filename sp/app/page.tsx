import { Link, type PageProps } from "spacepress/app";
import { AppShell } from "../components/AppShell";
import { isPlatformMode } from "../lib/app-mode";

export const metadata = {
  title: "Congregation Assistant Platform",
  description:
    "Mobile-first congregation platform keeping the Android and iPhone/iPad app shape with isolated databases and /clm-mobile/v1 compatibility.",
  canonical: "/",
};

export default async function Home({ user, db }: PageProps) {
  const isAdmin = user?.role === "admin";
  const platformMode = isPlatformMode();

  if (!platformMode) {
    let congregationTitle = "Congregation Assistant";
    if (isAdmin) {
      const rows = await db.workspace_settings.list({
        where: { singletonKey: "default" },
        limit: 1,
      });
      const settings = rows[0];
      if (settings && settings.congregationName.trim() !== "") {
        congregationTitle = settings.congregationName;
      }
    }

    return (
      <AppShell currentPath="/" user={user}>
        <section className="hero">
          <p className="eyebrow-note">Congregation workspace · /clm-mobile/v1 compatible</p>
          <h1>{congregationTitle}</h1>
          <p className="lead">
            Manage people, meeting schedules, notifications, and paired Android or iPhone/iPad apps
            for this congregation from your phone.
          </p>
          <div className="actions">
            <Link className="button button-full" href="/workspace">
              Open workspace
            </Link>
            <Link className="button button-secondary button-full" href="/workspace/schedule">
              Meeting schedule
            </Link>
            <Link className="button button-secondary button-full" href="/workspace/devices">
              Mobile devices
            </Link>
            <Link className="button button-secondary button-full" href="/account">
              Account
            </Link>
          </div>
        </section>

        <section className="section">
          <h2>Connected mobile apps</h2>
          <p>
            This workspace serves the canonical <code>CLM-MOBILE-V1</code> P-256 signed API at{" "}
            <code>/clm-mobile/v1</code>, including pairing v2 with scannable QR codes, live
            schedule slots, and personal inbox alerts.
          </p>
        </section>
      </AppShell>
    );
  }

  return (
    <AppShell currentPath="/" user={user}>
      <section className="hero">
        <p className="eyebrow-note">Open-source · Mobile-first · /clm-mobile/v1 compatible</p>
        <h1>Phone-first tools, separate congregation databases.</h1>
        <p className="lead">
          Manage onboarding, people, meeting schedules, and paired devices directly from your phone
          — keeping the familiar Congregation Assistant Android and iPhone/iPad apps while
          upgrading the backend underneath.
        </p>
        <div className="actions">
          {isAdmin ? (
            <Link className="button button-full" href="/workspace">
              Open workspace
            </Link>
          ) : (
            <Link className="button button-full" href="/apply">
              Request a congregation workspace
            </Link>
          )}
          <Link className="button button-secondary button-full" href="/self-host">
            Self-host on WordPress
          </Link>
        </div>
      </section>

      <section className="section">
        <h2>Keep your existing mobile apps</h2>
        <p>
          This platform implements the canonical <code>CLM-MOBILE-V1</code> P-256 signed API at{" "}
          <code>/clm-mobile/v1</code>, including pairing v2, token rotation, privacy notice
          acknowledgement, contract v2 schedules, and personal inbox polling.
        </p>
      </section>

      <section className="section">
        <h2>Built for phones first</h2>
        <div className="spec-grid">
          <div className="spec-item">
            <h3>No laptop needed daily</h3>
            <p>
              Approving applications, adding people, scheduling meetings, sending inbox alerts, and
              pairing phones all work in a thumb-first layout with zero <code>wp-admin</code>.
            </p>
          </div>
          <div className="spec-item">
            <h3>Desktop where it helps</h3>
            <p>
              Only occasional authoring tasks like splitting KMZ territory polygons or bulk imports
              benefit from a larger screen.
            </p>
          </div>
          <div className="spec-item">
            <h3>Isolated per congregation</h3>
            <p>
              Each approved congregation gets its own Space and database, or compiles to standalone
              PHP 8 WordPress plugins for self-hosting.
            </p>
          </div>
          <div className="spec-item">
            <h3>Fail-closed security</h3>
            <p>
              Distinct <code>CLM_DATA_KEY</code> and <code>CLM_TOKEN_KEY</code> secrets guard
              <code>AES-256-GCM</code> envelopes and domain-separated HMAC token digests.
            </p>
          </div>
        </div>
      </section>

      <section className="section">
        <h2>How onboarding works</h2>
        <ol className="steps-list">
          <li>
            <strong>Apply online.</strong> A Coordinator or Secretary requests a slug and accepts
            privacy terms.
          </li>
          <li>
            <strong>Verify email.</strong> Confirming the 24-hour link moves the request into the
            mobile review queue.
          </li>
          <li>
            <strong>Approve &amp; provision.</strong> Approved requests reserve the slug and track
            isolated Space provisioning details.
          </li>
        </ol>
      </section>
    </AppShell>
  );
}

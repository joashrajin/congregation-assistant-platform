import { Link } from "spacepress/app";

export const access = "anyone";

export const metadata = {
  title: "Congregation Assistant App",
  description: "Mobile-first web app shell for iPhone, iPad, and Android browsers.",
  robots: { index: false, follow: false },
};

export default function MobileWebAppShellPage() {
  return (
    <div style={{ maxWidth: "480px", margin: "0 auto", paddingBottom: "4.5rem" }}>
      <header style={{ marginBottom: "1rem" }}>
        <p className="eyebrow-note" style={{ marginBottom: "0.25rem" }}>
          Congregation Assistant
        </p>
        <h1 style={{ fontSize: "1.6rem", margin: 0 }}>Mobile Companion</h1>
      </header>

      <section className="card" style={{ marginBottom: "1rem" }}>
        <h2 style={{ fontSize: "1.1rem", marginTop: 0 }}>Connect your phone or iPad</h2>
        <p>
          Open <strong>Mobile devices</strong> in your congregation workspace to generate a
          one-time pairing link or QR code. Paired devices authenticate directly with{" "}
          <code>/clm-mobile/v1</code> using per-device P-256 keys.
        </p>
        <p style={{ marginBottom: 0, display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          <Link className="btn" href="/app/client">
            Launch interactive companion
          </Link>
          <Link className="pill-link" href="/workspace/devices">
            Open pairing console
          </Link>
        </p>
      </section>

      <section className="card-stack">
        <div className="card">
          <h3 style={{ marginTop: 0 }}>My Assignments &amp; Schedule</h3>
          <p className="eyebrow-note" style={{ marginBottom: 0 }}>
            Live meeting parts, weekend talks, and public special events via{" "}
            <code>GET /clm-mobile/v1/assignments</code> and <code>/schedule</code>.
          </p>
        </div>
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Notice Board</h3>
          <p className="eyebrow-note" style={{ marginBottom: 0 }}>
            Pinned announcements and audience-scoped notices via{" "}
            <code>GET /clm-mobile/v1/messages?board=1</code>.
          </p>
        </div>
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Field Service Reports</h3>
          <p className="eyebrow-note" style={{ marginBottom: 0 }}>
            Monthly self-reports, pioneer credit hours, group overseer checks, and S-1 branch
            status via <code>/reports</code> and <code>/field-service</code>.
          </p>
        </div>
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Attendance &amp; Memorial</h3>
          <p className="eyebrow-note" style={{ marginBottom: 0 }}>
            In-person/online counts, service-year graphs, and Memorial partakers via{" "}
            <code>/attendance</code> and <code>/attendance/memorial</code>.
          </p>
        </div>
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Shared Hall Duties &amp; Maintenance</h3>
          <p className="eyebrow-note" style={{ marginBottom: 0 }}>
            Cleaning rotas, pattern fill, checklists, and cross-congregation sync via{" "}
            <code>/hall-duties</code> and <code>/maintenance</code>.
          </p>
        </div>
      </section>

      <nav
        aria-label="App navigation"
        style={{
          position: "fixed",
          bottom: 0,
          left: 0,
          right: 0,
          display: "flex",
          justifyContent: "space-around",
          padding: "0.75rem 0.5rem",
          background: "var(--surface, #fff)",
          borderTop: "1px solid var(--border, #e2e8f0)",
          zIndex: 20,
        }}
      >
        <Link className="pill-link pill-link-active" href="/app">
          Home
        </Link>
        <Link className="pill-link" href="/workspace/schedule">
          Schedule
        </Link>
        <Link className="pill-link" href="/workspace/notices">
          Notices
        </Link>
        <Link className="pill-link" href="/workspace/reports">
          Reports
        </Link>
        <Link className="pill-link" href="/workspace/hall">
          Hall
        </Link>
      </nav>
    </div>
  );
}

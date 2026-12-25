import { Link, type LayoutProps } from "spacepress/app";
import { isPlatformMode } from "../lib/app-mode";
import "./site.css";

export const template = "blank";

export const metadata = {
  title: {
    default: "Congregation Assistant",
    template: "%s · Congregation Assistant",
  },
  description:
    "Mobile-first congregation platform with isolated workspaces, WordPress self-hosting, and /clm-mobile/v1 compatibility.",
  viewport: "width=device-width, initial-scale=1, viewport-fit=cover",
  themeColor: "#0e4c8a",
  links: [
    { rel: "manifest", href: "/manifest.webmanifest" },
    { rel: "icon", href: "/icons/app-icon.svg", type: "image/svg+xml" },
    { rel: "apple-touch-icon", href: "/icons/app-icon-180.png", sizes: "180x180" },
  ],
};

export default function Layout({ children, user }: LayoutProps) {
  const isAdmin = user?.role === "admin";
  const platformMode = isPlatformMode();

  return (
    <div className="site-shell">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
      <header className="masthead">
        <div className="container masthead-inner">
          <Link className="brand" href="/">
            <img
              className="brand-icon"
              src="/icons/app-icon.svg"
              width={28}
              height={28}
              alt=""
            />
            <span>Congregation Assistant</span>
          </Link>
          <nav className="site-nav" aria-label="Primary navigation">
            <Link href="/">Overview</Link>
            {platformMode ? (
              <>
                {isAdmin && <Link href="/workspace">Workspace</Link>}
                {isAdmin && <Link href="/admin/applications">Queue</Link>}
                <Link href="/apply">Apply</Link>
                <Link href="/self-host">Self-host</Link>
                <Link href="/account">Account</Link>
              </>
            ) : (
              <>
                <Link href="/workspace">Workspace</Link>
                <Link href="/workspace/schedule">Schedule</Link>
                <Link href="/workspace/devices">Devices</Link>
                <Link href="/account">Account</Link>
              </>
            )}
          </nav>
        </div>
      </header>
      <main id="main-content">
        <div className="container">{children}</div>
      </main>
      <footer className="site-footer">
        <div className="container footer-inner">
          <p>Congregation Assistant · GPL-2.0-or-later open source.</p>
          <p>
            {platformMode
              ? "Mobile-first control plane & isolated congregation databases."
              : "Isolated congregation workspace · /clm-mobile/v1 backend."}
          </p>
        </div>
      </footer>
      <nav className="bottom-nav" aria-label="Mobile navigation">
        {platformMode ? (
          <>
            <Link className="bottom-nav-link" href="/">
              <svg className="bottom-nav-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"
                />
              </svg>
              <span>Overview</span>
            </Link>
            {isAdmin && (
              <Link className="bottom-nav-link" href="/workspace">
                <svg className="bottom-nav-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M7 3v3m10-3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z"
                  />
                </svg>
                <span>Workspace</span>
              </Link>
            )}
            {isAdmin && (
              <Link className="bottom-nav-link" href="/admin/applications">
                <svg className="bottom-nav-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2m-6 9 2 2 4-4"
                  />
                </svg>
                <span>Queue</span>
              </Link>
            )}
            <Link className="bottom-nav-link" href="/apply">
              <svg className="bottom-nav-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 5v14m-7-7h14"
                />
              </svg>
              <span>Apply</span>
            </Link>
            {!isAdmin && (
              <Link className="bottom-nav-link" href="/self-host">
                <svg className="bottom-nav-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M4 6h16M4 12h16M4 18h10"
                  />
                </svg>
                <span>Self-host</span>
              </Link>
            )}
            <Link className="bottom-nav-link" href="/account">
              <svg className="bottom-nav-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z"
                />
              </svg>
              <span>Account</span>
            </Link>
          </>
        ) : (
          <>
            <Link className="bottom-nav-link" href="/workspace">
              <svg className="bottom-nav-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"
                />
              </svg>
              <span>Workspace</span>
            </Link>
            <Link className="bottom-nav-link" href="/workspace/schedule">
              <svg className="bottom-nav-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M7 3v3m10-3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z"
                />
              </svg>
              <span>Schedule</span>
            </Link>
            <Link className="bottom-nav-link" href="/workspace/devices">
              <svg className="bottom-nav-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm5 16h.01"
                />
              </svg>
              <span>Devices</span>
            </Link>
            <Link className="bottom-nav-link" href="/account">
              <svg className="bottom-nav-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z"
                />
              </svg>
              <span>Account</span>
            </Link>
          </>
        )}
      </nav>
    </div>
  );
}

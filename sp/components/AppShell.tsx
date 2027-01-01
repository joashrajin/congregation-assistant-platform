import type { User } from "spacepress";
import { Link, type ReactNode } from "spacepress/app";
import { getAppMode } from "../lib/app-mode";
import { ariaCurrentPage, isShellNavItemActive } from "../lib/nav-state";

type NavIconName = "home" | "calendar" | "queue" | "apply" | "selfHost" | "devices" | "account";

const NAV_ICON_PATHS: Record<NavIconName, string> = {
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  calendar:
    "M7 3v3m10-3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z",
  queue:
    "M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2m-6 9 2 2 4-4",
  apply: "M12 5v14m-7-7h14",
  selfHost: "M4 6h16M4 12h16M4 18h10",
  devices: "M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm5 16h.01",
  account: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
};

function NavIcon({ name }: { name: NavIconName }) {
  return (
    <svg className="bottom-nav-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        d={NAV_ICON_PATHS[name]}
      />
    </svg>
  );
}

export interface AppShellProps {
  currentPath: string;
  user?: User | null;
  children?: ReactNode;
}

export function AppShell({ currentPath, user, children }: AppShellProps) {
  const isAdmin = user?.role === "admin";
  const mode = getAppMode();
  const platformMode = mode === "platform";

  const navCurrent = (targetPath: string): "page" | undefined =>
    ariaCurrentPage(isShellNavItemActive(currentPath, targetPath, mode));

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
            <Link href="/" aria-current={navCurrent("/")}>
              Overview
            </Link>
            {platformMode ? (
              <>
                {isAdmin && (
                  <Link href="/workspace" aria-current={navCurrent("/workspace")}>
                    Workspace
                  </Link>
                )}
                {isAdmin && (
                  <Link href="/admin/applications" aria-current={navCurrent("/admin/applications")}>
                    Queue
                  </Link>
                )}
                <Link href="/apply" aria-current={navCurrent("/apply")}>
                  Apply
                </Link>
                <Link href="/self-host" aria-current={navCurrent("/self-host")}>
                  Self-host
                </Link>
                <Link href="/account" aria-current={navCurrent("/account")}>
                  Account
                </Link>
              </>
            ) : (
              <>
                <Link href="/workspace" aria-current={navCurrent("/workspace")}>
                  Workspace
                </Link>
                <Link href="/workspace/schedule" aria-current={navCurrent("/workspace/schedule")}>
                  Schedule
                </Link>
                <Link href="/workspace/devices" aria-current={navCurrent("/workspace/devices")}>
                  Devices
                </Link>
                <Link href="/account" aria-current={navCurrent("/account")}>
                  Account
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>
      <main id="main-content" tabIndex={-1}>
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
            <Link className="bottom-nav-link" href="/" aria-current={navCurrent("/")}>
              <NavIcon name="home" />
              <span>Overview</span>
            </Link>
            {isAdmin && (
              <Link
                className="bottom-nav-link"
                href="/workspace"
                aria-current={navCurrent("/workspace")}
              >
                <NavIcon name="calendar" />
                <span>Workspace</span>
              </Link>
            )}
            {isAdmin && (
              <Link
                className="bottom-nav-link"
                href="/admin/applications"
                aria-current={navCurrent("/admin/applications")}
              >
                <NavIcon name="queue" />
                <span>Queue</span>
              </Link>
            )}
            <Link className="bottom-nav-link" href="/apply" aria-current={navCurrent("/apply")}>
              <NavIcon name="apply" />
              <span>Apply</span>
            </Link>
            {!isAdmin && (
              <Link
                className="bottom-nav-link"
                href="/self-host"
                aria-current={navCurrent("/self-host")}
              >
                <NavIcon name="selfHost" />
                <span>Self-host</span>
              </Link>
            )}
            <Link className="bottom-nav-link" href="/account" aria-current={navCurrent("/account")}>
              <NavIcon name="account" />
              <span>Account</span>
            </Link>
          </>
        ) : (
          <>
            <Link
              className="bottom-nav-link"
              href="/workspace"
              aria-current={navCurrent("/workspace")}
            >
              <NavIcon name="home" />
              <span>Workspace</span>
            </Link>
            <Link
              className="bottom-nav-link"
              href="/workspace/schedule"
              aria-current={navCurrent("/workspace/schedule")}
            >
              <NavIcon name="calendar" />
              <span>Schedule</span>
            </Link>
            <Link
              className="bottom-nav-link"
              href="/workspace/devices"
              aria-current={navCurrent("/workspace/devices")}
            >
              <NavIcon name="devices" />
              <span>Devices</span>
            </Link>
            <Link className="bottom-nav-link" href="/account" aria-current={navCurrent("/account")}>
              <NavIcon name="account" />
              <span>Account</span>
            </Link>
          </>
        )}
      </nav>
    </div>
  );
}

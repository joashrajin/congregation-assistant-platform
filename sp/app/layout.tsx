import { Link, type LayoutProps } from "spacepress/app";
import "./site.css";

export const template = "blank";

export const metadata = {
  title: {
    default: "Congregation Assistant",
    template: "%s · Congregation Assistant",
  },
  description:
    "Open-source multi-congregation platform with isolated instances and WordPress self-hosting.",
};

export default function Layout({ children, user }: LayoutProps) {
  return (
    <div className="site-shell">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
      <header className="masthead">
        <div className="container masthead-inner">
          <Link className="brand" href="/">
            Congregation Assistant
          </Link>
          <nav className="site-nav" aria-label="Primary navigation">
            <Link href="/">Overview</Link>
            <Link href="/apply">Apply</Link>
            <Link href="/self-host">Self-hosting</Link>
            {user?.role === "admin" && (
              <Link href="/admin/applications">Review queue</Link>
            )}
            <Link href="/account">Account</Link>
          </nav>
        </div>
      </header>
      <main id="main-content">
        <div className="container">{children}</div>
      </main>
      <footer className="site-footer">
        <div className="container footer-inner">
          <p>
            Congregation Assistant Platform — open-source under GPL-2.0-or-later.
          </p>
          <p>
            Each approved congregation runs in its own isolated database.
          </p>
        </div>
      </footer>
    </div>
  );
}

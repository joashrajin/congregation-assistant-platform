import { Link } from "spacepress/app";
import { ariaCurrentPage, isNavPathActive } from "../lib/nav-state";

export type WorkspaceSection =
  | "people"
  | "schedule"
  | "schedule-import"
  | "talks"
  | "territories"
  | "pioneers"
  | "field-service"
  | "witnessing"
  | "notices"
  | "requests"
  | "care"
  | "attendance"
  | "reports"
  | "prints"
  | "devices"
  | "hall"
  | "import"
  | "export";

const WORKSPACE_SECTION_PATHS: Record<WorkspaceSection, string> = {
  people: "/workspace",
  schedule: "/workspace/schedule",
  "schedule-import": "/workspace/schedule/import",
  talks: "/workspace/talks",
  territories: "/workspace/territories",
  pioneers: "/workspace/pioneers",
  "field-service": "/workspace/field-service",
  witnessing: "/workspace/witnessing",
  notices: "/workspace/notices",
  requests: "/workspace/requests",
  care: "/workspace/care",
  attendance: "/workspace/attendance",
  reports: "/workspace/reports",
  prints: "/workspace/prints",
  devices: "/workspace/devices",
  hall: "/workspace/hall",
  import: "/workspace/import",
  export: "/workspace/export",
};

function pillClass(activePath: string, href: string): string {
  return isNavPathActive(activePath, href) ? "pill-link pill-link-active" : "pill-link";
}

function pillCurrent(activePath: string, href: string): "page" | undefined {
  return ariaCurrentPage(isNavPathActive(activePath, href));
}

export function WorkspaceSubnav({ active }: { active: WorkspaceSection }) {
  const activePath = WORKSPACE_SECTION_PATHS[active];

  return (
    <nav className="subnav-pills no-print" aria-label="Workspace sections">
      <Link
        className={pillClass(activePath, "/workspace")}
        href="/workspace"
        aria-current={pillCurrent(activePath, "/workspace")}
      >
        People &amp; settings
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/schedule")}
        href="/workspace/schedule"
        aria-current={pillCurrent(activePath, "/workspace/schedule")}
      >
        Schedule
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/schedule/import")}
        href="/workspace/schedule/import"
        aria-current={pillCurrent(activePath, "/workspace/schedule/import")}
      >
        Schedule import
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/talks")}
        href="/workspace/talks"
        aria-current={pillCurrent(activePath, "/workspace/talks")}
      >
        Talks
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/territories")}
        href="/workspace/territories"
        aria-current={pillCurrent(activePath, "/workspace/territories")}
      >
        Territories
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/pioneers")}
        href="/workspace/pioneers"
        aria-current={pillCurrent(activePath, "/workspace/pioneers")}
      >
        Pioneers
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/field-service")}
        href="/workspace/field-service"
        aria-current={pillCurrent(activePath, "/workspace/field-service")}
      >
        Field service
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/witnessing")}
        href="/workspace/witnessing"
        aria-current={pillCurrent(activePath, "/workspace/witnessing")}
      >
        Witnessing
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/notices")}
        href="/workspace/notices"
        aria-current={pillCurrent(activePath, "/workspace/notices")}
      >
        Notices &amp; events
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/requests")}
        href="/workspace/requests"
        aria-current={pillCurrent(activePath, "/workspace/requests")}
      >
        Requests
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/care")}
        href="/workspace/care"
        aria-current={pillCurrent(activePath, "/workspace/care")}
      >
        Care &amp; emergency
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/attendance")}
        href="/workspace/attendance"
        aria-current={pillCurrent(activePath, "/workspace/attendance")}
      >
        Attendance
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/reports")}
        href="/workspace/reports"
        aria-current={pillCurrent(activePath, "/workspace/reports")}
      >
        Reports
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/prints")}
        href="/workspace/prints"
        aria-current={pillCurrent(activePath, "/workspace/prints")}
      >
        Print sheets
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/devices")}
        href="/workspace/devices"
        aria-current={pillCurrent(activePath, "/workspace/devices")}
      >
        Mobile devices
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/hall")}
        href="/workspace/hall"
        aria-current={pillCurrent(activePath, "/workspace/hall")}
      >
        Shared hall
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/import")}
        href="/workspace/import"
        aria-current={pillCurrent(activePath, "/workspace/import")}
      >
        Import
      </Link>
      <Link
        className={pillClass(activePath, "/workspace/export")}
        href="/workspace/export"
        aria-current={pillCurrent(activePath, "/workspace/export")}
      >
        Export
      </Link>
    </nav>
  );
}

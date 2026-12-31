import { Link } from "spacepress/app";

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

function pillClass(section: WorkspaceSection, active: WorkspaceSection): string {
  return section === active ? "pill-link pill-link-active" : "pill-link";
}

export function WorkspaceSubnav({ active }: { active: WorkspaceSection }) {
  return (
    <nav className="subnav-pills no-print" aria-label="Workspace sections">
      <Link className={pillClass("people", active)} href="/workspace">
        People &amp; settings
      </Link>
      <Link className={pillClass("schedule", active)} href="/workspace/schedule">
        Schedule
      </Link>
      <Link className={pillClass("schedule-import", active)} href="/workspace/schedule/import">
        Schedule import
      </Link>
      <Link className={pillClass("talks", active)} href="/workspace/talks">
        Talks
      </Link>
      <Link className={pillClass("territories", active)} href="/workspace/territories">
        Territories
      </Link>
      <Link className={pillClass("pioneers", active)} href="/workspace/pioneers">
        Pioneers
      </Link>
      <Link className={pillClass("field-service", active)} href="/workspace/field-service">
        Field service
      </Link>
      <Link className={pillClass("witnessing", active)} href="/workspace/witnessing">
        Witnessing
      </Link>
      <Link className={pillClass("notices", active)} href="/workspace/notices">
        Notices &amp; events
      </Link>
      <Link className={pillClass("requests", active)} href="/workspace/requests">
        Requests
      </Link>
      <Link className={pillClass("care", active)} href="/workspace/care">
        Care &amp; emergency
      </Link>
      <Link className={pillClass("attendance", active)} href="/workspace/attendance">
        Attendance
      </Link>
      <Link className={pillClass("reports", active)} href="/workspace/reports">
        Reports
      </Link>
      <Link className={pillClass("prints", active)} href="/workspace/prints">
        Print sheets
      </Link>
      <Link className={pillClass("devices", active)} href="/workspace/devices">
        Mobile devices
      </Link>
      <Link className={pillClass("hall", active)} href="/workspace/hall">
        Shared hall
      </Link>
      <Link className={pillClass("import", active)} href="/workspace/import">
        Import
      </Link>
      <Link className={pillClass("export", active)} href="/workspace/export">
        Export
      </Link>
    </nav>
  );
}

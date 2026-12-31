import { Link } from "spacepress/app";

export type WorkspaceSection =
  | "people"
  | "schedule"
  | "notices"
  | "attendance"
  | "reports"
  | "devices"
  | "hall"
  | "import"
  | "export";

function pillClass(section: WorkspaceSection, active: WorkspaceSection): string {
  return section === active ? "pill-link pill-link-active" : "pill-link";
}

export function WorkspaceSubnav({ active }: { active: WorkspaceSection }) {
  return (
    <nav className="subnav-pills" aria-label="Workspace sections">
      <Link className={pillClass("people", active)} href="/workspace">
        People &amp; settings
      </Link>
      <Link className={pillClass("schedule", active)} href="/workspace/schedule">
        Schedule
      </Link>
      <Link className={pillClass("notices", active)} href="/workspace/notices">
        Notices &amp; events
      </Link>
      <Link className={pillClass("attendance", active)} href="/workspace/attendance">
        Attendance
      </Link>
      <Link className={pillClass("reports", active)} href="/workspace/reports">
        Reports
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

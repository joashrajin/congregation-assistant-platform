import { Link, type PageProps } from "spacepress/app";

export const access = "admin";

export const metadata = {
  title: "Printable sheets",
  description: "Admin-only print-ready sheets and safe CSV downloads for congregation records.",
  robots: { index: false, follow: false },
};

const PRINT_SHEETS = [
  {
    href: "/workspace/prints/schedule",
    title: "Meeting schedule",
    description: "Midweek and weekend weeks, Bible readings, parts, durations, and assigned participants.",
  },
  {
    href: "/workspace/prints/branch-report",
    title: "S-1 branch report & attendance",
    description: "Monthly field service totals, S-1 submission status, meeting attendance, and Memorial summary.",
  },
  {
    href: "/workspace/prints/hall-rota",
    title: "Shared Kingdom Hall rota",
    description: "Cleaning and gardening assignments across linked congregations and local groups.",
  },
  {
    href: "/workspace/prints/public-talks",
    title: "Public talk programme & away talks",
    description: "Upcoming home public talks, chairmen, readers, hospitality, and outgoing away talks.",
  },
  {
    href: "/workspace/prints/field-service",
    title: "Field service arrangements & group visits",
    description: "Regular meeting-for-service arrangements alongside scheduled group overseer visits.",
  },
  {
    href: "/workspace/prints/territories",
    title: "Territory record sheet",
    description: "Territory codes, categories, current assignees, checkout dates, due dates, and last worked dates.",
  },
] as const;

export default function WorkspacePrintsIndexPage(_props: PageProps) {
  return (
    <>
      <div className="print-toolbar no-print">
        <Link className="pill-link" href="/workspace">
          ← Workspace
        </Link>
        <Link className="pill-link" href="/workspace/schedule/import">
          Bulk schedule import
        </Link>
      </div>

      <h1>Printable sheets</h1>
      <p className="lead">
        Clean, print-ready sheets for notice boards and binder records. Use your browser&apos;s Print
        menu (<code>Ctrl+P</code> / <code>⌘+P</code>) to print or save as PDF, or download a
        formula-safe CSV copy from each sheet.
      </p>

      <div className="spec-grid">
        {PRINT_SHEETS.map((sheet) => (
          <article className="spec-item" key={sheet.href}>
            <h3>
              <Link href={sheet.href}>{sheet.title}</Link>
            </h3>
            <p>{sheet.description}</p>
          </article>
        ))}
      </div>
    </>
  );
}

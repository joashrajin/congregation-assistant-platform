import type { ReactNode } from "spacepress/app";

export interface StatusResultCardProps {
  title: string;
  statusSummary: string;
  headingId: string;
  headingLevel?: 2 | 3;
  children?: ReactNode;
}

export function StatusResultCard({
  title,
  statusSummary,
  headingId,
  headingLevel = 2,
  children,
}: StatusResultCardProps) {
  return (
    <section className="card card-highlight" aria-labelledby={headingId}>
      {headingLevel === 3 ? (
        <h3 id={headingId}>{title}</h3>
      ) : (
        <h2 id={headingId}>{title}</h2>
      )}
      <p role="status">{statusSummary}</p>
      {children}
    </section>
  );
}

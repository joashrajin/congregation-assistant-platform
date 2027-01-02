import type { ReactNode } from "spacepress/app";

export interface CardHeaderProps {
  title: ReactNode;
  headingLevel?: 2 | 3 | 4;
  badges?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}

export function CardHeader({
  title,
  headingLevel = 3,
  badges,
  subtitle,
  actions,
}: CardHeaderProps) {
  const heading =
    headingLevel === 2 ? (
      <h2>{title}</h2>
    ) : headingLevel === 4 ? (
      <h4>{title}</h4>
    ) : (
      <h3>{title}</h3>
    );

  return (
    <div className="card-header">
      <div className="card-header-main">
        <div className="card-header-title-row">
          {heading}
          {badges ? <div className="card-header-badges">{badges}</div> : null}
        </div>
        {subtitle ? <p className="eyebrow-note card-header-subtitle">{subtitle}</p> : null}
      </div>
      {actions ? <div className="card-header-actions">{actions}</div> : null}
    </div>
  );
}

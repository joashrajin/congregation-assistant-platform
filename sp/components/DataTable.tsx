import type { ReactNode } from "spacepress/app";

export interface DataTableColumn {
  key: string;
  header: string;
  isRowHeader?: boolean;
}

export interface DataTableRow {
  key: string;
  cells: ReactNode[];
}

export type DataTableVariant = "default" | "print";

export interface DataTableProps {
  id?: string;
  caption: string;
  captionHidden?: boolean;
  columns: DataTableColumn[];
  rows: DataTableRow[];
  variant?: DataTableVariant;
  className?: string;
  style?: Record<string, string | number | undefined>;
}

function slugifyId(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug !== "" ? slug : "data-table";
}

export function DataTable({
  id,
  caption,
  captionHidden = false,
  columns,
  rows,
  variant = "default",
  className,
  style,
}: DataTableProps) {
  if (caption.trim() === "") {
    throw new Error("DataTable requires a non-empty caption.");
  }
  if (columns.length === 0) {
    throw new Error("DataTable requires at least one column.");
  }

  const captionId = `${slugifyId(id && id.trim() !== "" ? id : caption)}-caption`;
  const baseWrapClass = variant === "print" ? "print-table-wrap" : "table-wrap";
  const wrapClass = className ? `${baseWrapClass} ${className}` : baseWrapClass;
  const tableClass = variant === "print" ? "print-table" : undefined;

  return (
    <div
      className={wrapClass}
      style={style}
      tabIndex={0}
      role="region"
      aria-labelledby={captionId}
    >
      <table className={tableClass}>
        <caption id={captionId} className={captionHidden ? "sr-only" : undefined}>
          {caption}
        </caption>
        <thead>
          <tr>
            {columns.map((col) => (
              <th key={col.key} scope="col">
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              {columns.map((col, colIndex) => {
                const cell = row.cells[colIndex] ?? null;
                if (col.isRowHeader) {
                  return (
                    <th key={col.key} scope="row">
                      {cell}
                    </th>
                  );
                }
                return <td key={col.key}>{cell}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

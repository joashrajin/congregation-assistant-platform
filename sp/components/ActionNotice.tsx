export interface ActionNoticeProps {
  variant?: "ok" | "error";
  message: string;
}

export function ActionNotice({ variant = "ok", message }: ActionNoticeProps) {
  return (
    <div
      className={variant === "error" ? "notice notice-error" : "notice notice-ok"}
      role={variant === "error" ? "alert" : "status"}
    >
      <p>{message}</p>
    </div>
  );
}

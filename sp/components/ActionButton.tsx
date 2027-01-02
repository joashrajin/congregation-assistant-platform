export interface ActionButtonProps {
  label: string;
  srContext?: string;
  className?: string;
  type?: "button" | "submit" | "reset";
  disabled?: boolean;
  name?: string;
  value?: string;
}

export function ActionButton({
  label,
  srContext,
  className,
  type = "submit",
  disabled,
  name,
  value,
}: ActionButtonProps) {
  const trimmedContext = typeof srContext === "string" ? srContext.trim() : "";
  return (
    <button
      type={type}
      className={className}
      disabled={disabled}
      name={name}
      value={value}
    >
      {label}
      {trimmedContext !== "" ? <span className="sr-only"> {trimmedContext}</span> : null}
    </button>
  );
}

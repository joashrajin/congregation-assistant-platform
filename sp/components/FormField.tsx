import { bindFieldA11y, scopedFieldId } from "../lib/form-fields";
import { FieldError } from "./FieldError";

export interface FormFieldProps {
  scope?: string;
  name: string;
  id?: string;
  label: string;
  type?: string;
  defaultValue?: string;
  min?: number;
  max?: number;
  step?: string;
  maxLength?: number;
  placeholder?: string;
  required?: boolean;
  autoComplete?: string;
  hint?: string;
  error?: string;
}

export function FormField({
  scope,
  name,
  id,
  label,
  type,
  defaultValue,
  min,
  max,
  step,
  maxLength,
  placeholder,
  required,
  autoComplete,
  hint,
  error,
}: FormFieldProps) {
  let resolvedId = name;
  const explicitId = id ?? "";
  if (explicitId !== "") {
    resolvedId = explicitId;
  } else if (scope !== undefined) {
    resolvedId = scopedFieldId(scope, name);
  }
  const hintText = hint ?? "";
  const hintId = hintText !== "" ? `hint-${resolvedId}` : undefined;
  const a11y = bindFieldA11y(resolvedId, error, hintId);

  return (
    <div className="field">
      <label htmlFor={resolvedId}>{label}</label>
      <input
        id={resolvedId}
        name={name}
        type={type ?? "text"}
        min={min}
        max={max}
        step={step}
        maxLength={maxLength}
        placeholder={placeholder}
        required={required}
        autoComplete={autoComplete}
        defaultValue={defaultValue}
        aria-invalid={a11y.ariaInvalid}
        aria-describedby={a11y.ariaDescribedBy}
      />
      {hintId !== undefined && (
        <p className="field-hint" id={hintId}>
          {hintText}
        </p>
      )}
      <FieldError fieldName={resolvedId} error={a11y.error} />
    </div>
  );
}

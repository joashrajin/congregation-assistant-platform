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
  hint?: string;
  error?: string;
}

export function FormField(props: FormFieldProps) {
  const { scope, name, label } = props;
  const explicitId = props.id ?? "";
  let resolvedId = name;
  if (explicitId !== "") {
    resolvedId = explicitId;
  } else if (scope !== undefined) {
    resolvedId = scopedFieldId(scope, name);
  }
  const hintText = props.hint ?? "";
  const hintId = hintText !== "" ? `hint-${resolvedId}` : undefined;
  const a11y = bindFieldA11y(resolvedId, props.error, hintId);

  return (
    <div className="field">
      <label htmlFor={resolvedId}>{label}</label>
      <input
        id={resolvedId}
        name={name}
        type={props.type ?? "text"}
        min={props.min}
        max={props.max}
        step={props.step}
        maxLength={props.maxLength}
        defaultValue={props.defaultValue}
        aria-invalid={a11y.ariaInvalid}
        aria-describedby={a11y.ariaDescribedBy}
      />
      {hintId !== undefined ? (
        <p className="field-hint" id={hintId}>
          {hintText}
        </p>
      ) : null}
      <FieldError fieldName={resolvedId} error={a11y.error} />
    </div>
  );
}

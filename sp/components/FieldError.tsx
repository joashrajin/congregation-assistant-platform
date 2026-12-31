import { fieldErrorId } from "../lib/form-fields";

export interface FieldErrorProps {
  fieldName: string;
  error?: string;
}

export function FieldError({ fieldName, error }: FieldErrorProps) {
  if (!error) {
    return null;
  }
  return (
    <p className="field-error" id={fieldErrorId(fieldName)}>
      {error}
    </p>
  );
}

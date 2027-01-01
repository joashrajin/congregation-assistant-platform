export interface FieldA11yProps {
  errorId: string;
  error: string | undefined;
  ariaInvalid: "true" | undefined;
  ariaDescribedBy: string | undefined;
}

export function fieldErrorId(fieldName: string): string {
  return `err-${fieldName}`;
}

function encodeIdSegment(value: string): string {
  return encodeURIComponent(value)
    .replace(/_/g, "_5F")
    .replace(/%/g, "_")
    .replace(/\./g, "_2E")
    .replace(/!/g, "_21")
    .replace(/~/g, "_7E")
    .replace(/\*/g, "_2A")
    .replace(/'/g, "_27")
    .replace(/\(/g, "_28")
    .replace(/\)/g, "_29");
}

export function scopedFieldId(scope: string, fieldName: string): string {
  return `f__${encodeIdSegment(scope)}__${encodeIdSegment(fieldName)}`;
}

export function fieldDescribedBy(
  fieldName: string,
  error: string | undefined,
  hintId?: string,
): string | undefined {
  const hasHint = hintId !== undefined && hintId !== "";
  const hasError = error !== undefined && error !== "";
  if (hasHint && hasError) {
    return `${hintId} ${fieldErrorId(fieldName)}`;
  }
  if (hasError) {
    return fieldErrorId(fieldName);
  }
  if (hasHint) {
    return hintId;
  }
  return undefined;
}

export function fieldAriaInvalid(error: string | undefined): "true" | undefined {
  return error !== undefined && error !== "" ? "true" : undefined;
}

export function bindFieldA11y(
  fieldName: string,
  error: string | undefined,
  hintId?: string,
): FieldA11yProps {
  const normalizedError = error !== undefined && error !== "" ? error : undefined;
  return {
    errorId: fieldErrorId(fieldName),
    error: normalizedError,
    ariaInvalid: fieldAriaInvalid(normalizedError),
    ariaDescribedBy: fieldDescribedBy(fieldName, normalizedError, hintId),
  };
}

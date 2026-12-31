export interface FieldA11yProps {
  errorId: string;
  error: string | undefined;
  ariaInvalid: "true" | undefined;
  ariaDescribedBy: string | undefined;
}

export function fieldErrorId(fieldName: string): string {
  return `err-${fieldName}`;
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

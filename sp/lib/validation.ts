export const AGREEMENT_VERSION = "2026-12-v1";

export const RESERVED_SLUGS: readonly string[] = [
  "www",
  "api",
  "app",
  "admin",
  "account",
  "auth",
  "login",
  "logout",
  "apply",
  "verify",
  "self-host",
  "demo",
  "docs",
  "help",
  "mail",
  "status",
  "support",
  "billing",
  "system",
  "root",
  "clm",
  "spacepress",
  "spacefast",
  "wp-admin",
  "wp-json",
];

export type ApplicantRole = "coordinator" | "secretary";

export interface RawApplicationInput {
  congregationName: string;
  requestedSlug: string;
  country: string;
  timezone: string;
  applicantName: string;
  applicantRole: string;
  applicantEmail: string;
  coordinatorName?: string;
  coordinatorEmail?: string;
  verificationNotes?: string;
  agreementAccepted?: string | boolean;
}

export interface NormalizedApplication {
  congregationName: string;
  requestedSlug: string;
  country: string;
  timezone: string;
  applicantName: string;
  applicantRole: ApplicantRole;
  applicantEmail: string;
  coordinatorName: string;
  coordinatorEmail: string;
  verificationNotes: string;
  agreementVersion: string;
}

export interface ApplicationFieldErrors {
  congregationName?: string;
  requestedSlug?: string;
  country?: string;
  timezone?: string;
  applicantName?: string;
  applicantRole?: string;
  applicantEmail?: string;
  coordinatorName?: string;
  coordinatorEmail?: string;
  verificationNotes?: string;
  agreementAccepted?: string;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; field: string; message: string };

export type ApplicationValidationResult =
  | { ok: true; value: NormalizedApplication }
  | {
      ok: false;
      field: string;
      message: string;
      errors: ApplicationFieldErrors;
      errorCount: number;
    };

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TIMEZONE_PATTERN = /^(UTC|[A-Za-z_]+\/[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+)?)$/;

export function normalizeAndValidateSlug(raw: string): ValidationResult<string> {
  const slug = raw.trim().toLowerCase();
  if (slug.length < 3 || slug.length > 48) {
    return {
      ok: false,
      field: "requestedSlug",
      message: "Use 3 to 48 lowercase letters, numbers, or hyphens.",
    };
  }
  if (!SLUG_PATTERN.test(slug) || slug.includes("--")) {
    return {
      ok: false,
      field: "requestedSlug",
      message: "Start and end with a letter or number, with no consecutive hyphens.",
    };
  }
  if (RESERVED_SLUGS.includes(slug)) {
    return {
      ok: false,
      field: "requestedSlug",
      message: "That address is reserved by the platform. Choose another slug.",
    };
  }
  return { ok: true, value: slug };
}

export function normalizeAndValidateEmail(raw: string, field: string): ValidationResult<string> {
  const email = raw.trim().toLowerCase();
  if (email.length < 5 || email.length > 160 || !EMAIL_PATTERN.test(email)) {
    return {
      ok: false,
      field,
      message: "Enter a valid email address.",
    };
  }
  return { ok: true, value: email };
}

export function normalizeAndValidateTimezone(raw: string): ValidationResult<string> {
  const timezone = raw.trim();
  if (timezone.length < 2 || timezone.length > 64 || !TIMEZONE_PATTERN.test(timezone)) {
    return {
      ok: false,
      field: "timezone",
      message: "Enter an IANA timezone such as Africa/Johannesburg or UTC.",
    };
  }
  return { ok: true, value: timezone };
}

export function validateApplicationSubmission(
  input: RawApplicationInput,
): ApplicationValidationResult {
  const errors: ApplicationFieldErrors = {};
  let firstField = "";
  let firstMessage = "";
  let errorCount = 0;

  const recordError = (field: keyof ApplicationFieldErrors, message: string): void => {
    errorCount += 1;
    if (firstField === "") {
      firstField = field;
      firstMessage = message;
    }
    if (field === "congregationName") errors.congregationName = message;
    else if (field === "requestedSlug") errors.requestedSlug = message;
    else if (field === "country") errors.country = message;
    else if (field === "timezone") errors.timezone = message;
    else if (field === "applicantName") errors.applicantName = message;
    else if (field === "applicantRole") errors.applicantRole = message;
    else if (field === "applicantEmail") errors.applicantEmail = message;
    else if (field === "coordinatorName") errors.coordinatorName = message;
    else if (field === "coordinatorEmail") errors.coordinatorEmail = message;
    else if (field === "verificationNotes") errors.verificationNotes = message;
    else if (field === "agreementAccepted") errors.agreementAccepted = message;
  };

  const congregationName = input.congregationName.trim();
  if (congregationName.length < 2 || congregationName.length > 120) {
    recordError("congregationName", "Enter the congregation name (2 to 120 characters).");
  }

  const slugResult = normalizeAndValidateSlug(input.requestedSlug);
  let requestedSlug = "";
  if (!slugResult.ok) {
    recordError("requestedSlug", slugResult.message ?? "Invalid congregation slug.");
  } else {
    requestedSlug = slugResult.value ?? "";
  }

  const country = input.country.trim();
  if (country.length < 2 || country.length > 80) {
    recordError("country", "Enter a country name (2 to 80 characters).");
  }

  const timezoneResult = normalizeAndValidateTimezone(input.timezone);
  let timezone = "";
  if (!timezoneResult.ok) {
    recordError("timezone", timezoneResult.message ?? "Invalid timezone.");
  } else {
    timezone = timezoneResult.value ?? "";
  }

  const applicantName = input.applicantName.trim();
  if (applicantName.length < 2 || applicantName.length > 120) {
    recordError("applicantName", "Enter your full name (2 to 120 characters).");
  }

  const roleRaw = input.applicantRole.trim().toLowerCase();
  let applicantRole: ApplicantRole = "coordinator";
  if (roleRaw === "coordinator" || roleRaw === "secretary") {
    applicantRole = roleRaw;
  } else {
    recordError("applicantRole", "Choose either Coordinator or Secretary.");
  }

  const applicantEmailResult = normalizeAndValidateEmail(input.applicantEmail, "applicantEmail");
  let applicantEmail = "";
  if (!applicantEmailResult.ok) {
    recordError("applicantEmail", applicantEmailResult.message ?? "Enter a valid email address.");
  } else {
    applicantEmail = applicantEmailResult.value ?? "";
  }

  const coordinatorName = (input.coordinatorName ?? "").trim();
  let coordinatorEmail = (input.coordinatorEmail ?? "").trim();

  if (roleRaw === "secretary") {
    if (coordinatorName.length < 2 || coordinatorName.length > 120) {
      recordError(
        "coordinatorName",
        "Enter the Coordinator's full name when applying as Secretary.",
      );
    }
    const coordEmailResult = normalizeAndValidateEmail(coordinatorEmail, "coordinatorEmail");
    if (!coordEmailResult.ok) {
      recordError(
        "coordinatorEmail",
        "Enter a valid Coordinator email address when applying as Secretary.",
      );
    } else {
      coordinatorEmail = coordEmailResult.value ?? "";
    }
  } else {
    if (coordinatorName.length > 120) {
      recordError("coordinatorName", "Keep the Coordinator name under 120 characters.");
    }
    if (coordinatorEmail !== "") {
      const coordEmailResult = normalizeAndValidateEmail(coordinatorEmail, "coordinatorEmail");
      if (!coordEmailResult.ok) {
        recordError(
          "coordinatorEmail",
          coordEmailResult.message ?? "Enter a valid Coordinator email address.",
        );
      } else {
        coordinatorEmail = coordEmailResult.value ?? "";
      }
    }
  }

  const verificationNotes = (input.verificationNotes ?? "").trim();
  if (verificationNotes.length > 1000) {
    recordError("verificationNotes", "Keep verification notes under 1000 characters.");
  }

  const acceptedRaw = input.agreementAccepted;
  const accepted =
    acceptedRaw === true ||
    acceptedRaw === "true" ||
    acceptedRaw === "on" ||
    acceptedRaw === "1" ||
    acceptedRaw === "yes";
  if (!accepted) {
    recordError(
      "agreementAccepted",
      "Confirm the operator and privacy terms before submitting.",
    );
  }

  if (errorCount > 0) {
    return {
      ok: false,
      field: firstField,
      message:
        errorCount === 1
          ? firstMessage
          : `Please fix the ${String(errorCount)} highlighted fields below.`,
      errors,
      errorCount,
    };
  }

  return {
    ok: true,
    value: {
      congregationName,
      requestedSlug,
      country,
      timezone,
      applicantName,
      applicantRole,
      applicantEmail,
      coordinatorName,
      coordinatorEmail,
      verificationNotes,
      agreementVersion: AGREEMENT_VERSION,
    },
  };
}

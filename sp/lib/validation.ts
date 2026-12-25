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

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; field: string; message: string };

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
): ValidationResult<NormalizedApplication> {
  const congregationName = input.congregationName.trim();
  if (congregationName.length < 2 || congregationName.length > 120) {
    return {
      ok: false,
      field: "congregationName",
      message: "Enter the congregation name (2 to 120 characters).",
    };
  }

  const slugResult = normalizeAndValidateSlug(input.requestedSlug);
  if (!slugResult.ok) {
    return {
      ok: false,
      field: slugResult.field ?? "requestedSlug",
      message: slugResult.message ?? "Invalid congregation slug.",
    };
  }
  const requestedSlug = slugResult.value ?? "";

  const country = input.country.trim();
  if (country.length < 2 || country.length > 80) {
    return {
      ok: false,
      field: "country",
      message: "Enter a country name (2 to 80 characters).",
    };
  }

  const timezoneResult = normalizeAndValidateTimezone(input.timezone);
  if (!timezoneResult.ok) {
    return {
      ok: false,
      field: timezoneResult.field ?? "timezone",
      message: timezoneResult.message ?? "Invalid timezone.",
    };
  }
  const timezone = timezoneResult.value ?? "";

  const applicantName = input.applicantName.trim();
  if (applicantName.length < 2 || applicantName.length > 120) {
    return {
      ok: false,
      field: "applicantName",
      message: "Enter your full name (2 to 120 characters).",
    };
  }

  const roleRaw = input.applicantRole.trim().toLowerCase();
  if (roleRaw !== "coordinator" && roleRaw !== "secretary") {
    return {
      ok: false,
      field: "applicantRole",
      message: "Choose either Coordinator or Secretary.",
    };
  }
  const applicantRole: ApplicantRole = roleRaw;

  const applicantEmailResult = normalizeAndValidateEmail(input.applicantEmail, "applicantEmail");
  if (!applicantEmailResult.ok) {
    return {
      ok: false,
      field: applicantEmailResult.field ?? "applicantEmail",
      message: applicantEmailResult.message ?? "Enter a valid email address.",
    };
  }
  const applicantEmail = applicantEmailResult.value ?? "";

  let coordinatorName = (input.coordinatorName ?? "").trim();
  let coordinatorEmail = (input.coordinatorEmail ?? "").trim();

  if (applicantRole === "secretary") {
    if (coordinatorName.length < 2 || coordinatorName.length > 120) {
      return {
        ok: false,
        field: "coordinatorName",
        message: "Enter the Coordinator's full name when applying as Secretary.",
      };
    }
    const coordEmailResult = normalizeAndValidateEmail(coordinatorEmail, "coordinatorEmail");
    if (!coordEmailResult.ok) {
      return {
        ok: false,
        field: "coordinatorEmail",
        message: "Enter a valid Coordinator email address when applying as Secretary.",
      };
    }
    coordinatorEmail = coordEmailResult.value ?? "";
  } else {
    if (coordinatorName.length > 120) {
      return {
        ok: false,
        field: "coordinatorName",
        message: "Keep the Coordinator name under 120 characters.",
      };
    }
    if (coordinatorEmail !== "") {
      const coordEmailResult = normalizeAndValidateEmail(coordinatorEmail, "coordinatorEmail");
      if (!coordEmailResult.ok) {
        return {
          ok: false,
          field: coordEmailResult.field ?? "coordinatorEmail",
          message: coordEmailResult.message ?? "Enter a valid Coordinator email address.",
        };
      }
      coordinatorEmail = coordEmailResult.value ?? "";
    }
  }

  const verificationNotes = (input.verificationNotes ?? "").trim();
  if (verificationNotes.length > 1000) {
    return {
      ok: false,
      field: "verificationNotes",
      message: "Keep verification notes under 1000 characters.",
    };
  }

  const acceptedRaw = input.agreementAccepted;
  const accepted =
    acceptedRaw === true ||
    acceptedRaw === "true" ||
    acceptedRaw === "on" ||
    acceptedRaw === "1" ||
    acceptedRaw === "yes";
  if (!accepted) {
    return {
      ok: false,
      field: "agreementAccepted",
      message: "Confirm the operator and privacy terms before submitting.",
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

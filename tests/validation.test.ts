import { describe, expect, it } from "vitest";
import {
  AGREEMENT_VERSION,
  normalizeAndValidateEmail,
  normalizeAndValidateSlug,
  normalizeAndValidateTimezone,
  validateApplicationSubmission,
} from "../sp/lib/validation";

describe("validation helpers", () => {
  it("normalizes and accepts valid slugs", () => {
    expect(normalizeAndValidateSlug("  Durban-North_1 ".replace("_", "-"))).toEqual({
      ok: true,
      value: "durban-north-1",
    });
    expect(normalizeAndValidateSlug("abc")).toEqual({ ok: true, value: "abc" });
  });

  it("rejects invalid, short, double-hyphen, and reserved slugs", () => {
    expect(normalizeAndValidateSlug("ab").ok).toBe(false);
    expect(normalizeAndValidateSlug("-leading").ok).toBe(false);
    expect(normalizeAndValidateSlug("trailing-").ok).toBe(false);
    expect(normalizeAndValidateSlug("double--hyphen").ok).toBe(false);
    expect(normalizeAndValidateSlug("has space").ok).toBe(false);
    expect(normalizeAndValidateSlug("admin").ok).toBe(false);
    expect(normalizeAndValidateSlug("Apply").ok).toBe(false);
    expect(normalizeAndValidateSlug("wp-json").ok).toBe(false);
  });

  it("normalizes valid emails and rejects invalid ones", () => {
    expect(normalizeAndValidateEmail("  Sec@Example.ORG ", "applicantEmail")).toEqual({
      ok: true,
      value: "sec@example.org",
    });
    expect(normalizeAndValidateEmail("not-an-email", "applicantEmail").ok).toBe(false);
    expect(normalizeAndValidateEmail("a@b", "applicantEmail").ok).toBe(false);
  });

  it("validates IANA timezones", () => {
    expect(normalizeAndValidateTimezone("Africa/Johannesburg")).toEqual({
      ok: true,
      value: "Africa/Johannesburg",
    });
    expect(normalizeAndValidateTimezone("UTC")).toEqual({ ok: true, value: "UTC" });
    expect(normalizeAndValidateTimezone("America/Argentina/Buenos_Aires").ok).toBe(true);
    expect(normalizeAndValidateTimezone("GMT+2").ok).toBe(false);
    expect(normalizeAndValidateTimezone("bad timezone").ok).toBe(false);
  });

  it("accepts a Coordinator application without separate coordinator fields", () => {
    const result = validateApplicationSubmission({
      congregationName: "Central Congregation",
      requestedSlug: "Central-Cong",
      country: "South Africa",
      timezone: "Africa/Johannesburg",
      applicantName: "David Example",
      applicantRole: "coordinator",
      applicantEmail: "David@Example.org",
      agreementAccepted: "on",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.requestedSlug).toBe("central-cong");
      expect(result.value.applicantEmail).toBe("david@example.org");
      expect(result.value.agreementVersion).toBe(AGREEMENT_VERSION);
    }
  });

  it("requires Coordinator name and valid email when Secretary applies", () => {
    const missingName = validateApplicationSubmission({
      congregationName: "Central Congregation",
      requestedSlug: "central-cong",
      country: "South Africa",
      timezone: "Africa/Johannesburg",
      applicantName: "Paul Example",
      applicantRole: "secretary",
      applicantEmail: "paul@example.org",
      coordinatorEmail: "coord@example.org",
      agreementAccepted: true,
    });
    expect(missingName.ok).toBe(false);
    if (!missingName.ok) expect(missingName.field).toBe("coordinatorName");

    const invalidEmail = validateApplicationSubmission({
      congregationName: "Central Congregation",
      requestedSlug: "central-cong",
      country: "South Africa",
      timezone: "Africa/Johannesburg",
      applicantName: "Paul Example",
      applicantRole: "secretary",
      applicantEmail: "paul@example.org",
      coordinatorName: "Mark Example",
      coordinatorEmail: "invalid",
      agreementAccepted: true,
    });
    expect(invalidEmail.ok).toBe(false);
    if (!invalidEmail.ok) expect(invalidEmail.field).toBe("coordinatorEmail");

    const valid = validateApplicationSubmission({
      congregationName: "Central Congregation",
      requestedSlug: "central-cong",
      country: "South Africa",
      timezone: "Africa/Johannesburg",
      applicantName: "Paul Example",
      applicantRole: "secretary",
      applicantEmail: "paul@example.org",
      coordinatorName: "Mark Example",
      coordinatorEmail: "mark@example.org",
      agreementAccepted: "true",
    });
    expect(valid.ok).toBe(true);
  });

  it("requires agreement acceptance", () => {
    const result = validateApplicationSubmission({
      congregationName: "Central Congregation",
      requestedSlug: "central-cong",
      country: "South Africa",
      timezone: "Africa/Johannesburg",
      applicantName: "David Example",
      applicantRole: "coordinator",
      applicantEmail: "david@example.org",
      agreementAccepted: false,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.field).toBe("agreementAccepted");
  });
});

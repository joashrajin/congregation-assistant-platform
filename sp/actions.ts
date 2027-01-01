import { mutation, query } from "spacepress";
import { HttpError } from "spacepress/server";
import { home_url } from "spacepress/server/wp";
import { isPlatformMode } from "./lib/app-mode";
import {
  constantTimeEqualHex,
  generateOpaqueToken,
  hashOpaqueToken,
  readValidConfiguredKeys,
  runCryptoSelfTest,
} from "./lib/crypto";
import { type ApplicationFieldErrors, validateApplicationSubmission } from "./lib/validation";

const VERIFY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

export interface SubmitApplicationInput {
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
  agreementAccepted?: string;
}

export interface ApplicationFormValues {
  congregationName: string;
  requestedSlug: string;
  country: string;
  timezone: string;
  applicantName: string;
  applicantRole: string;
  applicantEmail: string;
  coordinatorName: string;
  coordinatorEmail: string;
  verificationNotes: string;
  agreementAccepted: string;
}

export interface SubmitApplicationResult {
  ok: boolean;
  applicationRef?: number;
  requestedSlug?: string;
  message?: string;
  fieldErrors?: ApplicationFieldErrors;
  values?: ApplicationFormValues;
}

export interface VerifyEmailInput {
  token: string;
}

export interface ReviewApplicationInput {
  applicationId: number;
  decision: "approve" | "decline";
  decisionNote?: string;
}

export const submitApplication = mutation(
  {
    access: "anyone",
    rateLimit: "5/min",
  },
  async ({ db, mail }, input: SubmitApplicationInput): Promise<SubmitApplicationResult> => {
    if (!isPlatformMode()) {
      throw new HttpError(404, "not_found", "Onboarding portal is disabled in congregation mode.");
    }
    const validated = validateApplicationSubmission({
      congregationName: input.congregationName,
      requestedSlug: input.requestedSlug,
      country: input.country,
      timezone: input.timezone,
      applicantName: input.applicantName,
      applicantRole: input.applicantRole,
      applicantEmail: input.applicantEmail,
      coordinatorName: input.coordinatorName ?? undefined,
      coordinatorEmail: input.coordinatorEmail ?? undefined,
      verificationNotes: input.verificationNotes ?? undefined,
      agreementAccepted: input.agreementAccepted ?? false,
    });
    if (!validated.ok) {
      return {
        ok: false,
        message: validated.message,
        fieldErrors: validated.errors,
        values: {
          congregationName: input.congregationName,
          requestedSlug: input.requestedSlug,
          country: input.country,
          timezone: input.timezone,
          applicantName: input.applicantName,
          applicantRole: input.applicantRole,
          applicantEmail: input.applicantEmail,
          coordinatorName: input.coordinatorName ?? "",
          coordinatorEmail: input.coordinatorEmail ?? "",
          verificationNotes: input.verificationNotes ?? "",
          agreementAccepted: input.agreementAccepted ?? "",
        },
      };
    }

    const keys = readValidConfiguredKeys();
    if (!keys) {
      throw new HttpError(
        503,
        "verification_unavailable",
        "Applications are temporarily paused until server signing keys are configured.",
      );
    }

    const data = validated.value;
    if (!data) {
      throw new HttpError(422, "invalid_input", "Invalid application input.");
    }

    const existingCongregations = await db.system.congregations.list({
      where: { slug: data.requestedSlug },
      limit: 1,
    });
    if (existingCongregations.length > 0) {
      throw new HttpError(
        409,
        "slug_unavailable",
        "That congregation address is already in use. Choose another slug.",
        "/requestedSlug",
      );
    }

    const existingApps = await db.system.congregation_applications.list({
      where: {
        requestedSlug: data.requestedSlug,
        status: { in: ["pending_review", "approved"] },
      },
      limit: 1,
    });
    if (existingApps.length > 0) {
      throw new HttpError(
        409,
        "slug_pending",
        "An active application already exists for that slug. Choose another slug.",
        "/requestedSlug",
      );
    }

    const rawToken = generateOpaqueToken();
    const tokenHash = hashOpaqueToken(rawToken, keys.tokenKey);
    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + VERIFY_TOKEN_TTL_MS).toISOString();

    const created = await db.system.congregation_applications.create({
      congregationName: data.congregationName,
      requestedSlug: data.requestedSlug,
      country: data.country,
      timezone: data.timezone,
      applicantName: data.applicantName,
      applicantRole: data.applicantRole,
      applicantEmail: data.applicantEmail,
      coordinatorName: data.coordinatorName === "" ? null : data.coordinatorName,
      coordinatorEmail: data.coordinatorEmail === "" ? null : data.coordinatorEmail,
      verificationNotes: data.verificationNotes === "" ? null : data.verificationNotes,
      agreementVersion: data.agreementVersion,
      agreementAcceptedAt: nowIso,
      emailVerified: false,
      verifyTokenHash: tokenHash,
      verifyTokenExpiresAt: expiresIso,
      status: "pending_verification",
      createdAt: nowIso,
    });

    await db.system.audit_events.create({
      action: "application.submitted",
      targetType: "congregation_application",
      targetId: created.id,
      outcome: "ok",
      summary: "Congregation onboarding application received awaiting email verification.",
      createdAt: nowIso,
    });

    const verifyBase = String(home_url("/verify/"));
    const verifyUrl = `${verifyBase}?token=${encodeURIComponent(rawToken)}`;

    await mail.send({
      to: data.applicantEmail,
      subject: "Verify your Congregation Assistant application",
      text: [
        "We received your application to set up a Congregation Assistant workspace.",
        "",
        "Open the link below within 24 hours and select Confirm verification to move your application into the review queue:",
        verifyUrl,
        "",
        "If you did not request this, you can ignore this message.",
      ].join("\n"),
    });

    return {
      ok: true,
      applicationRef: created.id,
      requestedSlug: data.requestedSlug,
    };
  },
);

export const verifyApplicationEmail = mutation(
  {
    access: "anyone",
    rateLimit: "10/min",
  },
  async ({ db }, { token }: VerifyEmailInput) => {
    if (!isPlatformMode()) {
      throw new HttpError(404, "not_found", "Onboarding portal is disabled in congregation mode.");
    }
    const trimmed = token.trim();
    if (trimmed === "") {
      throw new HttpError(
        400,
        "invalid_token",
        "Enter the verification token from your email.",
        "/token",
      );
    }

    const keys = readValidConfiguredKeys();
    if (!keys) {
      throw new HttpError(
        503,
        "verification_unavailable",
        "Email verification is temporarily paused until server signing keys are configured.",
      );
    }

    const expectedHash = hashOpaqueToken(trimmed, keys.tokenKey);
    const matches = await db.system.congregation_applications.list({
      where: {
        verifyTokenHash: expectedHash,
        status: "pending_verification",
      },
      limit: 1,
    });

    const row = matches[0];
    if (!row || !row.verifyTokenHash || !row.verifyTokenExpiresAt) {
      throw new HttpError(
        400,
        "invalid_token",
        "This verification link is invalid or has expired.",
        "/token",
      );
    }

    if (!constantTimeEqualHex(row.verifyTokenHash, expectedHash)) {
      throw new HttpError(
        400,
        "invalid_token",
        "This verification link is invalid or has expired.",
        "/token",
      );
    }

    const expiresMs = Date.parse(row.verifyTokenExpiresAt);
    if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
      throw new HttpError(
        400,
        "expired_token",
        "This verification link has expired. Submit a new application.",
        "/token",
      );
    }

    const existingCongregations = await db.system.congregations.list({
      where: { slug: row.requestedSlug },
      limit: 1,
    });
    if (existingCongregations.length > 0) {
      throw new HttpError(
        409,
        "slug_unavailable",
        "That congregation address is already in use. Submit a new application with another slug.",
      );
    }

    const existingActiveApps = await db.system.congregation_applications.list({
      where: {
        requestedSlug: row.requestedSlug,
        status: { in: ["pending_review", "approved"] },
      },
      limit: 1,
    });
    if (existingActiveApps.length > 0) {
      throw new HttpError(
        409,
        "slug_pending",
        "An active application already exists for that slug. Submit a new application with another slug.",
      );
    }

    const nowIso = new Date().toISOString();
    await db.system.congregation_applications.update(row.id, {
      status: "pending_review",
      emailVerified: true,
      emailVerifiedAt: nowIso,
      verifyTokenHash: null,
      verifyTokenExpiresAt: null,
    });

    await db.system.audit_events.create({
      action: "application.email_verified",
      targetType: "congregation_application",
      targetId: row.id,
      outcome: "ok",
      summary: "Applicant email verified; application moved to operator review queue.",
      createdAt: nowIso,
    });

    return {
      ok: true,
      congregationName: row.congregationName,
      requestedSlug: row.requestedSlug,
    };
  },
);

export const reviewApplication = mutation(
  {
    access: "admin",
    rateLimit: "30/min",
  },
  async ({ db, user }, { applicationId, decision, decisionNote }: ReviewApplicationInput) => {
    if (!isPlatformMode()) {
      throw new HttpError(404, "not_found", "Onboarding portal is disabled in congregation mode.");
    }
    if (!user) {
      throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    }

    const parsedId = Number(applicationId);
    if (!Number.isInteger(parsedId) || parsedId < 1) {
      throw new HttpError(422, "invalid_input", "Invalid application reference.");
    }

    if (decision !== "approve" && decision !== "decline") {
      throw new HttpError(422, "invalid_input", "Choose approve or decline.");
    }

    const application = await db.system.congregation_applications.get(parsedId);
    if (!application) {
      throw new HttpError(404, "not_found", "Application not found.");
    }

    if (decision === "approve") {
      if (application.status !== "pending_review") {
        throw new HttpError(
          409,
          "invalid_state",
          "Only verified applications waiting for review can be approved.",
        );
      }
    } else if (
      application.status !== "pending_review" &&
      application.status !== "pending_verification"
    ) {
      throw new HttpError(409, "invalid_state", "Only pending applications can be declined.");
    }

    const nowIso = new Date().toISOString();
    const note = (decisionNote ?? "").trim();
    if (note.length > 600) {
      throw new HttpError(
        422,
        "invalid_input",
        "Keep the decision note under 600 characters.",
        "/decisionNote",
      );
    }

    if (decision === "approve") {
      const existing = await db.system.congregations.list({
        where: { slug: application.requestedSlug },
        limit: 1,
      });
      if (existing.length > 0) {
        throw new HttpError(
          409,
          "slug_conflict",
          "A congregation directory entry already exists for that slug.",
        );
      }

      await db.system.congregations.create({
        slug: application.requestedSlug,
        name: application.congregationName,
        country: application.country,
        timezone: application.timezone,
        status: "provisioning",
        applicationId: application.id,
        createdAt: nowIso,
      });

      await db.system.congregation_applications.update(application.id, {
        status: "approved",
        reviewedByUserId: user.id,
        reviewedAt: nowIso,
        decisionNote: note === "" ? null : note,
      });

      await db.system.audit_events.create({
        action: "application.approved",
        targetType: "congregation_application",
        targetId: application.id,
        actorUserId: user.id,
        outcome: "ok",
        summary: "Application approved and congregation directory entry queued for provisioning.",
        createdAt: nowIso,
      });

      return { ok: true, status: "approved", applicationId: application.id };
    }

    await db.system.congregation_applications.update(application.id, {
      status: "declined",
      reviewedByUserId: user.id,
      reviewedAt: nowIso,
      decisionNote: note === "" ? null : note,
      verifyTokenHash: null,
      verifyTokenExpiresAt: null,
    });

    await db.system.audit_events.create({
      action: "application.declined",
      targetType: "congregation_application",
      targetId: application.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: "Application declined during operator review.",
      createdAt: nowIso,
    });

    return { ok: true, status: "declined", applicationId: application.id };
  },
);

export const getPlatformHealth = query({ access: "admin" }, () => {
  return runCryptoSelfTest();
});

export interface ResendVerificationInput {
  applicationId: number;
}

export const resendApplicationVerification = mutation(
  {
    access: "admin",
    rateLimit: "10/min",
  },
  async ({ db, mail, user }, { applicationId }: ResendVerificationInput) => {
    if (!isPlatformMode()) {
      throw new HttpError(404, "not_found", "Onboarding portal is disabled in congregation mode.");
    }
    if (!user) {
      throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    }

    const parsedId = Number(applicationId);
    if (!Number.isInteger(parsedId) || parsedId < 1) {
      throw new HttpError(422, "invalid_input", "Invalid application reference.");
    }

    const application = await db.system.congregation_applications.get(parsedId);
    if (!application) {
      throw new HttpError(404, "not_found", "Application not found.");
    }
    if (application.status !== "pending_verification") {
      throw new HttpError(
        409,
        "invalid_state",
        "Only applications awaiting email verification can receive a new link.",
      );
    }

    const keys = readValidConfiguredKeys();
    if (!keys) {
      throw new HttpError(
        503,
        "verification_unavailable",
        "Server signing keys are not configured.",
      );
    }

    const rawToken = generateOpaqueToken();
    const tokenHash = hashOpaqueToken(rawToken, keys.tokenKey);
    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + VERIFY_TOKEN_TTL_MS).toISOString();

    await db.system.congregation_applications.update(application.id, {
      verifyTokenHash: tokenHash,
      verifyTokenExpiresAt: expiresIso,
    });

    await db.system.audit_events.create({
      action: "application.verification_resent",
      targetType: "congregation_application",
      targetId: application.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: "Fresh email verification token issued and queued for delivery.",
      createdAt: nowIso,
    });

    const verifyBase = String(home_url("/verify/"));
    const verifyUrl = `${verifyBase}?token=${encodeURIComponent(rawToken)}`;

    await mail.send({
      to: application.applicantEmail,
      subject: "Verify your Congregation Assistant application",
      text: [
        "Here is a new link to verify your Congregation Assistant application.",
        "",
        "Open the link below within 24 hours and select Confirm verification:",
        verifyUrl,
      ].join("\n"),
    });

    return { ok: true, applicationId: application.id };
  },
);

export interface RecordProvisioningInput {
  congregationId: number;
  status: "provisioning" | "active" | "suspended";
  spaceId?: string;
  siteUrl?: string;
  publicSigningKey?: string;
}

export const recordCongregationProvisioning = mutation(
  {
    access: "admin",
    rateLimit: "30/min",
  },
  async ({ db, user }, input: RecordProvisioningInput) => {
    if (!isPlatformMode()) {
      throw new HttpError(404, "not_found", "Onboarding portal is disabled in congregation mode.");
    }
    if (!user) {
      throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    }

    const parsedId = Number(input.congregationId);
    if (!Number.isInteger(parsedId) || parsedId < 1) {
      throw new HttpError(422, "invalid_input", "Invalid congregation reference.");
    }

    const statusRaw = input.status;
    if (statusRaw !== "provisioning" && statusRaw !== "active" && statusRaw !== "suspended") {
      throw new HttpError(422, "invalid_input", "Choose provisioning, active, or suspended.");
    }

    const congregation = await db.system.congregations.get(parsedId);
    if (!congregation) {
      throw new HttpError(404, "not_found", "Congregation not found.");
    }

    const spaceId = (input.spaceId ?? "").trim();
    if (spaceId !== "" && !/^[A-Za-z0-9_-]{3,64}$/.test(spaceId)) {
      throw new HttpError(
        422,
        "invalid_input",
        "Use a valid Space ID (3 to 64 letters, numbers, hyphens, or underscores).",
        "/spaceId",
      );
    }

    const siteUrl = (input.siteUrl ?? "").trim();
    if (siteUrl !== "" && (!siteUrl.startsWith("https://") || siteUrl.length > 255)) {
      throw new HttpError(
        422,
        "invalid_input",
        "Site URL must start with https:// and stay under 255 characters.",
        "/siteUrl",
      );
    }

    const publicSigningKey = (input.publicSigningKey ?? "").trim();
    if (publicSigningKey.length > 512) {
      throw new HttpError(
        422,
        "invalid_input",
        "Keep the public signing key under 512 characters.",
        "/publicSigningKey",
      );
    }

    await db.system.congregations.update(congregation.id, {
      status: statusRaw,
      spaceId: spaceId === "" ? null : spaceId,
      siteUrl: siteUrl === "" ? null : siteUrl,
      publicSigningKey: publicSigningKey === "" ? null : publicSigningKey,
    });

    if (congregation.applicationId) {
      await db.system.congregation_applications.update(congregation.applicationId, {
        provisionedSpaceId: spaceId === "" ? null : spaceId,
        provisionedSiteUrl: siteUrl === "" ? null : siteUrl,
      });
    }

    await db.system.audit_events.create({
      action: "congregation.provisioning_updated",
      targetType: "congregation",
      targetId: congregation.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Congregation provisioning status updated to ${statusRaw}.`,
      createdAt: new Date().toISOString(),
    });

    return { ok: true, congregationId: congregation.id, status: statusRaw };
  },
);

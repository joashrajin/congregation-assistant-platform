import { f, table } from "spacepress";

export const congregation_applications = table(
  {
    congregationName: f.text().min(2).max(120),
    requestedSlug: f.text().min(3).max(48),
    country: f.text().min(2).max(80),
    timezone: f.text().min(2).max(64),
    applicantName: f.text().min(2).max(120),
    applicantRole: f.select(["coordinator", "secretary"]),
    applicantEmail: f.email().access({ read: "admin" }),
    coordinatorName: f.text().max(120).optional(),
    coordinatorEmail: f.text().max(160).access({ read: "admin" }).optional(),
    verificationNotes: f.text({ multiline: true }).max(1000).access({ read: "admin" }).optional(),
    agreementVersion: f.text().min(1).max(32),
    agreementAcceptedAt: f.timestamp(),
    emailVerified: f.boolean().default(false),
    emailVerifiedAt: f.timestamp().optional(),
    verifyTokenHash: f.text().max(128).access({ read: "admin" }).optional(),
    verifyTokenExpiresAt: f.timestamp().optional(),
    status: f
      .select(["pending_verification", "pending_review", "approved", "declined"])
      .default("pending_verification"),
    reviewedByUserId: f.integer().optional(),
    reviewedAt: f.timestamp().optional(),
    decisionNote: f.text({ multiline: true }).max(600).optional(),
    provisionedSpaceId: f.text().max(64).optional(),
    provisionedSiteUrl: f.text().max(255).optional(),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["status", "createdAt"])
  .index(["requestedSlug"])
  .index(["verifyTokenHash"]);

export const congregations = table(
  {
    slug: f.text().min(3).max(48).unique(),
    name: f.text().min(2).max(120),
    country: f.text().min(2).max(80),
    timezone: f.text().min(2).max(64),
    status: f.select(["provisioning", "active", "suspended"]).default("provisioning"),
    spaceId: f.text().max(64).optional(),
    siteUrl: f.text().max(255).optional(),
    applicationId: f.ref(congregation_applications).optional(),
    publicSigningKey: f.text({ multiline: true }).max(512).optional(),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
);

export const audit_events = table(
  {
    action: f.text().min(1).max(80),
    targetType: f.text().min(1).max(48),
    targetId: f.integer().optional(),
    actorUserId: f.integer().optional(),
    outcome: f.select(["ok", "rejected", "error"]).default("ok"),
    summary: f.text().max(240),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["createdAt"]);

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

// Forward-only workspace & /clm-mobile/v1 tables (Milestone 2)

export const workspace_settings = table(
  {
    singletonKey: f.text().min(1).max(32).unique(),
    congregationName: f.text().min(2).max(120),
    timezone: f.text().min(2).max(64).default("Africa/Johannesburg"),
    midweekMeetingDay: f
      .select(["monday", "tuesday", "wednesday", "thursday", "friday"])
      .default("thursday"),
    weekendMeetingDay: f.select(["saturday", "sunday"]).default("sunday"),
    publicTalkLabel: f.text().min(1).max(60).default("Public talk"),
    privacyNoticeEnabled: f.boolean().default(false),
    privacyNoticeRevision: f.integer().default(1),
    privacyNoticeText: f.text({ multiline: true }).max(6000).optional(),
    privacyNoticeButtonLabel: f.text().max(40).default("I have read and understand"),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
);

export const participants = table(
  {
    participantUid: f.text().min(8).max(64).unique(),
    displayName: f.text().min(2).max(120),
    groupLabel: f.text().max(60).optional(),
    roleKind: f
      .select([
        "publisher",
        "group_overseer",
        "ministerial_servant",
        "elder",
        "secretary",
        "coordinator",
      ])
      .default("publisher"),
    active: f.boolean().default(true),
    privacyNoticeRevisionAck: f.integer().default(0),
    privacyNoticeAckAt: f.timestamp().optional(),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["active", "displayName"]);

export const mobile_pairing_grants = table(
  {
    grantUid: f.text().min(8).max(64).unique(),
    participantId: f.ref(participants),
    mode: f.select(["participant", "admin"]),
    clientType: f.select(["android", "web"]),
    scopesJson: f.text({ multiline: true }).max(2000),
    tokenHash: f.text().min(32).max(128).unique(),
    createdByUserId: f.integer(),
    expiresAt: f.timestamp(),
    consumedAt: f.timestamp().optional(),
    revokedAt: f.timestamp().optional(),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["participantId"])
  .index(["expiresAt"]);

export const mobile_devices = table(
  {
    deviceUid: f.text().min(8).max(64).unique(),
    participantId: f.ref(participants),
    mode: f.select(["participant", "admin"]),
    platform: f.select(["android", "web"]),
    deviceName: f.text().min(1).max(120),
    appVersion: f.text().min(1).max(40),
    publicKeySpkiB64: f.text().min(80).max(260),
    scopesJson: f.text({ multiline: true }).max(2000),
    accessTokenHash: f.text().min(32).max(128),
    accessExpiresAt: f.timestamp(),
    refreshTokenHash: f.text().min(32).max(128),
    refreshExpiresAt: f.timestamp(),
    inboxVersionTokenHash: f.text().min(32).max(128),
    revokedAt: f.timestamp().optional(),
    lastSeenAt: f.timestamp().optional(),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["participantId"])
  .index(["inboxVersionTokenHash"]);

export const mobile_request_nonces = table(
  {
    deviceUid: f.text().min(8).max(64),
    nonceHash: f.text().min(32).max(128),
    expiresAt: f.timestamp(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["deviceUid", "nonceHash"], { unique: true });

export const meeting_weeks = table(
  {
    weekUid: f.text().min(8).max(64).unique(),
    weekDate: f.text().min(2).max(60),
    bibleReading: f.text().max(120).optional(),
    meetingDate: f.text().min(10).max(10),
    weekendDate: f.text().min(10).max(10),
    scheduleMonth: f.text().min(7).max(7),
    cancelled: f.boolean().default(false),
    circuitVisit: f.boolean().default(false),
    rescheduled: f.boolean().default(false),
    archived: f.boolean().default(false),
    rowVersion: f.text().min(8).max(64),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["meetingDate"])
  .index(["scheduleMonth"]);

export const meeting_parts = table(
  {
    partUid: f.text().min(8).max(64).unique(),
    weekId: f.ref(meeting_weeks),
    section: f.select(["treasures", "ministry", "living", "weekend"]),
    partNumber: f.integer().default(0),
    title: f.text().min(1).max(160),
    duration: f.integer().optional(),
    partType: f.text().min(1).max(60).default("standard"),
    requiresAssistant: f.boolean().default(false),
    assignedParticipantId: f.ref(participants).optional(),
    assistantParticipantId: f.ref(participants).optional(),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["weekId", "partNumber"]);

export const mobile_notifications = table(
  {
    notificationUid: f.text().min(8).max(64).unique(),
    participantId: f.ref(participants),
    kind: f.text().min(1).max(60),
    category: f.text().min(1).max(60),
    title: f.text().min(1).max(120),
    body: f.text({ multiline: true }).max(500),
    targetTab: f.text().min(1).max(40).default("assignments"),
    occurrenceDate: f.text().max(10).optional(),
    readAt: f.timestamp().optional(),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["participantId", "createdAt"]);

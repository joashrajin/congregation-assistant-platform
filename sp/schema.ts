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
    pairingGrantId: f.ref(mobile_pairing_grants).optional(),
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
  .index(["inboxVersionTokenHash"])
  .index(["pairingGrantId"], { unique: true });

export const mobile_request_nonces = table(
  {
    deviceUid: f.text().min(8).max(64),
    nonceHash: f.text().min(32).max(128),
    expiresAt: f.timestamp(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["deviceUid", "nonceHash"], { unique: true })
  .index(["expiresAt"]);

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

// Forward-only shared Kingdom Hall bridge tables (clm-hall-bridge/v1)

export const hall_bridge_peers = table(
  {
    peerId: f.text().min(2).max(64).unique(),
    hallUid: f.text().min(4).max(64),
    hallName: f.text().min(2).max(120),
    displayName: f.text().min(2).max(120),
    role: f.select(["host", "partner"]),
    platform: f.select(["wordpress", "spacefast"]).default("wordpress"),
    baseUrl: f.text().max(255).optional(),
    secretEncrypted: f.text({ multiline: true }).max(600),
    lastWatermark: f.text().max(40).optional(),
    lastSyncAt: f.timestamp().optional(),
    revokedAt: f.timestamp().optional(),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["hallUid"]);

export const hall_bridge_pairing_tokens = table(
  {
    tokenHash: f.text().min(32).max(128).unique(),
    hallUid: f.text().min(4).max(64),
    hallName: f.text().min(2).max(120),
    hostPeerId: f.text().min(2).max(64),
    createdByUserId: f.integer(),
    expiresAt: f.timestamp(),
    consumedAt: f.timestamp().optional(),
    revokedAt: f.timestamp().optional(),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["expiresAt"]);

export const hall_bridge_nonces = table(
  {
    peerId: f.text().min(2).max(64),
    nonceHash: f.text().min(32).max(128),
    expiresAt: f.timestamp(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["peerId", "nonceHash"], { unique: true })
  .index(["expiresAt"]);

export const hall_bridge_duties = table(
  {
    dutyKey: f.text().min(10).max(32),
    hallUid: f.text().min(4).max(64),
    weekStart: f.text().min(10).max(10),
    duty: f.select(["cleaning", "gardening"]),
    holderPeerId: f.text().min(2).max(64),
    // Strictly local mapping (never serialized across the bridge).
    localGroupLabel: f.text().max(60).optional(),
    rowVersion: f.integer().default(1),
    updatedAtIso: f.text().min(10).max(40),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["hallUid", "dutyKey"], { unique: true })
  .index(["hallUid", "weekStart"])
  .index(["hallUid", "updatedAtIso"]);

export const hall_bridge_cards = table(
  {
    bridgeCardId: f.text().min(3).max(64),
    hallUid: f.text().min(4).max(64),
    code: f.text().min(1).max(32),
    title: f.text().min(1).max(240),
    category: f.text().min(1).max(32).default("general"),
    frequencyMonths: f.integer().default(12),
    scheduledMonthsJson: f.text({ multiline: true }).max(120).default("[]"),
    isHighRisk: f.boolean().default(false),
    defaultHolderPeerId: f.text().min(2).max(64),
    remindersJson: f.text({ multiline: true }).max(8000).default("[]"),
    checklistJson: f.text({ multiline: true }).max(40000).default("[]"),
    active: f.boolean().default(true),
    sortOrder: f.integer().default(0),
    rowVersion: f.integer().default(1),
    updatedAtIso: f.text().min(10).max(40),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["hallUid", "bridgeCardId"], { unique: true })
  .index(["hallUid", "active"])
  .index(["code"])
  .index(["hallUid", "updatedAtIso"]);

export const hall_bridge_assignments = table(
  {
    bridgeAssignmentId: f.text().min(3).max(64),
    hallUid: f.text().min(4).max(64),
    bridgeCardId: f.text().min(3).max(64),
    code: f.text().min(1).max(32),
    scheduledMonth: f.text().min(7).max(7),
    dueDate: f.text().max(10).optional(),
    holderPeerId: f.text().min(2).max(64),
    previousHolderPeerId: f.text().max(64).optional(),
    status: f
      .select(["assigned", "in_progress", "completed", "recorded", "cancelled"])
      .default("assigned"),
    // Sanitized per-item map: { [itemId]: { status, updatedAt } } (never participantId).
    checklistStateJson: f.text({ multiline: true }).max(20000).default("{}"),
    completedDate: f.text().max(10).optional(),
    durationMinutes: f.integer().optional(),
    volunteerCount: f.integer().optional(),
    repairNotes: f.text({ multiline: true }).max(4000).default(""),
    completedAtIso: f.text().max(40).optional(),
    recordedAtIso: f.text().max(40).optional(),
    rowVersion: f.integer().default(1),
    updatedAtIso: f.text().min(10).max(40),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["hallUid", "bridgeAssignmentId"], { unique: true })
  .index(["hallUid", "scheduledMonth"])
  .index(["holderPeerId", "status"])
  .index(["hallUid", "updatedAtIso"]);

// Forward-only Notice Board, Special Events, and Attendance tables

export const notices = table(
  {
    noticeUid: f.text().min(4).max(64).unique(),
    title: f.text().max(120).default(""),
    body: f.text({ multiline: true }).max(4000).default(""),
    category: f
      .select(["general", "letters", "accounts", "schedules", "field_service"])
      .default("general"),
    isPinned: f.boolean().default(false),
    isStanding: f.boolean().default(false),
    audienceType: f
      .select(["all", "elders", "ministerial_servants", "pioneers", "group"])
      .default("all"),
    audienceGroupLabel: f.text().max(60).optional(),
    authorParticipantId: f.ref(participants).optional(),
    authorName: f.text().min(1).max(120).default("Congregation"),
    expiresAt: f.text().min(10).max(32).default("9999-12-31 23:59:59"),
    turnedOffAt: f.timestamp().optional(),
    revision: f.text().min(8).max(64),
    createdAt: f.timestamp().defaultNow(),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["turnedOffAt", "createdAt"])
  .index(["audienceType"]);

export const special_events = table(
  {
    eventUid: f.text().min(4).max(64).unique(),
    eventType: f
      .select(["assembly", "convention", "circuit-visit", "memorial", "branch-visit", "other"])
      .default("other"),
    label: f.text().min(1).max(190),
    startDate: f.text().min(10).max(10),
    endDate: f.text().min(10).max(10),
    notes: f.text({ multiline: true }).max(2000).optional(),
    circuitOverseerName: f.text().max(190).optional(),
    serviceTalkTitle: f.text().max(500).optional(),
    closingSongNumber: f.integer().optional(),
    publicTalkTitle: f.text().max(500).optional(),
    concludingTalkTitle: f.text().max(500).optional(),
    weekendClosingSongNumber: f.integer().optional(),
    cancelsMidweek: f.boolean().default(false),
    cancelsWeekend: f.boolean().default(false),
    createdAt: f.timestamp().defaultNow(),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["startDate", "endDate"])
  .index(["eventType"]);

export const attendance_records = table(
  {
    recordKey: f.text().min(10).max(32).unique(),
    weekStart: f.text().min(10).max(10),
    kind: f.select(["midweek", "weekend"]),
    meetingDate: f.text().min(10).max(10),
    attendance: f.integer().optional(),
    inPersonAttendance: f.integer().optional(),
    onlineAttendance: f.integer().optional(),
    skipped: f.boolean().default(false),
    skipReason: f.text().max(240).optional(),
    circuitVisit: f.boolean().default(false),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["weekStart"])
  .index(["meetingDate"]);

export const memorial_attendance = table(
  {
    year: f.integer().unique(),
    eventDate: f.text().min(10).max(10),
    inPersonAttendance: f.integer().optional(),
    onlineAttendance: f.integer().optional(),
    attendance: f.integer().optional(),
    partakers: f.integer().optional(),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
);

// Forward-only Field Service Reports & S-1 Branch Report tables

export const service_reports = table(
  {
    reportKey: f.text().min(10).max(80).unique(),
    participantId: f.ref(participants),
    participantUid: f.text().min(2).max(64),
    month: f.integer(),
    year: f.integer(),
    sharedInMinistry: f.boolean().default(false),
    bibleStudies: f.integer().default(0),
    auxiliaryPioneer: f.boolean().default(false),
    hoursTenths: f.integer().optional(),
    creditHoursTenths: f.integer().optional(),
    remarks: f.text({ multiline: true }).max(1000).optional(),
    submittedBy: f.select(["self", "leader", "congregation"]).default("self"),
    submittedByParticipantId: f.integer().optional(),
    locked: f.boolean().default(false),
    createdAt: f.timestamp().defaultNow(),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["year", "month"])
  .index(["participantId", "year", "month"]);

export const branch_report_submissions = table(
  {
    periodKey: f.text().min(7).max(7).unique(),
    month: f.integer(),
    year: f.integer(),
    state: f.select(["running", "sent"]).default("running"),
    sentAt: f.text().max(40).optional(),
    sentReportCount: f.integer().optional(),
    lateReportCount: f.integer().default(0),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
);

// Forward-only Web/Android Push Subscriptions table (fails closed without VAPID keys)

export const push_subscriptions = table(
  {
    deviceId: f.ref(mobile_devices),
    deviceUid: f.text().min(4).max(64).unique(),
    participantId: f.ref(participants),
    endpoint: f.text().min(8).max(1024),
    p256dh: f.text().min(16).max(256),
    authSecret: f.text().min(8).max(128),
    notifyMessages: f.boolean().default(true),
    notifyAssignments: f.boolean().default(true),
    notifyInbox: f.boolean().default(true),
    notifyReports: f.boolean().default(false),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["participantId"]);


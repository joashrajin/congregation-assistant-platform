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
    // The refresh token the last renewal was made with. It may renew again until
    // the phone first uses the new login, so a lost answer never signs it out.
    previousRefreshTokenHash: f.text().max(128).optional(),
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
    pairingTokenId: f.ref(hall_bridge_pairing_tokens).optional(),
    lastWatermark: f.text().max(40).optional(),
    lastSyncAt: f.timestamp().optional(),
    revokedAt: f.timestamp().optional(),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["hallUid"])
  .index(["pairingTokenId"], { unique: true });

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

// Forward-only Cluster 1 mobile parity tables

export const pioneer_hour_entries = table(
  {
    entryKey: f.text().min(12).max(96).unique(),
    participantId: f.ref(participants),
    entryDate: f.text().min(10).max(10),
    minutes: f.integer().default(0),
    creditMinutes: f.integer().default(0),
    creditKind: f.text().max(32).optional(),
    note: f.text().max(190).optional(),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["participantId", "entryDate"]);

export const pioneer_hour_goals = table(
  {
    goalKey: f.text().min(12).max(96).unique(),
    participantId: f.ref(participants),
    period: f.text().min(7).max(7),
    goalHours: f.integer().default(50),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["participantId", "period"]);

export const auxiliary_pioneer_applications = table(
  {
    applicationUid: f.text().min(4).max(64).unique(),
    participantId: f.ref(participants),
    year: f.integer(),
    month: f.integer(),
    continuous: f.boolean().default(false),
    declared: f.boolean().default(true),
    status: f.select(["open", "approved", "declined", "withdrawn"]).default("open"),
    decidedByParticipantId: f.ref(participants).optional(),
    decidedByName: f.text().max(120).optional(),
    decidedAt: f.text().max(40).optional(),
    createdAt: f.timestamp().defaultNow(),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["participantId", "year", "month"])
  .index(["status"]);

export const notice_proposals = table(
  {
    proposalUid: f.text().min(4).max(64).unique(),
    authorParticipantId: f.ref(participants),
    authorName: f.text().min(1).max(120),
    noticeUid: f.text().max(64).optional(),
    baseRevision: f.text().max(64).optional(),
    revisesProposalUid: f.text().max(64).optional(),
    title: f.text().max(120).default(""),
    body: f.text({ multiline: true }).max(4000).default(""),
    category: f
      .select(["general", "letters", "accounts", "schedules", "field_service"])
      .default("general"),
    audienceType: f
      .select(["all", "elders", "ministerial_servants", "pioneers", "group"])
      .default("all"),
    audienceGroupLabel: f.text().max(60).optional(),
    isStanding: f.boolean().default(false),
    expiryDays: f.integer().optional(),
    status: f.select(["waiting", "approved", "declined", "withdrawn"]).default("waiting"),
    decisionNote: f.text().max(300).optional(),
    decidedByName: f.text().max(120).optional(),
    decidedAt: f.text().max(40).optional(),
    createdAt: f.timestamp().defaultNow(),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["status"])
  .index(["authorParticipantId"]);

export const assignment_notices = table(
  {
    noticeUid: f.text().min(4).max(64).unique(),
    participantId: f.ref(participants),
    participantName: f.text().min(1).max(120),
    kind: f
      .select(["midweek", "support", "service", "public_talk", "field_service"])
      .default("midweek"),
    target: f.text().min(1).max(160),
    date: f.text().max(10).optional(),
    part: f.text().max(190).default(""),
    role: f.text().max(120).default(""),
    reason: f.text().max(1000).default(""),
    status: f.select(["open", "handled", "withdrawn"]).default("open"),
    handledByName: f.text().max(120).optional(),
    handledAt: f.text().max(40).optional(),
    sentAt: f.text().min(10).max(40),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["status"])
  .index(["participantId"]);

export const away_dates = table(
  {
    awayKey: f.text().min(4).max(64).unique(),
    participantId: f.ref(participants),
    startDate: f.text().min(10).max(10),
    endDate: f.text().min(10).max(10),
    daysJson: f.text().max(200).optional(),
    note: f.text().max(240).default(""),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["participantId", "startDate"]);

export const field_service_arrangements = table(
  {
    arrangementUid: f.text().min(4).max(64).unique(),
    groupLabel: f.text().max(60).default("Congregation"),
    weekday: f.integer().default(6),
    startTime: f.text().min(5).max(5),
    locationLabel: f.text().min(1).max(160),
    locationNotes: f.text().max(500).optional(),
    zoomUrl: f.text().max(500).optional(),
    meetingType: f.select(["midweek", "weekend", "special"]).default("midweek"),
    active: f.boolean().default(true),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["weekday", "startTime"]);

export const field_service_dates = table(
  {
    dateUid: f.text().min(4).max(64).unique(),
    arrangementUid: f.text().min(4).max(64),
    meetingDate: f.text().min(10).max(10),
    status: f.select(["scheduled", "cancelled"]).default("scheduled"),
    conductorParticipantId: f.ref(participants).optional(),
    conductorName: f.text().max(120).optional(),
    locationOverride: f.text().max(160).optional(),
    notes: f.text().max(500).optional(),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["meetingDate"])
  .index(["arrangementUid"]);

export const group_visits = table(
  {
    visitUid: f.text().min(4).max(64).unique(),
    groupLabel: f.text().min(1).max(60),
    visitDate: f.text().min(10).max(10),
    endDate: f.text().max(10).optional(),
    overseerParticipantId: f.ref(participants).optional(),
    overseerName: f.text().max(120).optional(),
    status: f.select(["scheduled", "completed", "cancelled"]).default("scheduled"),
    notes: f.text().max(1000).optional(),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["visitDate"]);

export const public_talks = table(
  {
    talkUid: f.text().min(4).max(64).unique(),
    talkDate: f.text().min(10).max(10),
    outlineNumber: f.integer().optional(),
    title: f.text().max(240).default(""),
    songNumber: f.integer().optional(),
    speakerName: f.text().max(120).default(""),
    speakerCongregation: f.text().max(120).default(""),
    chairmanParticipantId: f.ref(participants).optional(),
    chairmanName: f.text().max(120).optional(),
    watchtowerReaderParticipantId: f.ref(participants).optional(),
    watchtowerReaderName: f.text().max(120).optional(),
    hospitalityGroup: f.text().max(60).optional(),
    hospitalityHostName: f.text().max(120).optional(),
    hospitalityHostParticipantId: f.ref(participants).optional(),
    notes: f.text().max(1000).optional(),
    isDraft: f.boolean().default(false),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["talkDate"]);

export const away_talks = table(
  {
    awayTalkUid: f.text().min(4).max(64).unique(),
    talkDate: f.text().min(10).max(10),
    speakerParticipantId: f.ref(participants).optional(),
    speakerName: f.text().min(1).max(120),
    hostCongregation: f.text().min(1).max(160),
    outlineNumber: f.integer().optional(),
    title: f.text().max(240).default(""),
    notes: f.text().max(500).optional(),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["talkDate"]);

// Elder-only shepherding calls — notes envelope-encrypted with CLM_DATA_KEY
export const shepherding_calls = table(
  {
    callUid: f.text().min(4).max(64).unique(),
    participantId: f.ref(participants).optional(),
    groupLabel: f.text().max(60).optional(),
    scheduledDate: f.text().min(10).max(10),
    status: f.select(["planned", "completed", "skipped"]).default("planned"),
    elderOneName: f.text().max(120).optional(),
    elderTwoName: f.text().max(120).optional(),
    notesEncrypted: f.text({ multiline: true }).max(4000).optional(),
    skipReason: f.text().max(240).optional(),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["scheduledDate"])
  .index(["participantId"]);

export const public_witnessing_shifts = table(
  {
    shiftUid: f.text().min(4).max(64).unique(),
    shiftDate: f.text().min(10).max(10),
    startTime: f.text().min(5).max(5),
    endTime: f.text().min(5).max(5),
    locationLabel: f.text().min(1).max(160),
    capacity: f.integer().default(2),
    bookedJson: f.text().max(2000).default("[]"),
    active: f.boolean().default(true),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["shiftDate"]);

export const public_witnessing_bookings = table(
  {
    shiftUid: f.text().min(4).max(64),
    slotIndex: f.integer(),
    participantUid: f.text().min(1).max(64),
    bookedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["shiftUid", "slotIndex"], { unique: true })
  .index(["shiftUid", "participantUid"], { unique: true });

export const territories = table(
  {
    territoryUid: f.text().min(4).max(64).unique(),
    code: f.text().min(1).max(32),
    label: f.text().min(1).max(160),
    category: f.text().max(60).default("general"),
    assigneeParticipantId: f.ref(participants).optional(),
    assigneeName: f.text().max(120).optional(),
    checkedOutDate: f.text().max(10).optional(),
    dueDate: f.text().max(10).optional(),
    lastWorkedDate: f.text().max(10).optional(),
    notes: f.text().max(1000).optional(),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["assigneeParticipantId"])
  .index(["code"]);

export const territory_requests = table(
  {
    requestUid: f.text().min(4).max(64).unique(),
    participantId: f.ref(participants),
    participantName: f.text().min(1).max(120),
    territoryUid: f.text().max(64).optional(),
    note: f.text().max(500).default(""),
    status: f.select(["open", "approved", "declined"]).default("open"),
    decidedByName: f.text().max(120).optional(),
    decidedAt: f.text().max(40).optional(),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["status"])
  .index(["participantId"]);

// Emergency Management — PII strictly envelope-encrypted with CLM_DATA_KEY (fails closed if unset)
export const emergency_families = table(
  {
    familyUid: f.text().min(4).max(64).unique(),
    groupLabel: f.text().max(60).default("Group 1"),
    householdName: f.text().min(1).max(160),
    memberParticipantUidsJson: f.text().max(2000).default("[]"),
    recordEncrypted: f.text({ multiline: true }).max(16000).optional(),
    recordUpdatedAt: f.text().max(40).optional(),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["groupLabel"]);

export const emergency_deletion_requests = table(
  {
    requestUid: f.text().min(4).max(64).unique(),
    familyUid: f.text().min(4).max(64),
    requestedByParticipantId: f.ref(participants),
    requestedByName: f.text().min(1).max(120),
    reason: f.text().max(500).default(""),
    status: f.select(["open", "resolved_deleted", "resolved_kept"]).default("open"),
    resolvedByName: f.text().max(120).optional(),
    resolvedAt: f.text().max(40).optional(),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["status"]);

export const pioneer_profiles = table(
  {
    participantId: f.ref(participants).unique(),
    status: f
      .select(["none", "auxiliary_continuous", "regular", "special", "missionary"])
      .default("none"),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
);

export const schedule_draft_publications = table(
  {
    draftKey: f.text().min(8).max(32).unique(),
    kind: f.select(["midweek", "support", "service", "publicTalks"]),
    month: f.text().min(7).max(7),
    published: f.boolean().default(false),
    publishedAt: f.text().max(40).optional(),
    stateToken: f.text().min(8).max(64),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
).index(["kind", "month"]);

// Forward-only view-only hall rota link (token stored strictly as HMAC-SHA256 digest)
export const hall_rota_links = table(
  {
    singletonKey: f.text().min(1).max(32).unique(),
    tokenHash: f.text().min(32).max(128).unique(),
    createdByUserId: f.integer().optional(),
    createdAt: f.timestamp().defaultNow(),
    updatedAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
);

// Forward-only short-lived staged migration previews (stores encrypted clm-migration-v1 ciphertext only, never transferKey)
export const migration_previews = table(
  {
    previewUid: f.text().min(8).max(64).unique(),
    createdByUserId: f.integer(),
    congregationName: f.text().min(1).max(120),
    exportedAt: f.text().min(1).max(40),
    bundleJson: f.text({ multiline: true }),
    expiresAt: f.timestamp(),
    consumedAt: f.timestamp().optional(),
    createdAt: f.timestamp().defaultNow(),
  },
  {
    access: { read: "admin", create: false, update: false, delete: false },
  },
)
  .index(["createdByUserId", "createdAt"])
  .index(["expiresAt"]);

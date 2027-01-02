import { randomBytes, randomUUID } from "node:crypto";
import { mutation } from "spacepress";
import { HttpError } from "spacepress/server";
import { home_url } from "spacepress/server/wp";
import {
  decryptEnvelope,
  encryptEnvelope,
  generateOpaqueToken,
  readConfiguredKeys,
  readValidConfiguredKeys,
} from "./lib/crypto";
import {
  BRIDGE_PROTOCOL,
  BRIDGE_SECRET_PURPOSE,
  buildDutyKey,
  hashBridgePairingToken,
  isValidBridgeId,
  isValidPeerId,
  slugifyPeerId,
} from "./lib/hall-bridge";
import { hallBridgePushJob } from "./hall-bridge-push";
import {
  HALL_BRIDGE_WRITE_CHUNK_SIZE,
  applyBridgeBatchToDb,
  parseHallRotaLink,
  parsePairingPayload,
  pullChangesFromHost,
  runBridgeWriteWaves,
} from "./lib/hall-bridge-client";
import {
  MOBILE_PAIRING_TTL_MS,
  PAIRING_CONTRACT_VERSION,
  defaultPlanForParticipant,
  deriveInboxVersionToken,
  generateMobileToken,
  hashInboxVersionToken,
  hashMobileSecret,
  isValidIsoDate,
  parseMobileDateTimeMs,
} from "./lib/mobile-auth";
import {
  MIGRATION_UPSERT_CHUNK_SIZE,
  chunkUids,
  decryptAndValidateMigrationBundle,
  encryptMigrationBundle,
  hasMigrationUid,
  migrationUidKey,
  type MigrationBundleV1,
} from "./lib/migration-bundle";
import { buildMigrationBundleFromDb } from "./lib/migration-export";
import {
  applyMigrationExtendedModules,
  type ExtendedModuleApplyCounts,
} from "./lib/migration-extended";
import { renderQrDataUri } from "./lib/qr-svg";
import { OutboundHttpError, safeOutboundFetch } from "./lib/outbound-http";
import {
  listParticipantHistory,
  purgeParticipant,
  revokeAccessBeyondRole,
} from "./lib/participant-admin";
import { normalizeAndValidateTimezone } from "./lib/validation";
import { purgePushSubscriptions } from "./lib/web-push-fanout";

export interface SaveWorkspaceSettingsInput {
  congregationName: string;
  timezone: string;
  midweekMeetingDay: string;
  weekendMeetingDay: string;
  publicTalkLabel: string;
  privacyNoticeEnabled?: string;
  privacyNoticeText?: string;
  privacyNoticeButtonLabel?: string;
}

export const saveWorkspaceSettings = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: SaveWorkspaceSettingsInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");

    const congregationName = input.congregationName.trim();
    if (congregationName.length < 2 || congregationName.length > 120) {
      throw new HttpError(422, "invalid_input", "Enter a congregation name (2 to 120 characters).", "/congregationName");
    }

    const tz = normalizeAndValidateTimezone(input.timezone);
    if (!tz.ok) {
      throw new HttpError(422, "invalid_input", tz.message ?? "Invalid timezone.", "/timezone");
    }
    const timezone = tz.value ?? "Africa/Johannesburg";

    const midweekRaw = input.midweekMeetingDay.trim().toLowerCase();
    let midweekMeetingDay: "monday" | "tuesday" | "wednesday" | "thursday" | "friday" = "thursday";
    if (
      midweekRaw === "monday" ||
      midweekRaw === "tuesday" ||
      midweekRaw === "wednesday" ||
      midweekRaw === "thursday" ||
      midweekRaw === "friday"
    ) {
      midweekMeetingDay = midweekRaw;
    } else {
      throw new HttpError(422, "invalid_input", "Choose Monday through Friday for the midweek meeting.", "/midweekMeetingDay");
    }

    const weekendRaw = input.weekendMeetingDay.trim().toLowerCase();
    let weekendMeetingDay: "saturday" | "sunday" = "sunday";
    if (weekendRaw === "saturday" || weekendRaw === "sunday") {
      weekendMeetingDay = weekendRaw;
    } else {
      throw new HttpError(422, "invalid_input", "Choose Saturday or Sunday for the weekend meeting.", "/weekendMeetingDay");
    }

    const publicTalkLabel = input.publicTalkLabel.trim();
    if (publicTalkLabel.length < 1 || publicTalkLabel.length > 60) {
      throw new HttpError(422, "invalid_input", "Enter a public talk label up to 60 characters.", "/publicTalkLabel");
    }

    const noticeEnabledRaw = (input.privacyNoticeEnabled ?? "").trim().toLowerCase();
    const privacyNoticeEnabled =
      noticeEnabledRaw === "on" || noticeEnabledRaw === "true" || noticeEnabledRaw === "1";
    const privacyNoticeText = (input.privacyNoticeText ?? "").trim();
    if (privacyNoticeText.length > 6000) {
      throw new HttpError(422, "invalid_input", "Keep the privacy notice under 6000 characters.", "/privacyNoticeText");
    }
    if (privacyNoticeEnabled && privacyNoticeText === "") {
      throw new HttpError(422, "invalid_input", "Enter privacy notice text before enabling it.", "/privacyNoticeText");
    }

    const buttonLabel = (input.privacyNoticeButtonLabel ?? "").trim();
    const privacyNoticeButtonLabel = buttonLabel === "" ? "I have read and understand" : buttonLabel;
    if (privacyNoticeButtonLabel.length > 40) {
      throw new HttpError(422, "invalid_input", "Keep the acknowledgement button label under 40 characters.", "/privacyNoticeButtonLabel");
    }

    const nowIso = new Date().toISOString();
    const existingRows = await db.system.workspace_settings.list({
      where: { singletonKey: "default" },
      limit: 1,
    });
    const existing = existingRows[0];

    if (!existing) {
      await db.system.workspace_settings.create({
        singletonKey: "default",
        congregationName,
        timezone,
        midweekMeetingDay,
        weekendMeetingDay,
        publicTalkLabel,
        privacyNoticeEnabled,
        privacyNoticeRevision: 1,
        privacyNoticeText: privacyNoticeText === "" ? null : privacyNoticeText,
        privacyNoticeButtonLabel,
        updatedAt: nowIso,
      });
    } else {
      const oldText = (existing.privacyNoticeText ?? "").trim();
      const nextRevision =
        privacyNoticeText !== "" && privacyNoticeText !== oldText
          ? existing.privacyNoticeRevision + 1
          : existing.privacyNoticeRevision;
      await db.system.workspace_settings.update(existing.id, {
        congregationName,
        timezone,
        midweekMeetingDay,
        weekendMeetingDay,
        publicTalkLabel,
        privacyNoticeEnabled,
        privacyNoticeRevision: nextRevision,
        privacyNoticeText: privacyNoticeText === "" ? null : privacyNoticeText,
        privacyNoticeButtonLabel,
        updatedAt: nowIso,
      });
    }

    await db.system.audit_events.create({
      action: "workspace.settings_saved",
      targetType: "workspace_settings",
      actorUserId: user.id,
      outcome: "ok",
      summary: "Workspace meeting and privacy notice settings updated.",
      createdAt: nowIso,
    });

    return { ok: true, congregationName };
  },
);

export interface CreateParticipantInput {
  displayName: string;
  groupLabel?: string;
  roleKind: string;
}

type ParticipantRoleKind =
  | "publisher"
  | "group_overseer"
  | "ministerial_servant"
  | "elder"
  | "secretary"
  | "coordinator";

interface ParticipantDetails {
  displayName: string;
  groupLabel: string | null;
  roleKind: ParticipantRoleKind;
}

function validateParticipantDetails(input: CreateParticipantInput): ParticipantDetails {
  const displayName = input.displayName.trim();
  if (displayName.length < 2 || displayName.length > 120) {
    throw new HttpError(422, "invalid_input", "Enter a display name (2 to 120 characters).", "/displayName");
  }

  const groupLabel = (input.groupLabel ?? "").trim();
  if (groupLabel.length > 60) {
    throw new HttpError(422, "invalid_input", "Keep the group label under 60 characters.", "/groupLabel");
  }

  const roleRaw = input.roleKind.trim().toLowerCase();
  let roleKind: ParticipantRoleKind = "publisher";
  if (
    roleRaw === "publisher" ||
    roleRaw === "group_overseer" ||
    roleRaw === "ministerial_servant" ||
    roleRaw === "elder" ||
    roleRaw === "secretary" ||
    roleRaw === "coordinator"
  ) {
    roleKind = roleRaw;
  } else {
    throw new HttpError(422, "invalid_input", "Choose a valid congregation role.", "/roleKind");
  }

  return { displayName, groupLabel: groupLabel === "" ? null : groupLabel, roleKind };
}

export const createParticipant = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: CreateParticipantInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");

    const { displayName, groupLabel, roleKind } = validateParticipantDetails(input);

    const nowIso = new Date().toISOString();
    const created = await db.system.participants.create({
      participantUid: randomUUID() as string,
      displayName,
      groupLabel,
      roleKind,
      active: true,
      privacyNoticeRevisionAck: 0,
      createdAt: nowIso,
    });

    await db.system.audit_events.create({
      action: "participant.created",
      targetType: "participant",
      targetId: created.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Participant record added with role ${roleKind}.`,
      createdAt: nowIso,
    });

    return { ok: true, participantId: created.id, displayName };
  },
);

export interface UpdateParticipantInput {
  participantId: number;
  displayName: string;
  groupLabel?: string;
  roleKind: string;
}

export const updateParticipant = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: UpdateParticipantInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");

    const parsedId = Number(input.participantId);
    if (!Number.isInteger(parsedId) || parsedId < 1) {
      throw new HttpError(422, "invalid_input", "Invalid participant reference.");
    }
    const { displayName, groupLabel, roleKind } = validateParticipantDetails({
      displayName: input.displayName,
      groupLabel: input.groupLabel,
      roleKind: input.roleKind,
    });

    const row = await db.system.participants.get(parsedId);
    if (!row) {
      throw new HttpError(404, "not_found", "Participant not found.");
    }

    // Before the role is saved: if this fails, saving again still finds the change of role.
    let revokedDevices = 0;
    if (row.roleKind !== roleKind) {
      revokedDevices = await revokeAccessBeyondRole(db, row.id, roleKind);
    }
    await db.system.participants.update(row.id, { displayName, groupLabel, roleKind });

    await db.system.audit_events.create({
      action: "participant.updated",
      targetType: "participant",
      targetId: row.id,
      actorUserId: user.id,
      outcome: "ok",
      summary:
        row.roleKind === roleKind
          ? "Participant details updated."
          : `Participant role changed from ${row.roleKind} to ${roleKind}; ${revokedDevices} connected device(s) revoked.`,
      createdAt: new Date().toISOString(),
    });

    return { ok: true, participantId: row.id, displayName, revokedDevices };
  },
);

export interface DeleteParticipantInput {
  participantId: number;
  confirmDelete?: string;
}

export const deleteParticipant = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: DeleteParticipantInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");

    const parsedId = Number(input.participantId);
    if (!Number.isInteger(parsedId) || parsedId < 1) {
      throw new HttpError(422, "invalid_input", "Invalid participant reference.");
    }
    const confirmRaw = (input.confirmDelete ?? "").trim().toLowerCase();
    if (confirmRaw !== "on" && confirmRaw !== "true" && confirmRaw !== "1") {
      throw new HttpError(
        422,
        "confirmation_required",
        "Confirm that you want to delete this person permanently.",
        "/confirmDelete",
      );
    }

    const row = await db.system.participants.get(parsedId);
    if (!row) {
      throw new HttpError(404, "not_found", "Participant not found.");
    }

    const history = await listParticipantHistory(db, row.id, row.participantUid);
    if (history.length > 0) {
      throw new HttpError(
        409,
        "participant_has_history",
        `This person can't be deleted while they are on these records: ${history.join(", ")}. Pause them instead, or remove them from those records first.`,
      );
    }

    // Paused first, so their phone can't add anything while their records are deleted.
    await db.system.participants.update(row.id, { active: false });
    await purgeParticipant(db, row.id, row.participantUid);

    await db.system.audit_events.create({
      action: "participant.deleted",
      targetType: "participant",
      targetId: row.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: "Participant and their personal records deleted.",
      createdAt: new Date().toISOString(),
    });

    return { ok: true, participantId: row.id };
  },
);

export interface ToggleParticipantInput {
  participantId: number;
  active: string;
}

export const toggleParticipantActive = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: ToggleParticipantInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");

    const parsedId = Number(input.participantId);
    if (!Number.isInteger(parsedId) || parsedId < 1) {
      throw new HttpError(422, "invalid_input", "Invalid participant reference.");
    }

    const row = await db.system.participants.get(parsedId);
    if (!row) {
      throw new HttpError(404, "not_found", "Participant not found.");
    }

    const nextActive = input.active === "true" || input.active === "1";
    await db.system.participants.update(row.id, { active: nextActive });
    if (!nextActive) {
      await purgePushSubscriptions(db, { participantId: row.id });
    }

    await db.system.audit_events.create({
      action: "participant.status_changed",
      targetType: "participant",
      targetId: row.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: nextActive ? "Participant marked active." : "Participant paused.",
      createdAt: new Date().toISOString(),
    });

    return { ok: true, participantId: row.id, active: nextActive };
  },
);

export interface CreateMeetingWeekInput {
  weekDate: string;
  bibleReading?: string;
  meetingDate: string;
  weekendDate: string;
  seedDefaults?: string;
}

export const createMeetingWeek = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: CreateMeetingWeekInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");

    const weekDate = input.weekDate.trim();
    if (weekDate.length < 2 || weekDate.length > 60) {
      throw new HttpError(422, "invalid_input", "Enter a week heading such as JANUARY 10.", "/weekDate");
    }

    const meetingDate = input.meetingDate.trim();
    const weekendDate = input.weekendDate.trim();
    if (!isValidIsoDate(meetingDate)) {
      throw new HttpError(422, "invalid_input", "Enter a valid midweek date (YYYY-MM-DD).", "/meetingDate");
    }
    if (!isValidIsoDate(weekendDate)) {
      throw new HttpError(422, "invalid_input", "Enter a valid weekend date (YYYY-MM-DD).", "/weekendDate");
    }

    const bibleReading = (input.bibleReading ?? "").trim();
    if (bibleReading.length > 120) {
      throw new HttpError(422, "invalid_input", "Keep the Bible reading under 120 characters.");
    }

    const nowIso = new Date().toISOString();
    const rowVersion = randomBytes(16).toString("hex") as string;
    const week = await db.system.meeting_weeks.create({
      weekUid: randomUUID() as string,
      weekDate,
      bibleReading: bibleReading === "" ? null : bibleReading,
      meetingDate,
      weekendDate,
      scheduleMonth: meetingDate.slice(0, 7),
      cancelled: false,
      circuitVisit: false,
      rescheduled: false,
      archived: false,
      rowVersion,
      createdAt: nowIso,
    });

    const seedRaw = (input.seedDefaults ?? "").trim().toLowerCase();
    const shouldSeed = seedRaw === "on" || seedRaw === "true" || seedRaw === "1";
    if (shouldSeed) {
      const defaults: {
        section: "treasures" | "ministry" | "living" | "weekend";
        partNumber: number;
        title: string;
        duration: number | null;
        partType: string;
        requiresAssistant: boolean;
      }[] = [
        { section: "treasures", partNumber: 0, title: "Chairman", duration: null, partType: "chairman", requiresAssistant: false },
        { section: "treasures", partNumber: 1, title: "Opening Comments", duration: 1, partType: "openingComments", requiresAssistant: false },
        { section: "treasures", partNumber: 2, title: "Treasures From God's Word", duration: 10, partType: "talk", requiresAssistant: false },
        { section: "treasures", partNumber: 3, title: "Spiritual Gems", duration: 10, partType: "gems", requiresAssistant: false },
        { section: "treasures", partNumber: 4, title: "Bible Reading", duration: 4, partType: "bibleReading", requiresAssistant: false },
        { section: "living", partNumber: 8, title: "Congregation Bible Study", duration: 30, partType: "bibleStudy", requiresAssistant: true },
        { section: "weekend", partNumber: 20, title: "Public Talk Chairman", duration: null, partType: "weekendChairman", requiresAssistant: false },
      ];
      const partCreates: Promise<unknown>[] = [];
      for (let i = 0; i < defaults.length; i += 1) {
        const d = defaults[i];
        if (d) {
          partCreates.push(
            db.system.meeting_parts.create({
              partUid: randomUUID() as string,
              weekId: week.id,
              section: d.section,
              partNumber: d.partNumber,
              title: d.title,
              duration: d.duration,
              partType: d.partType,
              requiresAssistant: d.requiresAssistant,
              createdAt: nowIso,
            }),
          );
        }
      }
      await Promise.all(partCreates);
    }

    await db.system.audit_events.create({
      action: "schedule.week_created",
      targetType: "meeting_week",
      targetId: week.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Meeting week scheduled for ${meetingDate}.`,
      createdAt: nowIso,
    });

    return { ok: true, weekId: week.id, weekDate };
  },
);

export interface AddMeetingPartInput {
  weekId: number;
  section: string;
  partNumber?: number;
  title: string;
  duration?: number;
  requiresAssistant?: string;
}

export const addMeetingPart = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: AddMeetingPartInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");

    const weekId = Number(input.weekId);
    if (!Number.isInteger(weekId) || weekId < 1) {
      throw new HttpError(422, "invalid_input", "Invalid week reference.");
    }
    const week = await db.system.meeting_weeks.get(weekId);
    if (!week) throw new HttpError(404, "not_found", "Meeting week not found.");

    const secRaw = input.section.trim().toLowerCase();
    let section: "treasures" | "ministry" | "living" | "weekend" = "treasures";
    if (secRaw === "treasures" || secRaw === "ministry" || secRaw === "living" || secRaw === "weekend") {
      section = secRaw;
    } else {
      throw new HttpError(422, "invalid_input", "Choose treasures, ministry, living, or weekend.");
    }

    const title = input.title.trim();
    if (title.length < 1 || title.length > 160) {
      throw new HttpError(422, "invalid_input", "Enter a part title (1 to 160 characters).");
    }

    const partNumber = input.partNumber !== undefined && Number.isFinite(Number(input.partNumber))
      ? Math.max(0, Math.floor(Number(input.partNumber)))
      : 0;
    const durationNum = input.duration !== undefined && String(input.duration).trim() !== ""
      ? Number(input.duration)
      : NaN;
    const duration = Number.isFinite(durationNum) && durationNum > 0 ? Math.floor(durationNum) : null;
    const reqRaw = (input.requiresAssistant ?? "").trim().toLowerCase();
    const requiresAssistant = reqRaw === "on" || reqRaw === "true" || reqRaw === "1";

    const part = await db.system.meeting_parts.create({
      partUid: randomUUID() as string,
      weekId: week.id,
      section,
      partNumber,
      title,
      duration,
      partType: "standard",
      requiresAssistant,
      createdAt: new Date().toISOString(),
    });

    await db.system.meeting_weeks.update(week.id, {
      rowVersion: randomBytes(16).toString("hex") as string,
    });

    return { ok: true, partId: part.id };
  },
);

export interface AssignMeetingPartInput {
  partId: number;
  assignedParticipantId?: string;
  assistantParticipantId?: string;
}

export const assignMeetingPart = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: AssignMeetingPartInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");

    const partId = Number(input.partId);
    if (!Number.isInteger(partId) || partId < 1) {
      throw new HttpError(422, "invalid_input", "Invalid part reference.");
    }
    const part = await db.system.meeting_parts.get(partId);
    if (!part) throw new HttpError(404, "not_found", "Meeting part not found.");

    const assignedRaw = (input.assignedParticipantId ?? "").trim();
    const assignedCandidate = assignedRaw !== "" ? Number(assignedRaw) : null;
    const assignedCandidateValid =
      assignedCandidate !== null && Number.isInteger(assignedCandidate) && assignedCandidate >= 1;

    const assistantRaw = (input.assistantParticipantId ?? "").trim();
    const assistantCandidate = assistantRaw !== "" ? Number(assistantRaw) : null;
    const assistantCandidateValid =
      assistantCandidate !== null && Number.isInteger(assistantCandidate) && assistantCandidate >= 1;

    const [week, assignedParticipant, assistantParticipant] = await Promise.all([
      db.system.meeting_weeks.get(part.weekId),
      assignedCandidateValid && assignedCandidate !== null
        ? db.system.participants.get(assignedCandidate)
        : Promise.resolve(null),
      assistantCandidateValid && assistantCandidate !== null
        ? db.system.participants.get(assistantCandidate)
        : Promise.resolve(null),
    ]);

    if (!week) throw new HttpError(404, "not_found", "Meeting week not found.");

    let assignedId: number | null = null;
    if (assignedRaw !== "") {
      if (!assignedCandidateValid) {
        throw new HttpError(422, "invalid_input", "Invalid assigned participant.");
      }
      if (!assignedParticipant || !assignedParticipant.active) {
        throw new HttpError(404, "not_found", "Assigned participant not found or inactive.");
      }
      assignedId = assignedParticipant.id;
    }

    let assistantId: number | null = null;
    if (assistantRaw !== "") {
      if (!assistantCandidateValid) {
        throw new HttpError(422, "invalid_input", "Invalid assistant participant.");
      }
      if (!assistantParticipant || !assistantParticipant.active) {
        throw new HttpError(404, "not_found", "Assistant participant not found or inactive.");
      }
      assistantId = assistantParticipant.id;
    }
    if (assistantId !== null && !part.requiresAssistant && part.assistantParticipantId === null) {
      throw new HttpError(422, "invalid_input", "This part does not take an assistant.");
    }

    const previousAssigned = part.assignedParticipantId;
    await db.system.meeting_parts.update(part.id, {
      assignedParticipantId: assignedId,
      assistantParticipantId: assistantId,
    });

    const nowIso = new Date().toISOString();
    const occurrenceDate = part.section === "weekend" ? week.weekendDate : week.meetingDate;

    const followUpWrites: Promise<unknown>[] = [
      db.system.meeting_weeks.update(week.id, {
        rowVersion: randomBytes(16).toString("hex") as string,
      }),
    ];

    if (assignedId !== null && assignedId !== previousAssigned) {
      followUpWrites.push(
        db.system.mobile_notifications.create({
          notificationUid: randomUUID() as string,
          participantId: assignedId,
          kind: "assignment_assigned",
          category: part.section === "weekend" ? "weekend_part" : "midweek_part",
          title: "New assignment",
          body: `${part.title} on ${occurrenceDate}.`,
          targetTab: "assignments",
          occurrenceDate,
          createdAt: nowIso,
        }),
      );
    }

    if (previousAssigned !== null && previousAssigned !== assignedId) {
      followUpWrites.push(
        db.system.mobile_notifications.create({
          notificationUid: randomUUID() as string,
          participantId: previousAssigned,
          kind: "assignment_removed",
          category: part.section === "weekend" ? "weekend_part" : "midweek_part",
          title: "Assignment removed",
          body: `You are no longer assigned to ${part.title} on ${occurrenceDate}.`,
          targetTab: "assignments",
          occurrenceDate,
          createdAt: nowIso,
        }),
      );
    }

    followUpWrites.push(
      db.system.audit_events.create({
        action: "schedule.part_assigned",
        targetType: "meeting_part",
        targetId: part.id,
        actorUserId: user.id,
        outcome: "ok",
        summary: `Meeting part assignment updated for ${occurrenceDate}.`,
        createdAt: nowIso,
      }),
    );

    await Promise.all(followUpWrites);

    return { ok: true, partId: part.id };
  },
);

export interface CreatePairingCodeInput {
  participantId: number;
  clientType: string;
}

export const createMobilePairingCode = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: CreatePairingCodeInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");

    const keys = readValidConfiguredKeys();
    if (!keys) {
      throw new HttpError(503, "mobile_unavailable", "Configure CLM_DATA_KEY and CLM_TOKEN_KEY first.");
    }

    const participantId = Number(input.participantId);
    if (!Number.isInteger(participantId) || participantId < 1) {
      throw new HttpError(422, "invalid_input", "Choose a person to pair.");
    }
    const participant = await db.system.participants.get(participantId);
    if (!participant || !participant.active) {
      throw new HttpError(404, "not_found", "Selected person was not found or is inactive.");
    }

    const clientRaw = input.clientType.trim().toLowerCase();
    const clientType: "android" | "web" = clientRaw === "web" ? "web" : "android";

    const plan = defaultPlanForParticipant(participant.roleKind, clientType);
    const pairingCode = generateMobileToken();
    const tokenHash = hashMobileSecret("mobile.pairing", pairingCode, keys.tokenKey);
    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + MOBILE_PAIRING_TTL_MS).toISOString();

    const grant = await db.system.mobile_pairing_grants.create({
      grantUid: randomUUID() as string,
      participantId: participant.id,
      mode: plan.mode,
      clientType,
      scopesJson: JSON.stringify(plan.scopes),
      tokenHash,
      createdByUserId: user.id,
      expiresAt: expiresIso,
      createdAt: nowIso,
    });

    await db.system.audit_events.create({
      action: "mobile.pairing_created",
      targetType: "mobile_pairing_grant",
      targetId: grant.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `One-time ${clientType} ${plan.mode} pairing code issued.`,
      createdAt: nowIso,
    });

    const serverUrl = `${String(home_url("")).replace(/\/+$/, "")}/clm-mobile/v1`;
    const qrPayload = JSON.stringify({
      version: PAIRING_CONTRACT_VERSION,
      server: serverUrl,
      pairingCode,
      mode: plan.mode,
      clientType,
    });

    const qrDataUri = clientType === "android" ? renderQrDataUri(qrPayload, 280) : "";

    return {
      ok: true,
      grantUid: grant.grantUid,
      pairingCode,
      mode: plan.mode,
      clientType,
      participantName: participant.displayName,
      serverUrl,
      qrPayload,
      qrDataUri,
      expiresAt: expiresIso,
    };
  },
);

export interface RevokeGrantInput {
  grantId: number;
}

export const revokePairingCode = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, { grantId }: RevokeGrantInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const parsedId = Number(grantId);
    if (!Number.isInteger(parsedId) || parsedId < 1) {
      throw new HttpError(422, "invalid_input", "Invalid pairing grant reference.");
    }
    const grant = await db.system.mobile_pairing_grants.get(parsedId);
    if (!grant) throw new HttpError(404, "not_found", "Pairing code not found.");
    if (!grant.revokedAt && !grant.consumedAt) {
      await db.system.mobile_pairing_grants.update(grant.id, {
        revokedAt: new Date().toISOString(),
      });
      await db.system.audit_events.create({
        action: "mobile.pairing_revoked",
        targetType: "mobile_pairing_grant",
        targetId: grant.id,
        actorUserId: user.id,
        outcome: "ok",
        summary: "Waiting pairing code revoked.",
        createdAt: new Date().toISOString(),
      });
    }
    return { ok: true, grantId: grant.id };
  },
);

export interface RevokeDeviceInput {
  deviceId: number;
}

export const revokeMobileDevice = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, { deviceId }: RevokeDeviceInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const parsedId = Number(deviceId);
    if (!Number.isInteger(parsedId) || parsedId < 1) {
      throw new HttpError(422, "invalid_input", "Invalid device reference.");
    }
    const device = await db.system.mobile_devices.get(parsedId);
    if (!device) throw new HttpError(404, "not_found", "Device not found.");
    if (!device.revokedAt) {
      await db.system.mobile_devices.update(device.id, {
        revokedAt: new Date().toISOString(),
      });
      await db.system.audit_events.create({
        action: "mobile.device_revoked",
        targetType: "mobile_device",
        targetId: device.id,
        actorUserId: user.id,
        outcome: "ok",
        summary: "Connected mobile device disconnected by administrator.",
        createdAt: new Date().toISOString(),
      });
    }
    await purgePushSubscriptions(db, { deviceUid: device.deviceUid });
    return { ok: true, deviceId: device.id };
  },
);

export interface PreviewMigrationBundleInput {
  bundleJson: string;
  transferKey: string;
}

export const MIGRATION_PREVIEW_TTL_MS = 15 * 60 * 1000;

export interface ApplyMigrationBundleInput {
  bundleJson?: string;
  previewUid?: string;
  transferKey: string;
  confirmImport?: string;
}

function lookupRowIdByUid(index: Record<string, number>, targetUid: string): number | null {
  const key = migrationUidKey(targetUid);
  if (!Object.hasOwn(index, key)) {
    return null;
  }
  const rowId = index[key];
  return typeof rowId === "number" ? rowId : null;
}

function lookupRoleKindByUid(index: Record<string, string>, targetUid: string): string | null {
  const key = migrationUidKey(targetUid);
  if (!Object.hasOwn(index, key)) {
    return null;
  }
  const roleKind = index[key];
  return typeof roleKind === "string" ? roleKind : null;
}

function decodeBundleOrThrow(bundleJson: string, transferKey: string): MigrationBundleV1 {
  try {
    return decryptAndValidateMigrationBundle(bundleJson, transferKey);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid encrypted migration bundle.";
    throw new HttpError(422, "invalid_bundle", msg);
  }
}

export const previewMigrationBundle = mutation(
  { access: "admin", rateLimit: "20/min" },
  async ({ db, user }, input: PreviewMigrationBundleInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");

    const keys = readConfiguredKeys();
    if (!keys.tokenKey || !keys.dataKey || !keys.keysDistinct) {
      throw new HttpError(
        503,
        "keys_unavailable",
        "Configure distinct CLM_DATA_KEY and CLM_TOKEN_KEY variables first.",
      );
    }

    const bundle = decodeBundleOrThrow(input.bundleJson, input.transferKey);

    const bundleParticipantUids: string[] = [];
    for (let i = 0; i < bundle.participants.length; i += 1) {
      const p = bundle.participants[i];
      if (p) bundleParticipantUids.push(p.participantUid);
    }
    const bundleWeekUids: string[] = [];
    for (let i = 0; i < bundle.meetingWeeks.length; i += 1) {
      const w = bundle.meetingWeeks[i];
      if (w) bundleWeekUids.push(w.weekUid);
    }
    const bundlePartUids: string[] = [];
    for (let i = 0; i < bundle.meetingParts.length; i += 1) {
      const pt = bundle.meetingParts[i];
      if (pt) bundlePartUids.push(pt.partUid);
    }
    const bundleDeviceUids: string[] = [];
    for (let i = 0; i < bundle.mobileDevices.length; i += 1) {
      const d = bundle.mobileDevices[i];
      if (d) bundleDeviceUids.push(d.deviceUid);
    }

    const participantChunks = chunkUids(bundleParticipantUids);
    const weekChunks = chunkUids(bundleWeekUids);
    const partChunks = chunkUids(bundlePartUids);
    const deviceChunks = chunkUids(bundleDeviceUids);

    const participantQueries = participantChunks.map((chunk) =>
      db.system.participants.list({
        where: { participantUid: { in: chunk } },
        limit: chunk.length,
        columns: { participantUid: true },
      }),
    );
    const weekQueries = weekChunks.map((chunk) =>
      db.system.meeting_weeks.list({
        where: { weekUid: { in: chunk } },
        limit: chunk.length,
        columns: { weekUid: true },
      }),
    );
    const partQueries = partChunks.map((chunk) =>
      db.system.meeting_parts.list({
        where: { partUid: { in: chunk } },
        limit: chunk.length,
        columns: { partUid: true },
      }),
    );
    const deviceQueries = deviceChunks.map((chunk) =>
      db.system.mobile_devices.list({
        where: { deviceUid: { in: chunk } },
        limit: chunk.length,
        columns: { deviceUid: true, revokedAt: true },
      }),
    );

    const [participantRowSets, weekRowSets, partRowSets, deviceRowSets] = await Promise.all([
      Promise.all(participantQueries),
      Promise.all(weekQueries),
      Promise.all(partQueries),
      Promise.all(deviceQueries),
    ]);

    const peopleUids: Record<string, true> = {};
    for (let c = 0; c < participantRowSets.length; c += 1) {
      const rows = participantRowSets[c];
      if (!rows) continue;
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        if (r) peopleUids[migrationUidKey(r.participantUid)] = true;
      }
    }

    const weekUids: Record<string, true> = {};
    for (let c = 0; c < weekRowSets.length; c += 1) {
      const rows = weekRowSets[c];
      if (!rows) continue;
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        if (r) weekUids[migrationUidKey(r.weekUid)] = true;
      }
    }

    const partUids: Record<string, true> = {};
    for (let c = 0; c < partRowSets.length; c += 1) {
      const rows = partRowSets[c];
      if (!rows) continue;
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        if (r) partUids[migrationUidKey(r.partUid)] = true;
      }
    }

    const activeDeviceUids: Record<string, true> = {};
    const revokedDeviceUids: Record<string, true> = {};
    for (let c = 0; c < deviceRowSets.length; c += 1) {
      const rows = deviceRowSets[c];
      if (!rows) continue;
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        if (!r) continue;
        if (typeof r.revokedAt === "string" && r.revokedAt !== "") {
          revokedDeviceUids[migrationUidKey(r.deviceUid)] = true;
        } else {
          activeDeviceUids[migrationUidKey(r.deviceUid)] = true;
        }
      }
    }

    let participantsToCreate = 0;
    let participantsToUpdate = 0;
    for (let i = 0; i < bundle.participants.length; i += 1) {
      const p = bundle.participants[i];
      if (!p) continue;
      if (hasMigrationUid(peopleUids, p.participantUid)) {
        participantsToUpdate += 1;
      } else {
        participantsToCreate += 1;
      }
    }

    let weeksToCreate = 0;
    let weeksToUpdate = 0;
    for (let i = 0; i < bundle.meetingWeeks.length; i += 1) {
      const w = bundle.meetingWeeks[i];
      if (!w) continue;
      if (hasMigrationUid(weekUids, w.weekUid)) {
        weeksToUpdate += 1;
      } else {
        weeksToCreate += 1;
      }
    }

    let partsToCreate = 0;
    let partsToUpdate = 0;
    for (let i = 0; i < bundle.meetingParts.length; i += 1) {
      const pt = bundle.meetingParts[i];
      if (!pt) continue;
      if (hasMigrationUid(partUids, pt.partUid)) {
        partsToUpdate += 1;
      } else {
        partsToCreate += 1;
      }
    }

    let devicesToCreate = 0;
    let devicesToUpdate = 0;
    let devicesSkippedRevoked = 0;
    let adminDevicesToCreate = 0;
    let adminDevicesToUpdate = 0;
    for (let i = 0; i < bundle.mobileDevices.length; i += 1) {
      const d = bundle.mobileDevices[i];
      if (!d) continue;
      if (hasMigrationUid(revokedDeviceUids, d.deviceUid)) {
        devicesSkippedRevoked += 1;
      } else if (hasMigrationUid(activeDeviceUids, d.deviceUid)) {
        devicesToUpdate += 1;
        if (d.mode === "admin") {
          adminDevicesToUpdate += 1;
        }
      } else {
        devicesToCreate += 1;
        if (d.mode === "admin") {
          adminDevicesToCreate += 1;
        }
      }
    }

    const ext = bundle.extended;
    const extendedCounts = ext
      ? {
          fieldServiceReports: ext.fieldServiceReports.length,
          meetingAttendance: ext.meetingAttendance.length,
          notices: ext.notices.length,
          specialEvents: ext.specialEvents.length,
          publicTalks: ext.publicTalks.length,
          territories: ext.territories.length,
          fieldServiceArrangements: ext.fieldServiceArrangements.length,
          groupVisits: ext.groupVisits.length,
        }
      : null;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const previewUid = `mprev_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
    const previewExpiresAt = new Date(nowMs + MIGRATION_PREVIEW_TTL_MS).toISOString();

    await db.system.migration_previews.create({
      previewUid,
      createdByUserId: user.id,
      congregationName: bundle.sourceSite.congregationName,
      exportedAt: bundle.exportedAt,
      bundleJson: input.bundleJson.trim(),
      expiresAt: previewExpiresAt,
      createdAt: nowIso,
    });

    return {
      ok: true,
      previewUid,
      previewExpiresAt,
      congregationName: bundle.sourceSite.congregationName,
      exportedAt: bundle.exportedAt,
      participantsToCreate,
      participantsToUpdate,
      weeksToCreate,
      weeksToUpdate,
      partsToCreate,
      partsToUpdate,
      devicesToCreate,
      devicesToUpdate,
      devicesSkippedRevoked,
      adminDevicesToCreate,
      adminDevicesToUpdate,
      deferredModules: bundle.deferredModules,
      extendedCounts,
    };
  },
);

export { MIGRATION_UPSERT_CHUNK_SIZE };

interface MigrationCreatedRowRef {
  kind: "participant" | "week" | "none";
  uid: string;
  rowId: number;
}

async function runInBoundedChunks(
  tasks: (() => Promise<MigrationCreatedRowRef>)[],
  chunkSize: number,
): Promise<MigrationCreatedRowRef[]> {
  const results: MigrationCreatedRowRef[] = [];
  const step = chunkSize > 0 ? chunkSize : 1;
  for (let i = 0; i < tasks.length; i += step) {
    const end = i + step < tasks.length ? i + step : tasks.length;
    const batch: Promise<MigrationCreatedRowRef>[] = [];
    for (let j = i; j < end; j += 1) {
      const task = tasks[j];
      if (task) {
        batch.push(task());
      }
    }
    const chunkResults = await Promise.all(batch);
    for (let k = 0; k < chunkResults.length; k += 1) {
      const item = chunkResults[k];
      if (item) {
        results.push(item);
      }
    }
  }
  return results;
}

export const applyMigrationBundle = mutation(
  { access: "admin", rateLimit: "10/min" },
  async ({ db, user }, input: ApplyMigrationBundleInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");

    const confirmRaw = (input.confirmImport ?? "").trim().toLowerCase();
    if (confirmRaw !== "on" && confirmRaw !== "true" && confirmRaw !== "1") {
      throw new HttpError(
        422,
        "confirmation_required",
        "Check the confirmation box after reviewing the dry-run summary before importing.",
      );
    }

    const keys = readConfiguredKeys();
    const tokenKey = keys.tokenKey;
    if (!tokenKey || !keys.dataKey || !keys.keysDistinct) {
      throw new HttpError(
        503,
        "keys_unavailable",
        "Configure distinct CLM_DATA_KEY and CLM_TOKEN_KEY variables first.",
      );
    }

    const directBundleJson = (input.bundleJson ?? "").trim();
    const previewUid = (input.previewUid ?? "").trim();
    let resolvedBundleJson = directBundleJson;
    let stagedPreviewRowId: number | null = null;

    if (resolvedBundleJson === "") {
      if (previewUid === "") {
        throw new HttpError(
          422,
          "invalid_bundle",
          "Run preview first or paste an encrypted migration bundle JSON.",
          "/bundleJson",
        );
      }

      const previewRows = await db.system.migration_previews.list({
        where: { previewUid },
        limit: 1,
      });
      const staged = previewRows[0];
      if (!staged || staged.createdByUserId !== user.id) {
        throw new HttpError(
          422,
          "preview_unavailable",
          "The staged preview could not be found for your account. Run preview again or paste an encrypted bundle JSON.",
          "/bundleJson",
        );
      }
      if (typeof staged.consumedAt === "string" && staged.consumedAt !== "") {
        throw new HttpError(
          422,
          "preview_consumed",
          "This staged preview has already been imported. Run preview again or paste an encrypted bundle JSON.",
          "/bundleJson",
        );
      }
      const expiresMs = parseMobileDateTimeMs(staged.expiresAt);
      if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
        throw new HttpError(
          422,
          "preview_expired",
          "The staged preview expired after 15 minutes. Run preview again or paste an encrypted bundle JSON.",
          "/bundleJson",
        );
      }

      resolvedBundleJson = staged.bundleJson;
      stagedPreviewRowId = staged.id;
    }

    const bundle = decodeBundleOrThrow(resolvedBundleJson, input.transferKey);

    const nowIso = new Date().toISOString();

    const seenParticipantUids: Record<string, true> = {};
    const bundleParticipantUids: string[] = [];
    const addParticipantUid = (uid: string | null) => {
      if (!uid) return;
      const key = migrationUidKey(uid);
      if (!Object.hasOwn(seenParticipantUids, key)) {
        seenParticipantUids[key] = true;
        bundleParticipantUids.push(uid);
      }
    };
    for (let i = 0; i < bundle.participants.length; i += 1) {
      const p = bundle.participants[i];
      if (p) addParticipantUid(p.participantUid);
    }
    const seenWeekUids: Record<string, true> = {};
    const bundleWeekUids: string[] = [];
    const addWeekUid = (uid: string | null) => {
      if (!uid) return;
      const key = migrationUidKey(uid);
      if (!Object.hasOwn(seenWeekUids, key)) {
        seenWeekUids[key] = true;
        bundleWeekUids.push(uid);
      }
    };
    for (let i = 0; i < bundle.meetingWeeks.length; i += 1) {
      const w = bundle.meetingWeeks[i];
      if (w) addWeekUid(w.weekUid);
    }
    const bundlePartUids: string[] = [];
    for (let i = 0; i < bundle.meetingParts.length; i += 1) {
      const pt = bundle.meetingParts[i];
      if (!pt) continue;
      bundlePartUids.push(pt.partUid);
      addWeekUid(pt.weekUid);
      addParticipantUid(pt.assignedParticipantUid);
      addParticipantUid(pt.assistantParticipantUid);
    }
    const bundleDeviceUids: string[] = [];
    for (let i = 0; i < bundle.mobileDevices.length; i += 1) {
      const d = bundle.mobileDevices[i];
      if (!d) continue;
      bundleDeviceUids.push(d.deviceUid);
      addParticipantUid(d.participantUid);
    }
    const extForUids = bundle.extended;
    if (extForUids) {
      for (let i = 0; i < extForUids.fieldServiceReports.length; i += 1) {
        const r = extForUids.fieldServiceReports[i];
        if (!r) continue;
        addParticipantUid(r.participantUid);
        addParticipantUid(r.submittedByParticipantUid);
      }
      for (let i = 0; i < extForUids.notices.length; i += 1) {
        const n = extForUids.notices[i];
        if (n) addParticipantUid(n.authorParticipantUid);
      }
      for (let i = 0; i < extForUids.publicTalks.length; i += 1) {
        const t = extForUids.publicTalks[i];
        if (!t) continue;
        addParticipantUid(t.chairmanParticipantUid);
        addParticipantUid(t.watchtowerReaderParticipantUid);
        addParticipantUid(t.hospitalityHostParticipantUid);
      }
      for (let i = 0; i < extForUids.territories.length; i += 1) {
        const tr = extForUids.territories[i];
        if (tr) addParticipantUid(tr.assigneeParticipantUid);
      }
      for (let i = 0; i < extForUids.groupVisits.length; i += 1) {
        const g = extForUids.groupVisits[i];
        if (g) addParticipantUid(g.overseerParticipantUid);
      }
    }

    const participantChunks = chunkUids(bundleParticipantUids);
    const weekChunks = chunkUids(bundleWeekUids);
    const partChunks = chunkUids(bundlePartUids);
    const deviceChunks = chunkUids(bundleDeviceUids);

    const participantQueries = participantChunks.map((chunk) =>
      db.system.participants.list({
        where: { participantUid: { in: chunk } },
        limit: chunk.length,
        columns: { id: true, participantUid: true, roleKind: true },
      }),
    );
    const weekQueries = weekChunks.map((chunk) =>
      db.system.meeting_weeks.list({
        where: { weekUid: { in: chunk } },
        limit: chunk.length,
        columns: { id: true, weekUid: true },
      }),
    );
    const partQueries = partChunks.map((chunk) =>
      db.system.meeting_parts.list({
        where: { partUid: { in: chunk } },
        limit: chunk.length,
        columns: { id: true, partUid: true },
      }),
    );
    const deviceQueries = deviceChunks.map((chunk) =>
      db.system.mobile_devices.list({
        where: { deviceUid: { in: chunk } },
        limit: chunk.length,
        columns: { id: true, deviceUid: true, revokedAt: true },
      }),
    );

    const [settingsRows, participantRowSets, weekRowSets, partRowSets, deviceRowSets] =
      await Promise.all([
        db.system.workspace_settings.list({
          where: { singletonKey: "default" },
          limit: 1,
        }),
        Promise.all(participantQueries),
        Promise.all(weekQueries),
        Promise.all(partQueries),
        Promise.all(deviceQueries),
      ]);

    const peopleMap: Record<string, number> = {};
    const participantRoleByUid: Record<string, string> = {};
    for (let c = 0; c < participantRowSets.length; c += 1) {
      const rows = participantRowSets[c];
      if (!rows) continue;
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        if (r) {
          const key = migrationUidKey(r.participantUid);
          if (!Object.hasOwn(peopleMap, key)) {
            peopleMap[key] = r.id;
          }
          if (!Object.hasOwn(participantRoleByUid, key)) {
            participantRoleByUid[key] = r.roleKind;
          }
        }
      }
    }

    const weekMap: Record<string, number> = {};
    for (let c = 0; c < weekRowSets.length; c += 1) {
      const rows = weekRowSets[c];
      if (!rows) continue;
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        if (r) {
          const key = migrationUidKey(r.weekUid);
          if (!Object.hasOwn(weekMap, key)) {
            weekMap[key] = r.id;
          }
        }
      }
    }

    const partMap: Record<string, number> = {};
    for (let c = 0; c < partRowSets.length; c += 1) {
      const rows = partRowSets[c];
      if (!rows) continue;
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        if (r) {
          const key = migrationUidKey(r.partUid);
          if (!Object.hasOwn(partMap, key)) {
            partMap[key] = r.id;
          }
        }
      }
    }

    const deviceMap: Record<string, number> = {};
    const revokedDeviceUids: Record<string, true> = {};
    for (let c = 0; c < deviceRowSets.length; c += 1) {
      const rows = deviceRowSets[c];
      if (!rows) continue;
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        if (r) {
          const key = migrationUidKey(r.deviceUid);
          if (!Object.hasOwn(deviceMap, key)) {
            deviceMap[key] = r.id;
          }
          if (typeof r.revokedAt === "string" && r.revokedAt !== "") {
            revokedDeviceUids[key] = true;
          }
        }
      }
    }

    const phase1Tasks: (() => Promise<MigrationCreatedRowRef>)[] = [];

    const existingSettings = settingsRows[0];
    if (!existingSettings) {
      phase1Tasks.push(async () => {
        await db.system.workspace_settings.create({
          singletonKey: "default",
          congregationName: bundle.sourceSite.congregationName,
          timezone: bundle.sourceSite.timezone,
          midweekMeetingDay: bundle.sourceSite.midweekMeetingDay,
          weekendMeetingDay: bundle.sourceSite.weekendMeetingDay,
          publicTalkLabel: bundle.sourceSite.publicTalkLabel,
          privacyNoticeEnabled: bundle.sourceSite.privacyNoticeEnabled,
          privacyNoticeRevision: bundle.sourceSite.privacyNoticeRevision,
          privacyNoticeText: bundle.sourceSite.privacyNoticeText,
          privacyNoticeButtonLabel: bundle.sourceSite.privacyNoticeButtonLabel,
          updatedAt: nowIso,
        });
        return { kind: "none", uid: "", rowId: 0 };
      });
    } else {
      const existingSettingsId = existingSettings.id;
      phase1Tasks.push(async () => {
        await db.system.workspace_settings.update(existingSettingsId, {
          congregationName: bundle.sourceSite.congregationName,
          timezone: bundle.sourceSite.timezone,
          midweekMeetingDay: bundle.sourceSite.midweekMeetingDay,
          weekendMeetingDay: bundle.sourceSite.weekendMeetingDay,
          publicTalkLabel: bundle.sourceSite.publicTalkLabel,
          privacyNoticeEnabled: bundle.sourceSite.privacyNoticeEnabled,
          privacyNoticeRevision: bundle.sourceSite.privacyNoticeRevision,
          privacyNoticeText: bundle.sourceSite.privacyNoticeText,
          privacyNoticeButtonLabel: bundle.sourceSite.privacyNoticeButtonLabel,
          updatedAt: nowIso,
        });
        return { kind: "none", uid: "", rowId: 0 };
      });
    }

    let participantsCreated = 0;
    let participantsUpdated = 0;
    for (let i = 0; i < bundle.participants.length; i += 1) {
      const p = bundle.participants[i];
      if (!p) continue;
      const existingId = lookupRowIdByUid(peopleMap, p.participantUid);
      participantRoleByUid[migrationUidKey(p.participantUid)] = p.roleKind;
      if (existingId !== null) {
        participantsUpdated += 1;
        phase1Tasks.push(async () => {
          await db.system.participants.update(existingId, {
            displayName: p.displayName,
            groupLabel: p.groupLabel,
            roleKind: p.roleKind,
            active: p.active,
            privacyNoticeRevisionAck: p.privacyNoticeRevisionAck,
          });
          return { kind: "none", uid: "", rowId: 0 };
        });
      } else {
        participantsCreated += 1;
        phase1Tasks.push(async () => {
          const created = await db.system.participants.create({
            participantUid: p.participantUid,
            displayName: p.displayName,
            groupLabel: p.groupLabel,
            roleKind: p.roleKind,
            active: p.active,
            privacyNoticeRevisionAck: p.privacyNoticeRevisionAck,
            createdAt: nowIso,
          });
          return { kind: "participant", uid: p.participantUid, rowId: created.id };
        });
      }
    }

    let weeksCreated = 0;
    let weeksUpdated = 0;
    for (let i = 0; i < bundle.meetingWeeks.length; i += 1) {
      const w = bundle.meetingWeeks[i];
      if (!w) continue;
      const existingId = lookupRowIdByUid(weekMap, w.weekUid);
      if (existingId !== null) {
        weeksUpdated += 1;
        phase1Tasks.push(async () => {
          await db.system.meeting_weeks.update(existingId, {
            weekDate: w.weekDate,
            bibleReading: w.bibleReading,
            meetingDate: w.meetingDate,
            weekendDate: w.weekendDate,
            scheduleMonth: w.scheduleMonth,
            cancelled: w.cancelled,
            circuitVisit: w.circuitVisit,
            rescheduled: w.rescheduled,
            archived: w.archived,
            rowVersion: w.rowVersion,
          });
          return { kind: "none", uid: "", rowId: 0 };
        });
      } else {
        weeksCreated += 1;
        phase1Tasks.push(async () => {
          const created = await db.system.meeting_weeks.create({
            weekUid: w.weekUid,
            weekDate: w.weekDate,
            bibleReading: w.bibleReading,
            meetingDate: w.meetingDate,
            weekendDate: w.weekendDate,
            scheduleMonth: w.scheduleMonth,
            cancelled: w.cancelled,
            circuitVisit: w.circuitVisit,
            rescheduled: w.rescheduled,
            archived: w.archived,
            rowVersion: w.rowVersion,
            createdAt: nowIso,
          });
          return { kind: "week", uid: w.weekUid, rowId: created.id };
        });
      }
    }

    const phase1Results = await runInBoundedChunks(phase1Tasks, MIGRATION_UPSERT_CHUNK_SIZE);
    for (let i = 0; i < phase1Results.length; i += 1) {
      const ref = phase1Results[i];
      if (!ref) continue;
      if (ref.kind === "participant") {
        peopleMap[migrationUidKey(ref.uid)] = ref.rowId;
      } else if (ref.kind === "week") {
        weekMap[migrationUidKey(ref.uid)] = ref.rowId;
      }
    }

    const phase2Tasks: (() => Promise<MigrationCreatedRowRef>)[] = [];

    let partsCreated = 0;
    let partsUpdated = 0;
    for (let i = 0; i < bundle.meetingParts.length; i += 1) {
      const pt = bundle.meetingParts[i];
      if (!pt) continue;
      const weekId = lookupRowIdByUid(weekMap, pt.weekUid);
      if (weekId === null) {
        throw new HttpError(422, "invalid_bundle", "Meeting part week reference could not be resolved.");
      }
      const assignedId =
        pt.assignedParticipantUid !== null
          ? lookupRowIdByUid(peopleMap, pt.assignedParticipantUid)
          : null;
      const assistantId =
        pt.assistantParticipantUid !== null
          ? lookupRowIdByUid(peopleMap, pt.assistantParticipantUid)
          : null;
      const existingId = lookupRowIdByUid(partMap, pt.partUid);
      if (existingId !== null) {
        partsUpdated += 1;
        phase2Tasks.push(async () => {
          await db.system.meeting_parts.update(existingId, {
            weekId,
            section: pt.section,
            partNumber: pt.partNumber,
            title: pt.title,
            duration: pt.duration,
            partType: pt.partType,
            requiresAssistant: pt.requiresAssistant,
            assignedParticipantId: assignedId,
            assistantParticipantId: assistantId,
          });
          return { kind: "none", uid: "", rowId: 0 };
        });
      } else {
        partsCreated += 1;
        phase2Tasks.push(async () => {
          await db.system.meeting_parts.create({
            partUid: pt.partUid,
            weekId,
            section: pt.section,
            partNumber: pt.partNumber,
            title: pt.title,
            duration: pt.duration,
            partType: pt.partType,
            requiresAssistant: pt.requiresAssistant,
            assignedParticipantId: assignedId,
            assistantParticipantId: assistantId,
            createdAt: nowIso,
          });
          return { kind: "none", uid: "", rowId: 0 };
        });
      }
    }

    let devicesCreated = 0;
    let devicesUpdated = 0;
    let devicesSkippedRevoked = 0;
    for (let i = 0; i < bundle.mobileDevices.length; i += 1) {
      const d = bundle.mobileDevices[i];
      if (!d) continue;
      const participantId = lookupRowIdByUid(peopleMap, d.participantUid);
      if (participantId === null) {
        throw new HttpError(422, "invalid_bundle", "Mobile device participant reference could not be resolved.");
      }
      const resolvedRoleKind = lookupRoleKindByUid(participantRoleByUid, d.participantUid);
      if (resolvedRoleKind === null) {
        throw new HttpError(422, "invalid_bundle", "Mobile device participant reference could not be resolved.");
      }
      const allowedPlan = defaultPlanForParticipant(resolvedRoleKind, d.platform);
      if (d.mode !== allowedPlan.mode) {
        throw new HttpError(
          422,
          "invalid_bundle",
          "Mobile device mode is not permitted for the linked participant role.",
        );
      }
      for (let s = 0; s < d.scopes.length; s += 1) {
        const scope = d.scopes[s];
        if (!scope || !allowedPlan.scopes.includes(scope)) {
          throw new HttpError(
            422,
            "invalid_bundle",
            "Mobile device scopes exceed what is permitted for the linked participant role.",
          );
        }
      }
      const existingId = lookupRowIdByUid(deviceMap, d.deviceUid);
      if (existingId !== null) {
        if (hasMigrationUid(revokedDeviceUids, d.deviceUid)) {
          devicesSkippedRevoked += 1;
          continue;
        }
        const inboxVersionTokenHash =
          d.inboxVersionTokenHash !== null
            ? d.inboxVersionTokenHash
            : hashInboxVersionToken(deriveInboxVersionToken(d.deviceUid, tokenKey), tokenKey);
        const scopesJson = JSON.stringify(d.scopes);
        devicesUpdated += 1;
        phase2Tasks.push(async () => {
          await db.system.mobile_devices.update(existingId, {
            participantId,
            mode: d.mode,
            platform: d.platform,
            deviceName: d.deviceName,
            appVersion: d.appVersion,
            publicKeySpkiB64: d.publicKeySpkiB64,
            scopesJson,
            accessTokenHash: d.accessTokenHash,
            accessExpiresAt: d.accessExpiresAt,
            refreshTokenHash: d.refreshTokenHash,
            refreshExpiresAt: d.refreshExpiresAt,
            previousRefreshTokenHash: null,
            inboxVersionTokenHash,
            lastSeenAt: d.lastSeenAt,
          });
          return { kind: "none", uid: "", rowId: 0 };
        });
      } else {
        const inboxVersionTokenHash =
          d.inboxVersionTokenHash !== null
            ? d.inboxVersionTokenHash
            : hashInboxVersionToken(deriveInboxVersionToken(d.deviceUid, tokenKey), tokenKey);
        const scopesJson = JSON.stringify(d.scopes);
        devicesCreated += 1;
        phase2Tasks.push(async () => {
          await db.system.mobile_devices.create({
            deviceUid: d.deviceUid,
            participantId,
            mode: d.mode,
            platform: d.platform,
            deviceName: d.deviceName,
            appVersion: d.appVersion,
            publicKeySpkiB64: d.publicKeySpkiB64,
            scopesJson,
            accessTokenHash: d.accessTokenHash,
            accessExpiresAt: d.accessExpiresAt,
            refreshTokenHash: d.refreshTokenHash,
            refreshExpiresAt: d.refreshExpiresAt,
            inboxVersionTokenHash,
            lastSeenAt: d.lastSeenAt,
            createdAt: nowIso,
          });
          return { kind: "none", uid: "", rowId: 0 };
        });
      }
    }

    await runInBoundedChunks(phase2Tasks, MIGRATION_UPSERT_CHUNK_SIZE);

    let extendedApplied: ExtendedModuleApplyCounts | null = null;
    if (bundle.extended) {
      extendedApplied = await applyMigrationExtendedModules(
        db.system,
        bundle.extended,
        peopleMap,
        nowIso,
      );
    }

    await db.system.audit_events.create({
      action: "workspace.migration_imported",
      targetType: "workspace",
      actorUserId: user.id,
      outcome: "ok",
      summary: "Imported encrypted migration bundle (counts only, no PII).",
      createdAt: nowIso,
    });

    if (stagedPreviewRowId !== null) {
      await db.system.migration_previews.update(stagedPreviewRowId, {
        consumedAt: nowIso,
      });
    }

    return {
      ok: true,
      congregationName: bundle.sourceSite.congregationName,
      participantsCreated,
      participantsUpdated,
      weeksCreated,
      weeksUpdated,
      partsCreated,
      partsUpdated,
      devicesCreated,
      devicesUpdated,
      devicesSkippedRevoked,
      deferredModules: bundle.deferredModules,
      extendedApplied,
    };
  },
);

// ---------------------------------------------------------------------------
// Shared Kingdom Hall Bridge (clm-hall-bridge/v1) workspace mutations
// ---------------------------------------------------------------------------

export interface CreateHallBridgePairingInput {
  hallName: string;
  hostPeerId: string;
  hallUid?: string;
}

export const createHallBridgePairingCode = mutation(
  { access: "admin", rateLimit: "20/min" },
  async ({ db, user }, input: CreateHallBridgePairingInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const keys = readConfiguredKeys();
    const tokenKey = keys.tokenKey;
    if (!tokenKey || !keys.dataKey || !keys.keysDistinct) {
      throw new HttpError(
        503,
        "keys_unavailable",
        "Set distinct CLM_DATA_KEY and CLM_TOKEN_KEY before pairing a hall.",
      );
    }

    const hallName = input.hallName.trim();
    const hostPeerId = input.hostPeerId.trim().toLowerCase();
    const rawHallUid = (input.hallUid ?? "").trim();
    const hallUid = rawHallUid !== "" ? rawHallUid : `hall_${hostPeerId}`;

    if (hallName.length < 2 || hallName.length > 120) {
      throw new HttpError(422, "invalid_input", "Enter a Kingdom Hall name (2 to 120 characters).", "/hallName");
    }
    if (!isValidPeerId(hostPeerId)) {
      throw new HttpError(
        422,
        "invalid_input",
        "Peer ID must be lowercase letters, numbers, hyphens, or underscores (2–63 chars).",
        "/hostPeerId",
      );
    }
    if (!isValidBridgeId(hallUid)) {
      throw new HttpError(422, "invalid_input", "Invalid hall ID format.", "/hallUid");
    }

    const rawToken = generateOpaqueToken();
    const tokenHash = hashBridgePairingToken(rawToken, tokenKey);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

    await db.system.hall_bridge_pairing_tokens.create({
      tokenHash,
      hallUid,
      hallName,
      hostPeerId,
      createdByUserId: user.id,
      expiresAt,
    });

    await db.system.audit_events.create({
      action: "hall_bridge.pairing_created",
      targetType: "hall_bridge",
      actorUserId: user.id,
      outcome: "ok",
      summary: `Created 15-minute pairing token for ${hallName}.`,
      createdAt: new Date().toISOString(),
    });

    const baseUrl = home_url("/clm-hall-bridge/v1").replace(/\/+$/, "");
    const pairingPayload = JSON.stringify({
      protocol: BRIDGE_PROTOCOL,
      hostBaseUrl: baseUrl,
      hostPeerId,
      hallUid,
      hallName,
      token: rawToken,
    });

    return {
      ok: true,
      hallUid,
      hallName,
      hostPeerId,
      baseUrl,
      token: rawToken,
      pairingPayload,
      expiresAt,
    };
  },
);

export interface RevokeHallBridgePeerInput {
  peerId: string;
}

export const revokeHallBridgePeer = mutation(
  { access: "admin", rateLimit: "20/min" },
  async ({ db, user }, input: RevokeHallBridgePeerInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const peerId = input.peerId.trim();
    if (!isValidPeerId(peerId)) {
      throw new HttpError(422, "invalid_input", "Invalid peer ID.");
    }

    const rows = await db.system.hall_bridge_peers.list({
      where: { peerId },
      limit: 1,
    });
    const row = rows[0];
    if (!row) {
      throw new HttpError(404, "not_found", "Hall bridge peer not found.");
    }

    if (!row.revokedAt) {
      await db.system.hall_bridge_peers.update(row.id, {
        revokedAt: new Date().toISOString(),
      });
    }

    await db.system.audit_events.create({
      action: "hall_bridge.peer_revoked",
      targetType: "hall_bridge",
      actorUserId: user.id,
      outcome: "ok",
      summary: `Disconnected hall bridge peer ${peerId}.`,
      createdAt: new Date().toISOString(),
    });

    return { ok: true, peerId };
  },
);

export interface AssignHallDutyLocalGroupInput {
  dutyKey: string;
  hallUid?: string;
  localGroupLabel: string;
}

export const assignHallDutyLocalGroup = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: AssignHallDutyLocalGroupInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const dutyKey = input.dutyKey.trim();
    const hallUid = typeof input.hallUid === "string" ? input.hallUid.trim() : "";
    const label = input.localGroupLabel.trim();
    if (dutyKey.length < 10 || dutyKey.length > 32) {
      throw new HttpError(422, "invalid_input", "Invalid duty key.");
    }
    if (label.length > 60) {
      throw new HttpError(422, "invalid_input", "Keep the group label under 60 characters.");
    }

    const rows =
      hallUid !== ""
        ? await db.system.hall_bridge_duties.list({
            where: { hallUid, dutyKey },
            limit: 1,
          })
        : await db.system.hall_bridge_duties.list({
            where: { dutyKey },
            limit: 1,
          });
    const row = rows[0];
    if (!row) {
      throw new HttpError(404, "not_found", "Hall duty row not found.");
    }

    await db.system.hall_bridge_duties.update(row.id, {
      localGroupLabel: label === "" ? null : label,
    });

    return { ok: true, dutyKey, localGroupLabel: label === "" ? null : label };
  },
);

export interface ReassignHallBridgeHolderInput {
  resourceKind: string;
  bridgeId: string;
  newHolderPeerId: string;
}

export const reassignHallBridgeHolder = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: ReassignHallBridgeHolderInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const resourceKind = input.resourceKind.trim();
    const bridgeId = input.bridgeId.trim();
    const newHolderPeerId = input.newHolderPeerId.trim().toLowerCase();

    if (!isValidBridgeId(bridgeId) || !isValidPeerId(newHolderPeerId)) {
      throw new HttpError(422, "invalid_input", "Valid bridge ID and target peer ID are required.");
    }

    const nowIso = new Date().toISOString();

    if (resourceKind === "card") {
      const rows = await db.system.hall_bridge_cards.list({
        where: { bridgeCardId: bridgeId },
        limit: 1,
      });
      const row = rows[0];
      if (!row) {
        throw new HttpError(404, "not_found", "Shared maintenance card not found.");
      }
      await db.system.hall_bridge_cards.update(row.id, {
        defaultHolderPeerId: newHolderPeerId,
        rowVersion: row.rowVersion + 1,
        updatedAtIso: nowIso,
      });
      await db.system.audit_events.create({
        action: "hall_bridge.holder_reassigned",
        targetType: "hall_bridge_card",
        targetId: row.id,
        actorUserId: user.id,
        outcome: "ok",
        summary: `Reassigned card ${row.code} to ${newHolderPeerId}.`,
        createdAt: nowIso,
      });
      try {
        await hallBridgePushJob.enqueue(
          { hallUid: row.hallUid, bridgeCardId: row.bridgeCardId },
          { key: `card:${row.bridgeCardId}` },
        );
      } catch {
        // Periodic sync cron remains the fallback if enqueue fails.
      }
      return {
        ok: true,
        resourceKind: "card",
        bridgeId,
        holderPeerId: newHolderPeerId,
        rowVersion: row.rowVersion + 1,
      };
    }

    if (resourceKind === "assignment") {
      const rows = await db.system.hall_bridge_assignments.list({
        where: { bridgeAssignmentId: bridgeId },
        limit: 1,
      });
      const row = rows[0];
      if (!row) {
        throw new HttpError(404, "not_found", "Shared maintenance assignment not found.");
      }
      const previousHolder = row.holderPeerId !== newHolderPeerId ? row.holderPeerId : row.previousHolderPeerId;
      await db.system.hall_bridge_assignments.update(row.id, {
        holderPeerId: newHolderPeerId,
        previousHolderPeerId: previousHolder,
        rowVersion: row.rowVersion + 1,
        updatedAtIso: nowIso,
      });
      await db.system.audit_events.create({
        action: "hall_bridge.holder_reassigned",
        targetType: "hall_bridge_assignment",
        targetId: row.id,
        actorUserId: user.id,
        outcome: "ok",
        summary: `Reassigned occurrence ${row.code} (${row.scheduledMonth}) to ${newHolderPeerId}.`,
        createdAt: nowIso,
      });
      try {
        await hallBridgePushJob.enqueue(
          { hallUid: row.hallUid, bridgeAssignmentId: row.bridgeAssignmentId },
          { key: `asg:${row.bridgeAssignmentId}` },
        );
      } catch {
        // Periodic sync cron remains the fallback if enqueue fails.
      }
      return {
        ok: true,
        resourceKind: "assignment",
        bridgeId,
        holderPeerId: newHolderPeerId,
        rowVersion: row.rowVersion + 1,
      };
    }

    throw new HttpError(422, "invalid_input", "resourceKind must be 'card' or 'assignment'.");
  },
);

async function fetchOutboundOrThrow(
  url: string,
  body: string,
  invalidUrlMessage: string,
  invalidUrlPointer: string,
  failureCode: string,
  failureMessage: string,
): Promise<Response> {
  try {
    return await safeOutboundFetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body,
    });
  } catch (err) {
    if (err instanceof OutboundHttpError && err.code === "invalid_url") {
      throw new HttpError(422, "invalid_input", invalidUrlMessage, invalidUrlPointer);
    }
    throw new HttpError(502, failureCode, failureMessage);
  }
}

export interface JoinHallBridgeInput {
  pairingPayload: string;
  partnerPeerId: string;
  partnerName: string;
}

export const joinHallBridge = mutation(
  { access: "admin", rateLimit: "10/min" },
  async ({ db, user }, input: JoinHallBridgeInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const keys = readConfiguredKeys();
    const dataKey = keys.dataKey;
    if (!dataKey || !keys.tokenKey || !keys.keysDistinct) {
      throw new HttpError(
        503,
        "keys_unavailable",
        "Set distinct CLM_DATA_KEY and CLM_TOKEN_KEY before joining a hall.",
      );
    }

    const parsed = parsePairingPayload(input.pairingPayload);
    if (!parsed) {
      throw new HttpError(
        422,
        "invalid_input",
        "Paste the complete https:// pairing JSON provided by the Hall Host.",
        "/pairingPayload",
      );
    }

    const partnerPeerId = input.partnerPeerId.trim().toLowerCase();
    const partnerName = input.partnerName.trim();
    if (!isValidPeerId(partnerPeerId) || partnerName.length < 2 || partnerName.length > 120) {
      throw new HttpError(
        422,
        "invalid_input",
        "Enter a valid lowercase peer ID and congregation display name.",
      );
    }

    const partnerBaseUrl = home_url("/clm-hall-bridge/v1").replace(/\/+$/, "");
    const response = await fetchOutboundOrThrow(
      `${parsed.hostBaseUrl}/pair/complete`,
      JSON.stringify({
        token: parsed.token,
        partnerPeerId,
        partnerName,
        partnerPlatform: "spacefast",
        partnerBaseUrl,
      }),
      "Paste the complete https:// pairing JSON provided by the Hall Host.",
      "/pairingPayload",
      "bridge_pair_failed",
      "Could not reach the Hall Host over a valid public HTTPS connection.",
    );

    if (!response.ok) {
      throw new HttpError(
        502,
        "bridge_pair_failed",
        `Hall Host rejected pairing (HTTP ${response.status}). Request a fresh pairing code.`,
      );
    }

    const bodyRaw: unknown = await response.json();
    if (typeof bodyRaw !== "object" || bodyRaw === null || Array.isArray(bodyRaw)) {
      throw new HttpError(502, "bridge_pair_failed", "Hall Host returned invalid JSON.");
    }
    const body = bodyRaw as Record<string, unknown>;
    const bridgeSecret = typeof body.bridgeSecret === "string" ? body.bridgeSecret.trim() : "";
    if (bridgeSecret.length < 20) {
      throw new HttpError(502, "bridge_pair_failed", "Hall Host did not return a valid shared secret.");
    }

    const secretEncrypted = encryptEnvelope(
      bridgeSecret,
      { purpose: BRIDGE_SECRET_PURPOSE, recordId: parsed.hostPeerId },
      dataKey,
    );

    const existingRows = await db.system.hall_bridge_peers.list({
      where: { peerId: parsed.hostPeerId },
      limit: 1,
    });
    const existing = existingRows[0];
    const hostPlatform = parsed.hostBaseUrl.includes("/wp-json/") ? "wordpress" : "spacefast";
    if (existing) {
      await db.system.hall_bridge_peers.update(existing.id, {
        hallUid: parsed.hallUid,
        hallName: parsed.hallName,
        displayName: parsed.hallName,
        role: "host",
        platform: hostPlatform,
        baseUrl: parsed.hostBaseUrl,
        secretEncrypted,
        revokedAt: null,
      });
    } else {
      await db.system.hall_bridge_peers.create({
        peerId: parsed.hostPeerId,
        hallUid: parsed.hallUid,
        hallName: parsed.hallName,
        displayName: parsed.hallName,
        role: "host",
        platform: hostPlatform,
        baseUrl: parsed.hostBaseUrl,
        secretEncrypted,
      });
    }

    await db.system.audit_events.create({
      action: "hall_bridge.joined",
      targetType: "hall_bridge",
      actorUserId: user.id,
      outcome: "ok",
      summary: `Joined shared hall ${parsed.hallName} (host: ${parsed.hostPeerId}).`,
      createdAt: new Date().toISOString(),
    });

    return {
      ok: true,
      hostPeerId: parsed.hostPeerId,
      hallUid: parsed.hallUid,
      hallName: parsed.hallName,
    };
  },
);

export interface SyncHallBridgeNowInput {
  hostPeerId: string;
}

export const syncHallBridgeNow = mutation(
  { access: "admin", rateLimit: "20/min" },
  async ({ db, user }, input: SyncHallBridgeNowInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const keys = readConfiguredKeys();
    const dataKey = keys.dataKey;
    if (!dataKey || !keys.tokenKey || !keys.keysDistinct) {
      throw new HttpError(503, "keys_unavailable", "Bridge keys are not configured.");
    }

    const hostPeerId = input.hostPeerId.trim().toLowerCase();
    if (!isValidPeerId(hostPeerId)) {
      throw new HttpError(422, "invalid_input", "Invalid host peer ID.");
    }

    const [peerRows, settingsRows] = await Promise.all([
      db.system.hall_bridge_peers.list({ where: { peerId: hostPeerId }, limit: 1 }),
      db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    ]);
    const peer = peerRows[0];
    if (!peer || peer.revokedAt || peer.role !== "host") {
      throw new HttpError(404, "not_found", "Active host peer not found.");
    }
    const settings = settingsRows[0];
    const localPeerId = settings ? slugifyPeerId(settings.congregationName) : "partner-cong";

    const result = await pullChangesFromHost(db.system, peer, dataKey, localPeerId, decryptEnvelope);
    return {
      ok: true,
      hostPeerId,
      applied: result.applied,
      skipped: result.skipped,
      watermark: result.watermark,
    };
  },
);

export interface SyncHallRotaLinkInput {
  rotaLinkUrl: string;
  rotaKey?: string;
}

export const syncHallRotaLink = mutation(
  { access: "admin", rateLimit: "20/min" },
  async ({ db, user }, input: SyncHallRotaLinkInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const parsed = parseHallRotaLink(input.rotaLinkUrl, input.rotaKey);
    if (!parsed) {
      throw new HttpError(
        422,
        "invalid_input",
        "Paste a valid https://.../clm/hall-rota/#k=<key> view-only link from WordPress.",
        "/rotaLinkUrl",
      );
    }

    const response = await fetchOutboundOrThrow(
      parsed.endpointUrl,
      JSON.stringify({ key: parsed.key }),
      "Paste a valid https://.../clm/hall-rota/#k=<key> view-only link from WordPress.",
      "/rotaLinkUrl",
      "rota_link_failed",
      "Could not reach the view-only rota link over a valid public HTTPS connection.",
    );
    if (!response.ok) {
      throw new HttpError(
        502,
        "rota_link_failed",
        `Could not read the view-only rota link (HTTP ${response.status}).`,
      );
    }

    const dataRaw: unknown = await response.json();
    if (typeof dataRaw !== "object" || dataRaw === null || Array.isArray(dataRaw)) {
      throw new HttpError(502, "rota_link_failed", "The view-only rota link returned invalid JSON.");
    }
    const data = dataRaw as Record<string, unknown>;
    const hostCongName = typeof data.congregation === "string" ? data.congregation : "host";
    const hallUid = `hall_${slugifyPeerId(hostCongName)}`;
    const weeksInput: unknown[] = Array.isArray(data.weeks) ? (data.weeks as unknown[]) : [];
    const nowIso = new Date().toISOString();

    const dutiesBatch: unknown[] = [];
    const seenWeeks: Record<string, true> = {};
    const activeDutyKeys: Record<string, true> = {};
    for (let i = 0; i < weeksInput.length; i += 1) {
      const w = weeksInput[i];
      if (typeof w !== "object" || w === null || Array.isArray(w)) continue;
      const week = w as Record<string, unknown>;
      const weekStart = typeof week.weekStart === "string" ? week.weekStart.trim() : "";
      if (weekStart === "") continue;
      seenWeeks[weekStart] = true;
      const cleaningName = typeof week.cleaning === "string" ? week.cleaning.trim() : "";
      if (cleaningName !== "") {
        activeDutyKeys[buildDutyKey(weekStart, "cleaning")] = true;
        dutiesBatch.push({
          weekStart,
          duty: "cleaning",
          holderPeerId: slugifyPeerId(cleaningName),
          rowVersion: 1,
          updatedAt: nowIso,
        });
      }
      const gardeningName = typeof week.gardening === "string" ? week.gardening.trim() : "";
      if (gardeningName !== "") {
        activeDutyKeys[buildDutyKey(weekStart, "gardening")] = true;
        dutiesBatch.push({
          weekStart,
          duty: "gardening",
          holderPeerId: slugifyPeerId(gardeningName),
          rowVersion: 1,
          updatedAt: nowIso,
        });
      }
    }

    const appliedResult = await applyBridgeBatchToDb(db.system, hallUid, { hallDuties: dutiesBatch });

    const existingDuties = await db.system.hall_bridge_duties.list({
      where: { hallUid },
      limit: 300,
    });
    const purgeIds: number[] = [];
    for (let i = 0; i < existingDuties.length; i += 1) {
      const row = existingDuties[i];
      if (!row) continue;
      if (Object.hasOwn(seenWeeks, row.weekStart) && !Object.hasOwn(activeDutyKeys, row.dutyKey)) {
        purgeIds.push(row.id);
      }
    }
    const purgeTasks: (() => Promise<unknown>)[] = [];
    for (let i = 0; i < purgeIds.length; i += 1) {
      const dutyId = purgeIds[i];
      if (dutyId !== undefined) {
        purgeTasks.push(() => db.system.hall_bridge_duties.purge(dutyId));
      }
    }
    await runBridgeWriteWaves(purgeTasks, HALL_BRIDGE_WRITE_CHUNK_SIZE);
    const removed = purgeIds.length;

    await db.system.audit_events.create({
      action: "hall_bridge.rota_link_synced",
      targetType: "hall_bridge",
      actorUserId: user.id,
      outcome: "ok",
      summary: `Synced ${appliedResult.applied} cleaning/gardening duties (removed ${removed}) from legacy WP view-only link.`,
      createdAt: nowIso,
    });

    return {
      ok: true,
      congregation: hostCongName,
      applied: appliedResult.applied,
      skipped: appliedResult.skipped,
      removed,
    };
  },
);

export interface ExportMigrationBundleInput {
  transferKey?: string;
}

export interface ExportMigrationBundleResult {
  ok: true;
  exportedAt: string;
  envelopeJson: string;
  transferKey: string;
  generatedKey: boolean;
  counts: {
    participants: number;
    meetingWeeks: number;
    meetingParts: number;
    mobileDevices: number;
    skippedRevokedDevices: number;
  };
  deferredModules: { module: string; count: number }[];
}

export const exportMigrationBundle = mutation(
  { access: "admin", rateLimit: "10/min" },
  async ({ db, user }, input: ExportMigrationBundleInput): Promise<ExportMigrationBundleResult> => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const rawKeyInput = typeof input.transferKey === "string" ? input.transferKey.trim() : "";
    const generatedHex = randomBytes(32).toString("hex") as string;
    const transferKey = rawKeyInput !== "" ? rawKeyInput : generatedHex;
    const generatedKey = rawKeyInput === "";

    const { bundle, counts } = await buildMigrationBundleFromDb(db.system);
    let envelopeJson = "";
    try {
      envelopeJson = encryptMigrationBundle(bundle, transferKey);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not encrypt migration bundle.";
      throw new HttpError(400, "invalid_request", message);
    }

    await db.system.audit_events.create({
      action: "migration.bundle_exported",
      targetType: "congregation",
      actorUserId: user.id,
      outcome: "ok",
      summary: `Exported clm-migration-v1 backup (${counts.participants} participants, ${counts.meetingWeeks} weeks, ${counts.meetingParts} parts, ${counts.mobileDevices} active devices; skipped ${counts.skippedRevokedDevices} revoked).`,
      createdAt: new Date().toISOString(),
    });

    return {
      ok: true,
      exportedAt: bundle.exportedAt,
      envelopeJson,
      transferKey,
      generatedKey,
      counts,
      deferredModules: bundle.deferredModules,
    };
  },
);

export const createOrRotateHallRotaLink = mutation(
  { access: "admin", rateLimit: "20/min" },
  async ({ db, user }) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");

    const keys = readValidConfiguredKeys();
    if (!keys) {
      throw new HttpError(
        503,
        "keys_unavailable",
        "Configure distinct CLM_DATA_KEY and CLM_TOKEN_KEY variables first.",
      );
    }

    const rawKey = randomBytes(32).toString("base64url") as string;
    const tokenHash = hashMobileSecret("hall_rota.link", rawKey, keys.tokenKey);
    const nowIso = new Date().toISOString();

    const existingRows = await db.system.hall_rota_links.list({
      where: { singletonKey: "default" },
      limit: 1,
    });
    const existing = existingRows[0];
    let recordId = 0;

    if (existing) {
      await db.system.hall_rota_links.update(existing.id, {
        tokenHash,
        createdByUserId: user.id,
        updatedAt: nowIso,
      });
      recordId = existing.id;
    } else {
      const created = await db.system.hall_rota_links.create({
        singletonKey: "default",
        tokenHash,
        createdByUserId: user.id,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      recordId = created.id;
    }

    await db.system.audit_events.create({
      action: existing ? "hall_rota_link.rotated" : "hall_rota_link.created",
      targetType: "hall_rota_link",
      targetId: recordId,
      actorUserId: user.id,
      outcome: "ok",
      summary: existing
        ? "View-only hall rota link rotated; previous key invalidated."
        : "View-only hall rota link created.",
      createdAt: nowIso,
    });

    const baseUrl = String(home_url("")).replace(/\/+$/, "");
    const endpointUrl = `${baseUrl}/clm-mobile/v1/hall-rota`;
    const rotaUrl = `${baseUrl}/clm/hall-rota/#k=${rawKey}`;

    return {
      ok: true,
      rotated: Boolean(existing),
      key: rawKey,
      rotaUrl,
      endpointUrl,
      updatedAt: nowIso,
    };
  },
);

export const disableHallRotaLink = mutation(
  { access: "admin", rateLimit: "20/min" },
  async ({ db, user }) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");

    const existingRows = await db.system.hall_rota_links.list({
      where: { singletonKey: "default" },
      limit: 1,
    });
    const existing = existingRows[0];
    if (!existing) {
      return { ok: true, disabled: false };
    }

    await db.system.hall_rota_links.purge(existing.id);

    await db.system.audit_events.create({
      action: "hall_rota_link.disabled",
      targetType: "hall_rota_link",
      targetId: existing.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: "View-only hall rota link disabled.",
      createdAt: new Date().toISOString(),
    });

    return { ok: true, disabled: true };
  },
);

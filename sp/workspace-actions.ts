import { randomBytes, randomUUID } from "node:crypto";
import { mutation } from "spacepress";
import { HttpError } from "spacepress/server";
import { home_url } from "spacepress/server/wp";
import { readConfiguredKeys } from "./lib/crypto";
import {
  MOBILE_PAIRING_TTL_MS,
  PAIRING_CONTRACT_VERSION,
  defaultPlanForParticipant,
  generateMobileToken,
  hashMobileSecret,
  isValidIsoDate,
} from "./lib/mobile-auth";
import { renderQrDataUri } from "./lib/qr-svg";
import { normalizeAndValidateTimezone } from "./lib/validation";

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
      throw new HttpError(422, "invalid_input", "Choose Monday through Friday for the midweek meeting.");
    }

    const weekendRaw = input.weekendMeetingDay.trim().toLowerCase();
    let weekendMeetingDay: "saturday" | "sunday" = "sunday";
    if (weekendRaw === "saturday" || weekendRaw === "sunday") {
      weekendMeetingDay = weekendRaw;
    } else {
      throw new HttpError(422, "invalid_input", "Choose Saturday or Sunday for the weekend meeting.");
    }

    const publicTalkLabel = input.publicTalkLabel.trim();
    if (publicTalkLabel.length < 1 || publicTalkLabel.length > 60) {
      throw new HttpError(422, "invalid_input", "Enter a public talk label up to 60 characters.");
    }

    const noticeEnabledRaw = (input.privacyNoticeEnabled ?? "").trim().toLowerCase();
    const privacyNoticeEnabled =
      noticeEnabledRaw === "on" || noticeEnabledRaw === "true" || noticeEnabledRaw === "1";
    const privacyNoticeText = (input.privacyNoticeText ?? "").trim();
    if (privacyNoticeText.length > 6000) {
      throw new HttpError(422, "invalid_input", "Keep the privacy notice under 6000 characters.");
    }
    if (privacyNoticeEnabled && privacyNoticeText === "") {
      throw new HttpError(422, "invalid_input", "Enter privacy notice text before enabling it.");
    }

    const buttonLabel = (input.privacyNoticeButtonLabel ?? "").trim();
    const privacyNoticeButtonLabel = buttonLabel === "" ? "I have read and understand" : buttonLabel;
    if (privacyNoticeButtonLabel.length > 40) {
      throw new HttpError(422, "invalid_input", "Keep the acknowledgement button label under 40 characters.");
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

export const createParticipant = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: CreateParticipantInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");

    const displayName = input.displayName.trim();
    if (displayName.length < 2 || displayName.length > 120) {
      throw new HttpError(422, "invalid_input", "Enter a display name (2 to 120 characters).", "/displayName");
    }

    const groupLabel = (input.groupLabel ?? "").trim();
    if (groupLabel.length > 60) {
      throw new HttpError(422, "invalid_input", "Keep the group label under 60 characters.", "/groupLabel");
    }

    const roleRaw = input.roleKind.trim().toLowerCase();
    let roleKind:
      | "publisher"
      | "group_overseer"
      | "ministerial_servant"
      | "elder"
      | "secretary"
      | "coordinator" = "publisher";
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
      throw new HttpError(422, "invalid_input", "Choose a valid congregation role.");
    }

    const nowIso = new Date().toISOString();
    const created = await db.system.participants.create({
      participantUid: randomUUID() as string,
      displayName,
      groupLabel: groupLabel === "" ? null : groupLabel,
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
      for (let i = 0; i < defaults.length; i += 1) {
        const d = defaults[i];
        if (d) {
          await db.system.meeting_parts.create({
            partUid: randomUUID() as string,
            weekId: week.id,
            section: d.section,
            partNumber: d.partNumber,
            title: d.title,
            duration: d.duration,
            partType: d.partType,
            requiresAssistant: d.requiresAssistant,
            createdAt: nowIso,
          });
        }
      }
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

    const week = await db.system.meeting_weeks.get(part.weekId);
    if (!week) throw new HttpError(404, "not_found", "Meeting week not found.");

    const assignedRaw = (input.assignedParticipantId ?? "").trim();
    let assignedId: number | null = null;
    if (assignedRaw !== "") {
      const candidate = Number(assignedRaw);
      if (!Number.isInteger(candidate) || candidate < 1) {
        throw new HttpError(422, "invalid_input", "Invalid assigned participant.");
      }
      const p = await db.system.participants.get(candidate);
      if (!p || !p.active) {
        throw new HttpError(404, "not_found", "Assigned participant not found or inactive.");
      }
      assignedId = p.id;
    }

    const assistantRaw = (input.assistantParticipantId ?? "").trim();
    let assistantId: number | null = null;
    if (assistantRaw !== "") {
      const candidate = Number(assistantRaw);
      if (!Number.isInteger(candidate) || candidate < 1) {
        throw new HttpError(422, "invalid_input", "Invalid assistant participant.");
      }
      const p = await db.system.participants.get(candidate);
      if (!p || !p.active) {
        throw new HttpError(404, "not_found", "Assistant participant not found or inactive.");
      }
      assistantId = p.id;
    }

    const previousAssigned = part.assignedParticipantId;
    await db.system.meeting_parts.update(part.id, {
      assignedParticipantId: assignedId,
      assistantParticipantId: assistantId,
    });

    await db.system.meeting_weeks.update(week.id, {
      rowVersion: randomBytes(16).toString("hex") as string,
    });

    const nowIso = new Date().toISOString();
    const occurrenceDate = part.section === "weekend" ? week.weekendDate : week.meetingDate;

    if (assignedId !== null && assignedId !== previousAssigned) {
      await db.system.mobile_notifications.create({
        notificationUid: randomUUID() as string,
        participantId: assignedId,
        kind: "assignment_assigned",
        category: part.section === "weekend" ? "weekend_part" : "midweek_part",
        title: "New assignment",
        body: `${part.title} on ${occurrenceDate}.`,
        targetTab: "assignments",
        occurrenceDate,
        createdAt: nowIso,
      });
    }

    if (previousAssigned !== null && previousAssigned !== assignedId) {
      await db.system.mobile_notifications.create({
        notificationUid: randomUUID() as string,
        participantId: previousAssigned,
        kind: "assignment_removed",
        category: part.section === "weekend" ? "weekend_part" : "midweek_part",
        title: "Assignment removed",
        body: `You are no longer assigned to ${part.title} on ${occurrenceDate}.`,
        targetTab: "assignments",
        occurrenceDate,
        createdAt: nowIso,
      });
    }

    await db.system.audit_events.create({
      action: "schedule.part_assigned",
      targetType: "meeting_part",
      targetId: part.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Meeting part assignment updated for ${occurrenceDate}.`,
      createdAt: nowIso,
    });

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

    const keys = readConfiguredKeys();
    if (!keys.tokenKey || !keys.dataKey || !keys.keysDistinct) {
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
    return { ok: true, deviceId: device.id };
  },
);

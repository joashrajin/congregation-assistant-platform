import { randomBytes } from "node:crypto";
import { mutation } from "spacepress";
import { HttpError } from "spacepress/server";
import {
  isValidMeetingType,
  isValidTimeHHMM,
  parseGroupVisitStatus,
  parseMeetingType,
  sanitizeHttpsUrl,
} from "./lib/mobile-ministry";

function isValidIsoDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  return !isNaN(Date.parse(`${raw}T00:00:00Z`));
}

function newUid(prefix: string): string {
  const suffix = randomBytes(8).toString("hex") as string;
  return `${prefix}_${suffix}`;
}

function parseOptionalInt(raw: string | undefined, min: number, max: number): number | null {
  const trimmed = (raw ?? "").trim();
  if (trimmed === "") return null;
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(num) || num < min || num > max) return null;
  return num;
}

function isChecked(raw: string | undefined): boolean {
  return raw === "1" || raw === "on" || raw === "true";
}

function actorLabel(name: string): string {
  const trimmed = name.trim();
  return trimmed !== "" ? trimmed.slice(0, 120) : "Administrator";
}

function parsePioneerStatus(
  raw: string,
): "none" | "auxiliary_continuous" | "regular" | "special" | "missionary" | null {
  if (raw === "none") return "none";
  if (raw === "auxiliary_continuous") return "auxiliary_continuous";
  if (raw === "regular") return "regular";
  if (raw === "special") return "special";
  if (raw === "missionary") return "missionary";
  return null;
}

// ---------------------------------------------------------------------------
// Public talks & away talks
// ---------------------------------------------------------------------------

export interface CreatePublicTalkInput {
  talkDate: string;
  outlineNumber?: string;
  title?: string;
  songNumber?: string;
  speakerName?: string;
  speakerCongregation?: string;
  chairmanName?: string;
  watchtowerReaderName?: string;
  hospitalityGroup?: string;
  notes?: string;
  isDraft?: string;
}

export const createWorkspacePublicTalk = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: CreatePublicTalkInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const talkDate = input.talkDate.trim();
    if (!isValidIsoDate(talkDate)) {
      throw new HttpError(422, "invalid_input", "Enter a valid talk date (YYYY-MM-DD).");
    }

    const title = (input.title ?? "").trim().slice(0, 240);
    const speakerName = (input.speakerName ?? "").trim().slice(0, 120);
    const speakerCongregation = (input.speakerCongregation ?? "").trim().slice(0, 120);
    if (title === "" && speakerName === "") {
      throw new HttpError(422, "invalid_input", "Enter a talk title or speaker name.");
    }

    const outlineRaw = (input.outlineNumber ?? "").trim();
    const outlineNumber = parseOptionalInt(outlineRaw, 1, 999);
    if (outlineRaw !== "" && outlineNumber === null) {
      throw new HttpError(422, "invalid_input", "Outline number must be between 1 and 999.");
    }

    const songRaw = (input.songNumber ?? "").trim();
    const songNumber = parseOptionalInt(songRaw, 1, 300);
    if (songRaw !== "" && songNumber === null) {
      throw new HttpError(422, "invalid_input", "Song number must be between 1 and 300.");
    }

    const chairmanTrim = (input.chairmanName ?? "").trim().slice(0, 120);
    const readerTrim = (input.watchtowerReaderName ?? "").trim().slice(0, 120);
    const hospitalityTrim = (input.hospitalityGroup ?? "").trim().slice(0, 60);
    const notesTrim = (input.notes ?? "").trim().slice(0, 1000);
    const nowIso = new Date().toISOString();
    const talkUid = newUid("talk");

    const created = await db.system.public_talks.create({
      talkUid,
      talkDate,
      outlineNumber,
      title,
      songNumber,
      speakerName,
      speakerCongregation,
      chairmanParticipantId: null,
      chairmanName: chairmanTrim !== "" ? chairmanTrim : null,
      watchtowerReaderParticipantId: null,
      watchtowerReaderName: readerTrim !== "" ? readerTrim : null,
      hospitalityGroup: hospitalityTrim !== "" ? hospitalityTrim : null,
      hospitalityHostName: null,
      hospitalityHostParticipantId: null,
      notes: notesTrim !== "" ? notesTrim : null,
      isDraft: isChecked(input.isDraft),
      updatedAt: nowIso,
    });

    await db.system.audit_events.create({
      action: "ministry.public_talk_created",
      targetType: "public_talks",
      targetId: created.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Public talk ${talkUid} scheduled for ${talkDate}.`,
      createdAt: nowIso,
    });

    return { ok: true, talkUid: created.talkUid };
  },
);

export interface TalkUidInput {
  talkUid: string;
}

export const toggleWorkspacePublicTalkDraft = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: TalkUidInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const talkUid = input.talkUid.trim();
    if (talkUid === "") {
      throw new HttpError(422, "invalid_input", "Missing talk reference.");
    }
    const rows = await db.system.public_talks.list({ where: { talkUid }, limit: 1 });
    const row = rows[0];
    if (!row) throw new HttpError(404, "not_found", "Public talk not found.");
    const nextDraft = !row.isDraft;
    const nowIso = new Date().toISOString();

    await db.system.public_talks.update(row.id, {
      isDraft: nextDraft,
      updatedAt: nowIso,
    });

    await db.system.audit_events.create({
      action: "ministry.public_talk_draft_toggled",
      targetType: "public_talks",
      targetId: row.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Public talk ${row.talkUid} draft set to ${nextDraft ? "true" : "false"}.`,
      createdAt: nowIso,
    });

    return { ok: true, talkUid: row.talkUid, isDraft: nextDraft };
  },
);

export const deleteWorkspacePublicTalk = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: TalkUidInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const talkUid = input.talkUid.trim();
    if (talkUid === "") {
      throw new HttpError(422, "invalid_input", "Missing talk reference.");
    }
    const rows = await db.system.public_talks.list({ where: { talkUid }, limit: 1 });
    const row = rows[0];
    if (!row) throw new HttpError(404, "not_found", "Public talk not found.");
    await db.system.public_talks.purge(row.id);

    await db.system.audit_events.create({
      action: "ministry.public_talk_deleted",
      targetType: "public_talks",
      targetId: row.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Public talk ${row.talkUid} removed.`,
      createdAt: new Date().toISOString(),
    });

    return { ok: true, deleted: true };
  },
);

export interface CreateAwayTalkInput {
  talkDate: string;
  speakerName: string;
  hostCongregation: string;
  outlineNumber?: string;
  title?: string;
  notes?: string;
}

export const createWorkspaceAwayTalk = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: CreateAwayTalkInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const talkDate = input.talkDate.trim();
    if (!isValidIsoDate(talkDate)) {
      throw new HttpError(422, "invalid_input", "Enter a valid away talk date (YYYY-MM-DD).");
    }
    const speakerName = input.speakerName.trim().slice(0, 120);
    if (speakerName === "") {
      throw new HttpError(422, "invalid_input", "Enter the speaker name.");
    }
    const hostCongregation = input.hostCongregation.trim().slice(0, 160);
    if (hostCongregation === "") {
      throw new HttpError(422, "invalid_input", "Enter the host congregation.");
    }
    const outlineRaw = (input.outlineNumber ?? "").trim();
    const outlineNumber = parseOptionalInt(outlineRaw, 1, 999);
    if (outlineRaw !== "" && outlineNumber === null) {
      throw new HttpError(422, "invalid_input", "Outline number must be between 1 and 999.");
    }
    const title = (input.title ?? "").trim().slice(0, 240);
    const notesTrim = (input.notes ?? "").trim().slice(0, 500);
    const nowIso = new Date().toISOString();
    const awayTalkUid = newUid("away");

    const created = await db.system.away_talks.create({
      awayTalkUid,
      talkDate,
      speakerParticipantId: null,
      speakerName,
      hostCongregation,
      outlineNumber,
      title,
      notes: notesTrim !== "" ? notesTrim : null,
      updatedAt: nowIso,
    });

    await db.system.audit_events.create({
      action: "ministry.away_talk_created",
      targetType: "away_talks",
      targetId: created.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Away talk ${awayTalkUid} scheduled for ${talkDate}.`,
      createdAt: nowIso,
    });

    return { ok: true, awayTalkUid: created.awayTalkUid };
  },
);

export interface AwayTalkUidInput {
  awayTalkUid: string;
}

export const deleteWorkspaceAwayTalk = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: AwayTalkUidInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const awayTalkUid = input.awayTalkUid.trim();
    if (awayTalkUid === "") {
      throw new HttpError(422, "invalid_input", "Missing away talk reference.");
    }
    const rows = await db.system.away_talks.list({ where: { awayTalkUid }, limit: 1 });
    const row = rows[0];
    if (!row) throw new HttpError(404, "not_found", "Away talk not found.");
    await db.system.away_talks.purge(row.id);

    await db.system.audit_events.create({
      action: "ministry.away_talk_deleted",
      targetType: "away_talks",
      targetId: row.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Away talk ${row.awayTalkUid} removed.`,
      createdAt: new Date().toISOString(),
    });

    return { ok: true, deleted: true };
  },
);

// ---------------------------------------------------------------------------
// Territories & territory requests
// ---------------------------------------------------------------------------

export interface IssueTerritoryInput {
  territoryUid: string;
  participantUid: string;
  dueDate?: string;
}

export const issueWorkspaceTerritory = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: IssueTerritoryInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const territoryUid = input.territoryUid.trim();
    const participantUid = input.participantUid.trim();
    if (territoryUid === "" || participantUid === "") {
      throw new HttpError(422, "invalid_input", "Choose a territory and a publisher.");
    }
    const dueRaw = (input.dueDate ?? "").trim();
    if (dueRaw !== "" && !isValidIsoDate(dueRaw)) {
      throw new HttpError(422, "invalid_input", "Due date must be YYYY-MM-DD.");
    }

    const tRows = await db.system.territories.list({ where: { territoryUid }, limit: 1 });
    const territory = tRows[0];
    if (!territory) throw new HttpError(404, "not_found", "Territory not found.");
    const pRows = await db.system.participants.list({ where: { participantUid }, limit: 1 });
    const participant = pRows[0];
    if (!participant || !participant.active) {
      throw new HttpError(404, "not_found", "Active publisher not found.");
    }

    const nowIso = new Date().toISOString();
    const todayIso = nowIso.slice(0, 10);
    await db.system.territories.update(territory.id, {
      assigneeParticipantId: participant.id,
      assigneeName: participant.displayName,
      checkedOutDate: todayIso,
      dueDate: dueRaw !== "" ? dueRaw : null,
      updatedAt: nowIso,
    });

    await db.system.audit_events.create({
      action: "ministry.territory_issued",
      targetType: "territories",
      targetId: territory.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Territory ${territory.code} issued to participant ${participant.participantUid}.`,
      createdAt: nowIso,
    });

    return { ok: true, territoryUid: territory.territoryUid, checkedOutDate: todayIso };
  },
);

export interface ReturnTerritoryInput {
  territoryUid: string;
  workedDate?: string;
}

export const returnWorkspaceTerritory = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: ReturnTerritoryInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const territoryUid = input.territoryUid.trim();
    if (territoryUid === "") {
      throw new HttpError(422, "invalid_input", "Missing territory reference.");
    }
    const workedRaw = (input.workedDate ?? "").trim();
    if (workedRaw !== "" && !isValidIsoDate(workedRaw)) {
      throw new HttpError(422, "invalid_input", "Worked date must be YYYY-MM-DD.");
    }

    const rows = await db.system.territories.list({ where: { territoryUid }, limit: 1 });
    const territory = rows[0];
    if (!territory) throw new HttpError(404, "not_found", "Territory not found.");

    const nowIso = new Date().toISOString();
    const lastWorkedDate = workedRaw !== "" ? workedRaw : nowIso.slice(0, 10);

    await db.system.territories.update(territory.id, {
      assigneeParticipantId: null,
      assigneeName: null,
      checkedOutDate: null,
      dueDate: null,
      lastWorkedDate,
      updatedAt: nowIso,
    });

    await db.system.audit_events.create({
      action: "ministry.territory_returned",
      targetType: "territories",
      targetId: territory.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Territory ${territory.code} returned.`,
      createdAt: nowIso,
    });

    return { ok: true, territoryUid: territory.territoryUid, lastWorkedDate };
  },
);

export interface DecideTerritoryRequestInput {
  requestUid: string;
  decision: string;
}

export const decideWorkspaceTerritoryRequest = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: DecideTerritoryRequestInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const requestUid = input.requestUid.trim();
    const decision = input.decision.trim();
    if (requestUid === "") {
      throw new HttpError(422, "invalid_input", "Missing request reference.");
    }
    if (decision !== "approved" && decision !== "declined") {
      throw new HttpError(422, "invalid_input", "Decision must be approved or declined.");
    }

    const rows = await db.system.territory_requests.list({ where: { requestUid }, limit: 1 });
    const reqRow = rows[0];
    if (!reqRow) throw new HttpError(404, "not_found", "Territory request not found.");
    if (reqRow.status !== "open") {
      throw new HttpError(409, "conflict", "Territory request has already been decided.");
    }

    const nextStatus: "approved" | "declined" = decision === "approved" ? "approved" : "declined";
    const nowIso = new Date().toISOString();
    await db.system.territory_requests.update(reqRow.id, {
      status: nextStatus,
      decidedByName: actorLabel(user.name),
      decidedAt: nowIso,
    });

    if (decision === "approved" && reqRow.territoryUid && reqRow.territoryUid.trim() !== "") {
      const tRows = await db.system.territories.list({
        where: { territoryUid: reqRow.territoryUid.trim() },
        limit: 1,
      });
      const territory = tRows[0];
      if (territory && !territory.assigneeParticipantId) {
        await db.system.territories.update(territory.id, {
          assigneeParticipantId: reqRow.participantId,
          assigneeName: reqRow.participantName,
          checkedOutDate: nowIso.slice(0, 10),
          updatedAt: nowIso,
        });
      }
    }

    await db.system.audit_events.create({
      action:
        decision === "approved"
          ? "ministry.territory_request_approved"
          : "ministry.territory_request_declined",
      targetType: "territory_requests",
      targetId: reqRow.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Territory request ${reqRow.requestUid} marked ${decision}.`,
      createdAt: nowIso,
    });

    return { ok: true, requestUid: reqRow.requestUid, status: decision };
  },
);

// ---------------------------------------------------------------------------
// Pioneers & auxiliary pioneer applications
// ---------------------------------------------------------------------------

export interface SetPioneerStatusInput {
  participantUid: string;
  status: string;
}

export const setWorkspacePioneerStatus = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: SetPioneerStatusInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const participantUid = input.participantUid.trim();
    const status = parsePioneerStatus(input.status.trim());
    if (participantUid === "") {
      throw new HttpError(422, "invalid_input", "Choose a publisher.");
    }
    if (!status) {
      throw new HttpError(422, "invalid_input", "Choose a valid pioneer status.");
    }

    const pRows = await db.system.participants.list({ where: { participantUid }, limit: 1 });
    const participant = pRows[0];
    if (!participant) throw new HttpError(404, "not_found", "Publisher not found.");

    const existingRows = await db.system.pioneer_profiles.list({
      where: { participantId: participant.id },
      limit: 1,
    });
    const existing = existingRows[0];
    const nowIso = new Date().toISOString();

    let targetId: number;
    if (existing) {
      await db.system.pioneer_profiles.update(existing.id, {
        status,
        updatedAt: nowIso,
      });
      targetId = existing.id;
    } else {
      const created = await db.system.pioneer_profiles.create({
        participantId: participant.id,
        status,
        updatedAt: nowIso,
      });
      targetId = created.id;
    }

    await db.system.audit_events.create({
      action: "ministry.pioneer_status_updated",
      targetType: "pioneer_profiles",
      targetId,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Pioneer status for ${participant.participantUid} set to ${status}.`,
      createdAt: nowIso,
    });

    return { ok: true, participantUid: participant.participantUid, status };
  },
);

export interface DecideAuxiliaryApplicationInput {
  applicationUid: string;
  decision: string;
}

export const decideWorkspaceAuxiliaryApplication = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: DecideAuxiliaryApplicationInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const applicationUid = input.applicationUid.trim();
    const decision = input.decision.trim();
    if (applicationUid === "") {
      throw new HttpError(422, "invalid_input", "Missing application reference.");
    }
    if (decision !== "approved" && decision !== "declined") {
      throw new HttpError(422, "invalid_input", "Decision must be approved or declined.");
    }

    const rows = await db.system.auxiliary_pioneer_applications.list({
      where: { applicationUid },
      limit: 1,
    });
    const appRow = rows[0];
    if (!appRow) throw new HttpError(404, "not_found", "Auxiliary pioneer application not found.");
    if (appRow.status !== "open") {
      throw new HttpError(409, "conflict", "Application has already been decided.");
    }

    const nextStatus: "approved" | "declined" = decision === "approved" ? "approved" : "declined";
    const nowIso = new Date().toISOString();
    await db.system.auxiliary_pioneer_applications.update(appRow.id, {
      status: nextStatus,
      decidedByParticipantId: null,
      decidedByName: actorLabel(user.name),
      decidedAt: nowIso,
      updatedAt: nowIso,
    });

    if (decision === "approved" && appRow.continuous) {
      const profileRows = await db.system.pioneer_profiles.list({
        where: { participantId: appRow.participantId },
        limit: 1,
      });
      const profile = profileRows[0];
      if (profile) {
        await db.system.pioneer_profiles.update(profile.id, {
          status: "auxiliary_continuous",
          updatedAt: nowIso,
        });
      } else {
        await db.system.pioneer_profiles.create({
          participantId: appRow.participantId,
          status: "auxiliary_continuous",
          updatedAt: nowIso,
        });
      }
    }

    await db.system.audit_events.create({
      action:
        decision === "approved"
          ? "ministry.aux_pioneer_app_approved"
          : "ministry.aux_pioneer_app_declined",
      targetType: "auxiliary_pioneer_applications",
      targetId: appRow.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Auxiliary pioneer application ${appRow.applicationUid} marked ${decision}.`,
      createdAt: nowIso,
    });

    return { ok: true, applicationUid: appRow.applicationUid, status: decision };
  },
);

// ---------------------------------------------------------------------------
// Field service arrangements & group visits
// ---------------------------------------------------------------------------

export interface CreateFieldServiceArrangementInput {
  groupLabel?: string;
  weekday: string;
  startTime: string;
  locationLabel: string;
  locationNotes?: string;
  zoomUrl?: string;
  meetingType?: string;
}

export const createWorkspaceFieldServiceArrangement = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: CreateFieldServiceArrangementInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const weekdayNum = parseOptionalInt(input.weekday, 0, 6);
    if (weekdayNum === null) {
      throw new HttpError(422, "invalid_input", "Choose a valid weekday (0 to 6).");
    }
    const startTime = input.startTime.trim();
    if (!isValidTimeHHMM(startTime)) {
      throw new HttpError(422, "invalid_input", "Start time must be HH:MM (24-hour).");
    }
    const locationLabel = input.locationLabel.trim().slice(0, 160);
    if (locationLabel === "") {
      throw new HttpError(422, "invalid_input", "Enter a meeting location.");
    }
    const meetingTypeRaw = (input.meetingType ?? "midweek").trim();
    if (!isValidMeetingType(meetingTypeRaw)) {
      throw new HttpError(422, "invalid_input", "Choose a valid meeting type.");
    }
    const zoomRaw = (input.zoomUrl ?? "").trim();
    const zoomUrl = sanitizeHttpsUrl(zoomRaw);
    if (zoomRaw !== "" && zoomUrl === null) {
      throw new HttpError(422, "invalid_input", "Zoom URL must start with https://.");
    }

    const groupTrim = (input.groupLabel ?? "").trim().slice(0, 60);
    const notesTrim = (input.locationNotes ?? "").trim().slice(0, 500);
    const nowIso = new Date().toISOString();
    const arrangementUid = newUid("fsa");

    const created = await db.system.field_service_arrangements.create({
      arrangementUid,
      groupLabel: groupTrim !== "" ? groupTrim : "Congregation",
      weekday: weekdayNum,
      startTime,
      locationLabel,
      locationNotes: notesTrim !== "" ? notesTrim : null,
      zoomUrl,
      meetingType: parseMeetingType(meetingTypeRaw),
      active: true,
      updatedAt: nowIso,
    });

    await db.system.audit_events.create({
      action: "ministry.field_service_arrangement_created",
      targetType: "field_service_arrangements",
      targetId: created.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Field service arrangement ${arrangementUid} created.`,
      createdAt: nowIso,
    });

    return { ok: true, arrangementUid: created.arrangementUid };
  },
);

export interface ArrangementUidInput {
  arrangementUid: string;
}

export const deleteWorkspaceFieldServiceArrangement = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: ArrangementUidInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const arrangementUid = input.arrangementUid.trim();
    if (arrangementUid === "") {
      throw new HttpError(422, "invalid_input", "Missing arrangement reference.");
    }
    const rows = await db.system.field_service_arrangements.list({
      where: { arrangementUid },
      limit: 1,
    });
    const row = rows[0];
    if (!row) throw new HttpError(404, "not_found", "Field service arrangement not found.");
    await db.system.field_service_arrangements.purge(row.id);

    await db.system.audit_events.create({
      action: "ministry.field_service_arrangement_deleted",
      targetType: "field_service_arrangements",
      targetId: row.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Field service arrangement ${row.arrangementUid} removed.`,
      createdAt: new Date().toISOString(),
    });

    return { ok: true, deleted: true };
  },
);

export interface CreateGroupVisitInput {
  groupLabel: string;
  visitDate: string;
  endDate?: string;
  overseerName?: string;
  status?: string;
  notes?: string;
}

export const createWorkspaceGroupVisit = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: CreateGroupVisitInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const groupLabel = input.groupLabel.trim().slice(0, 60);
    if (groupLabel === "") {
      throw new HttpError(422, "invalid_input", "Enter a group label.");
    }
    const visitDate = input.visitDate.trim();
    if (!isValidIsoDate(visitDate)) {
      throw new HttpError(422, "invalid_input", "Enter a valid visit date (YYYY-MM-DD).");
    }
    const endRaw = (input.endDate ?? "").trim();
    if (endRaw !== "" && (!isValidIsoDate(endRaw) || endRaw < visitDate)) {
      throw new HttpError(
        422,
        "invalid_input",
        "End date must be YYYY-MM-DD and on or after the visit date.",
      );
    }

    const overseerTrim = (input.overseerName ?? "").trim().slice(0, 120);
    const notesTrim = (input.notes ?? "").trim().slice(0, 1000);
    const status = parseGroupVisitStatus((input.status ?? "scheduled").trim());
    const nowIso = new Date().toISOString();
    const visitUid = newUid("visit");

    const created = await db.system.group_visits.create({
      visitUid,
      groupLabel,
      visitDate,
      endDate: endRaw !== "" ? endRaw : null,
      overseerParticipantId: null,
      overseerName: overseerTrim !== "" ? overseerTrim : null,
      status,
      notes: notesTrim !== "" ? notesTrim : null,
      updatedAt: nowIso,
    });

    await db.system.audit_events.create({
      action: "ministry.group_visit_created",
      targetType: "group_visits",
      targetId: created.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Group visit ${visitUid} scheduled for ${visitDate}.`,
      createdAt: nowIso,
    });

    return { ok: true, visitUid: created.visitUid };
  },
);

export interface VisitUidInput {
  visitUid: string;
}

export const deleteWorkspaceGroupVisit = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: VisitUidInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const visitUid = input.visitUid.trim();
    if (visitUid === "") {
      throw new HttpError(422, "invalid_input", "Missing group visit reference.");
    }
    const rows = await db.system.group_visits.list({ where: { visitUid }, limit: 1 });
    const row = rows[0];
    if (!row) throw new HttpError(404, "not_found", "Group visit not found.");
    await db.system.group_visits.purge(row.id);

    await db.system.audit_events.create({
      action: "ministry.group_visit_deleted",
      targetType: "group_visits",
      targetId: row.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Group visit ${row.visitUid} removed.`,
      createdAt: new Date().toISOString(),
    });

    return { ok: true, deleted: true };
  },
);

import { randomBytes } from "node:crypto";
import { mutation } from "spacepress";
import { HttpError } from "spacepress/server";
import { isValidIsoDate } from "./lib/mobile-auth";
import {
  SHEPHERDING_NOTE_PURPOSE,
  encryptProtectedText,
} from "./lib/mobile-care-and-witnessing";
import { computeNoticeExpiresAt } from "./lib/mobile-notices";
import {
  PROPOSAL_DECISION_NOTE_MAX_CHARS,
  generateUid,
  isValidRequestId,
} from "./lib/mobile-requests";
import { migrateLegacyShiftBookings } from "./lib/witnessing-bookings";

function isValidTimeHHMM(raw: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(raw);
}

function parseSafeInt(raw: string | undefined, fallback: number): number {
  if (!raw || raw.trim() === "") return fallback;
  const n = Number(raw.trim());
  return Number.isInteger(n) ? n : fallback;
}

export interface CreateWitnessingShiftInput {
  shiftDate: string;
  startTime: string;
  endTime: string;
  locationLabel: string;
  capacity?: string;
}

export const createWitnessingShift = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: CreateWitnessingShiftInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const shiftDate = input.shiftDate.trim();
    const startTime = input.startTime.trim();
    const endTime = input.endTime.trim();
    const locationLabel = input.locationLabel.trim();

    if (!isValidIsoDate(shiftDate)) {
      throw new HttpError(422, "invalid_input", "Enter a valid shift date (YYYY-MM-DD).");
    }
    if (!isValidTimeHHMM(startTime) || !isValidTimeHHMM(endTime)) {
      throw new HttpError(422, "invalid_input", "Enter valid start and end times (HH:MM).");
    }
    if (endTime <= startTime) {
      throw new HttpError(422, "invalid_input", "End time must be after start time.");
    }
    if (locationLabel === "" || locationLabel.length > 160) {
      throw new HttpError(422, "invalid_input", "Enter a valid location label.");
    }

    const capacity = parseSafeInt(input.capacity, 2);
    if (capacity < 1 || capacity > 10) {
      throw new HttpError(422, "invalid_input", "Capacity must be between 1 and 10.");
    }

    const nowIso = new Date().toISOString();
    const shiftUid = `shift_${randomBytes(8).toString("hex") as string}`;
    const created = await db.system.public_witnessing_shifts.create({
      shiftUid,
      shiftDate,
      startTime,
      endTime,
      locationLabel,
      capacity,
      bookedJson: "[]",
      active: true,
      updatedAt: nowIso,
    });

    await db.system.audit_events.create({
      action: "witnessing.shift_created",
      targetType: "public_witnessing_shift",
      targetId: created.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Public witnessing shift created for ${shiftDate}.`,
      createdAt: nowIso,
    });

    return { ok: true, shiftUid };
  },
);

export interface DeleteWitnessingShiftInput {
  shiftUid: string;
}

export const deleteWitnessingShift = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: DeleteWitnessingShiftInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const shiftUid = input.shiftUid.trim();
    if (!isValidRequestId(shiftUid)) {
      throw new HttpError(422, "invalid_input", "Invalid shift identifier.");
    }

    const rows = await db.system.public_witnessing_shifts.list({
      where: { shiftUid },
      limit: 1,
    });
    const row = rows[0];
    if (!row) {
      throw new HttpError(404, "not_found", "Witnessing shift not found.");
    }

    const bookings = await db.system.public_witnessing_bookings.list({
      where: { shiftUid },
      limit: 100,
    });
    for (let i = 0; i < bookings.length; i += 1) {
      const booking = bookings[i];
      if (!booking) continue;
      await db.system.public_witnessing_bookings.purge(booking.id);
    }

    await db.system.public_witnessing_shifts.purge(row.id);

    await db.system.audit_events.create({
      action: "witnessing.shift_deleted",
      targetType: "public_witnessing_shift",
      targetId: row.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: "Public witnessing shift deleted.",
      createdAt: new Date().toISOString(),
    });

    return { ok: true, shiftUid };
  },
);

export interface CancelWitnessingBookingInput {
  shiftUid: string;
  participantUid: string;
}

export const cancelWitnessingBooking = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: CancelWitnessingBookingInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const shiftUid = input.shiftUid.trim();
    const participantUid = input.participantUid.trim();
    if (!isValidRequestId(shiftUid) || participantUid === "") {
      throw new HttpError(422, "invalid_input", "Invalid shift or participant identifier.");
    }

    const rows = await db.system.public_witnessing_shifts.list({
      where: { shiftUid },
      limit: 1,
    });
    const row = rows[0];
    if (!row) {
      throw new HttpError(404, "not_found", "Witnessing shift not found.");
    }

    await migrateLegacyShiftBookings(db, row);

    const matchingBookings = await db.system.public_witnessing_bookings.list({
      where: { shiftUid, participantUid },
      limit: 1,
    });
    const targetBooking = matchingBookings[0];
    if (!targetBooking) {
      throw new HttpError(404, "not_found", "Booking not found on this shift.");
    }

    const nowIso = new Date().toISOString();
    await db.system.public_witnessing_bookings.purge(targetBooking.id);

    const remainingBookings = await db.system.public_witnessing_bookings.list({
      where: { shiftUid },
      limit: Math.max(row.capacity + 10, 50),
    });

    await db.system.audit_events.create({
      action: "witnessing.booking_cancelled",
      targetType: "public_witnessing_shift",
      targetId: row.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: "Public witnessing booking cancelled by administrator.",
      createdAt: nowIso,
    });

    return { ok: true, shiftUid, bookedCount: remainingBookings.length };
  },
);

export interface CreateShepherdingCallInput {
  scheduledDate: string;
  participantUid?: string;
  groupLabel?: string;
  status?: string;
  elderOneName?: string;
  elderTwoName?: string;
  notes?: string;
  skipReason?: string;
}

export const createShepherdingCall = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: CreateShepherdingCallInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const scheduledDate = input.scheduledDate.trim();
    if (!isValidIsoDate(scheduledDate)) {
      throw new HttpError(422, "invalid_input", "Enter a valid scheduled date (YYYY-MM-DD).");
    }

    const statusRaw = (input.status ?? "planned").trim();
    const status: "planned" | "completed" | "skipped" =
      statusRaw === "completed" ? "completed" : statusRaw === "skipped" ? "skipped" : "planned";

    const participantUid = (input.participantUid ?? "").trim();
    let participantId: number | null = null;
    if (participantUid !== "") {
      const people = await db.system.participants.list({
        where: { participantUid },
        limit: 1,
        columns: { id: true },
      });
      const person = people[0];
      if (!person) {
        throw new HttpError(404, "not_found", "The person to visit was not found.");
      }
      participantId = person.id;
    }

    const groupRaw = (input.groupLabel ?? "").trim();
    const groupLabel = groupRaw !== "" ? groupRaw.slice(0, 60) : undefined;
    const elderOneRaw = (input.elderOneName ?? "").trim();
    const elderOneName = elderOneRaw !== "" ? elderOneRaw.slice(0, 120) : undefined;
    const elderTwoRaw = (input.elderTwoName ?? "").trim();
    const elderTwoName = elderTwoRaw !== "" ? elderTwoRaw.slice(0, 120) : undefined;
    const skipRaw = (input.skipReason ?? "").trim();
    const skipReason = skipRaw !== "" ? skipRaw.slice(0, 240) : undefined;
    const notesRaw = (input.notes ?? "").trim().slice(0, 2000);

    const callUid = generateUid("shep");
    let notesEncrypted: string | undefined;
    if (notesRaw !== "") {
      const enc = encryptProtectedText(SHEPHERDING_NOTE_PURPOSE, callUid, notesRaw);
      if (!enc.ok) {
        throw new HttpError(
          503,
          "encryption_unavailable",
          "Encryption keys must be configured to store shepherding notes.",
        );
      }
      notesEncrypted = enc.ciphertext;
    }

    const nowIso = new Date().toISOString();
    const created = await db.system.shepherding_calls.create({
      callUid,
      participantId,
      groupLabel,
      scheduledDate,
      status,
      elderOneName,
      elderTwoName,
      notesEncrypted,
      skipReason,
      updatedAt: nowIso,
    });

    await db.system.audit_events.create({
      action: "care.shepherding_call_created",
      targetType: "shepherding_call",
      targetId: created.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: `Shepherding call entry created (${status}).`,
      createdAt: nowIso,
    });

    return { ok: true, callUid };
  },
);

export interface SetShepherdingCallPersonInput {
  callUid: string;
  participantUid: string;
}

/** Record who an existing call visits, so elders' phones know whose call it is. */
export const setShepherdingCallPerson = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: SetShepherdingCallPersonInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const callUid = input.callUid.trim();
    const participantUid = input.participantUid.trim();
    if (!isValidRequestId(callUid) || participantUid === "") {
      throw new HttpError(422, "invalid_input", "Choose the person this call visits.");
    }
    const rows = await db.system.shepherding_calls.list({ where: { callUid }, limit: 1 });
    const row = rows[0];
    if (!row) {
      throw new HttpError(404, "not_found", "Shepherding call not found.");
    }
    const people = await db.system.participants.list({
      where: { participantUid },
      limit: 1,
      columns: { id: true },
    });
    const person = people[0];
    if (!person) {
      throw new HttpError(404, "not_found", "The person to visit was not found.");
    }

    const nowIso = new Date().toISOString();
    await db.system.shepherding_calls.update(row.id, {
      participantId: person.id,
      updatedAt: nowIso,
    });
    await db.system.audit_events.create({
      action: "care.shepherding_call_person_set",
      targetType: "shepherding_call",
      targetId: row.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: "Visited person recorded on a shepherding call.",
      createdAt: nowIso,
    });

    return { ok: true, callUid };
  },
);

export interface DeleteShepherdingCallInput {
  callUid: string;
}

export const deleteShepherdingCall = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: DeleteShepherdingCallInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const callUid = input.callUid.trim();
    if (!isValidRequestId(callUid)) {
      throw new HttpError(422, "invalid_input", "Invalid shepherding call identifier.");
    }

    const rows = await db.system.shepherding_calls.list({
      where: { callUid },
      limit: 1,
    });
    const row = rows[0];
    if (!row) {
      throw new HttpError(404, "not_found", "Shepherding call not found.");
    }

    await db.system.shepherding_calls.purge(row.id);

    await db.system.audit_events.create({
      action: "care.shepherding_call_deleted",
      targetType: "shepherding_call",
      targetId: row.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: "Shepherding call entry deleted.",
      createdAt: new Date().toISOString(),
    });

    return { ok: true, callUid };
  },
);

export interface ResolveEmergencyDeletionRequestInput {
  requestUid: string;
  decision: string;
}

export const resolveEmergencyDeletionRequest = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: ResolveEmergencyDeletionRequestInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const requestUid = input.requestUid.trim();
    const decision = input.decision.trim();
    if (!isValidRequestId(requestUid)) {
      throw new HttpError(422, "invalid_input", "Invalid deletion request identifier.");
    }
    if (decision !== "approve" && decision !== "decline") {
      throw new HttpError(422, "invalid_input", "Decision must be approve or decline.");
    }

    const rows = await db.system.emergency_deletion_requests.list({
      where: { requestUid },
      limit: 1,
    });
    const req = rows[0];
    if (!req) {
      throw new HttpError(404, "not_found", "Deletion request not found.");
    }
    if (req.status !== "open") {
      return { ok: true, requestUid: req.requestUid, status: req.status, purged: false };
    }

    const approved = decision === "approve";
    let purged = false;
    if (approved) {
      const famRows = await db.system.emergency_families.list({
        where: { familyUid: req.familyUid },
        limit: 1,
      });
      const fam = famRows[0];
      if (fam) {
        await db.system.emergency_families.purge(fam.id);
        purged = true;
      }
    }

    const status: "resolved_deleted" | "resolved_kept" = approved
      ? "resolved_deleted"
      : "resolved_kept";
    const resolvedAt = new Date().toISOString();
    await db.system.emergency_deletion_requests.update(req.id, {
      status,
      resolvedByName: user.name !== "" ? user.name : "Administrator",
      resolvedAt,
    });

    await db.system.audit_events.create({
      action: approved ? "care.emergency_deletion_approved" : "care.emergency_deletion_declined",
      targetType: "emergency_deletion_request",
      targetId: req.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: approved
        ? "Emergency deletion request approved; household record purged."
        : "Emergency deletion request declined; household record retained.",
      createdAt: resolvedAt,
    });

    return { ok: true, requestUid: req.requestUid, status, purged };
  },
);

export interface DecideNoticeProposalInput {
  proposalUid: string;
  decision: string;
  decisionNote?: string;
}

export const decideNoticeProposal = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: DecideNoticeProposalInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const proposalUid = input.proposalUid.trim();
    const decision = input.decision.trim();
    if (!isValidRequestId(proposalUid)) {
      throw new HttpError(422, "invalid_input", "Invalid proposal identifier.");
    }
    if (decision !== "approve" && decision !== "decline") {
      throw new HttpError(422, "invalid_input", "Decision must be approve or decline.");
    }

    const rows = await db.system.notice_proposals.list({
      where: { proposalUid },
      limit: 1,
    });
    const prop = rows[0];
    if (!prop) {
      throw new HttpError(404, "not_found", "Notice proposal not found.");
    }
    if (prop.status !== "waiting") {
      return { ok: true, proposalUid: prop.proposalUid, status: prop.status };
    }

    const nowIso = new Date().toISOString();
    const decidedByName = user.name !== "" ? user.name : "Administrator";
    const noteRaw = (input.decisionNote ?? "").trim();
    const decisionNote =
      noteRaw !== "" ? noteRaw.slice(0, PROPOSAL_DECISION_NOTE_MAX_CHARS) : undefined;

    if (decision === "approve") {
      const nextRevision = randomBytes(16).toString("hex") as string;
      const expiresAt = computeNoticeExpiresAt(prop.isStanding, prop.expiryDays ?? 14);
      const existingNoticeUid = prop.noticeUid ?? "";

      if (existingNoticeUid !== "") {
        const noticeRows = await db.system.notices.list({
          where: { noticeUid: existingNoticeUid },
          limit: 1,
        });
        const current = noticeRows[0];
        if (!current || current.turnedOffAt) {
          throw new HttpError(409, "proposal_outdated", "Target notice is no longer active.");
        }
        if (prop.baseRevision && prop.baseRevision !== current.revision) {
          throw new HttpError(
            409,
            "proposal_outdated",
            "Target notice was modified after the proposal was submitted.",
          );
        }
        await db.system.notices.update(current.id, {
          title: prop.title,
          body: prop.body,
          category: prop.category,
          audienceType: prop.audienceType,
          audienceGroupLabel: prop.audienceGroupLabel,
          isStanding: prop.isStanding,
          expiresAt,
          revision: nextRevision,
          updatedAt: nowIso,
        });
      } else {
        await db.system.notices.create({
          noticeUid: generateUid("notice"),
          title: prop.title,
          body: prop.body,
          category: prop.category,
          audienceType: prop.audienceType,
          audienceGroupLabel: prop.audienceGroupLabel,
          authorParticipantId: prop.authorParticipantId,
          authorName: prop.authorName,
          isPinned: false,
          isStanding: prop.isStanding,
          expiresAt,
          revision: nextRevision,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }

      await db.system.notice_proposals.update(prop.id, {
        status: "approved",
        decisionNote,
        decidedByName,
        decidedAt: nowIso,
      });

      await db.system.audit_events.create({
        action: "requests.notice_proposal_approved",
        targetType: "notice_proposal",
        targetId: prop.id,
        actorUserId: user.id,
        outcome: "ok",
        summary: "Notice proposal approved and published.",
        createdAt: nowIso,
      });

      return { ok: true, proposalUid: prop.proposalUid, status: "approved" };
    }

    await db.system.notice_proposals.update(prop.id, {
      status: "declined",
      decisionNote,
      decidedByName,
      decidedAt: nowIso,
    });

    await db.system.audit_events.create({
      action: "requests.notice_proposal_declined",
      targetType: "notice_proposal",
      targetId: prop.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: "Notice proposal declined.",
      createdAt: nowIso,
    });

    return { ok: true, proposalUid: prop.proposalUid, status: "declined" };
  },
);

export interface MarkAssignmentNoticeHandledInput {
  noticeUid: string;
}

export const markAssignmentNoticeHandled = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: MarkAssignmentNoticeHandledInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const noticeUid = input.noticeUid.trim();
    if (!isValidRequestId(noticeUid)) {
      throw new HttpError(422, "invalid_input", "Invalid assignment notice identifier.");
    }

    const rows = await db.system.assignment_notices.list({
      where: { noticeUid },
      limit: 1,
    });
    const row = rows[0];
    if (!row) {
      throw new HttpError(404, "not_found", "Assignment notice not found.");
    }
    if (row.status !== "open") {
      return { ok: true, noticeUid: row.noticeUid, status: row.status };
    }

    const nowIso = new Date().toISOString();
    await db.system.assignment_notices.update(row.id, {
      status: "handled",
      handledByName: user.name !== "" ? user.name : "Administrator",
      handledAt: nowIso,
    });

    await db.system.audit_events.create({
      action: "requests.assignment_notice_handled",
      targetType: "assignment_notice",
      targetId: row.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: "Assignment notice marked as handled.",
      createdAt: nowIso,
    });

    return { ok: true, noticeUid: row.noticeUid, status: "handled" };
  },
);

export interface RemoveAwayDateInput {
  awayKey: string;
}

export const removeAwayDate = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: RemoveAwayDateInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const awayKey = input.awayKey.trim();
    if (!isValidRequestId(awayKey)) {
      throw new HttpError(422, "invalid_input", "Invalid away date identifier.");
    }

    const rows = await db.system.away_dates.list({
      where: { awayKey },
      limit: 1,
    });
    const row = rows[0];
    if (!row) {
      throw new HttpError(404, "not_found", "Away date not found.");
    }

    await db.system.away_dates.purge(row.id);

    await db.system.audit_events.create({
      action: "requests.away_date_removed",
      targetType: "away_date",
      targetId: row.id,
      actorUserId: user.id,
      outcome: "ok",
      summary: "Away date entry removed.",
      createdAt: new Date().toISOString(),
    });

    return { ok: true, awayKey };
  },
);

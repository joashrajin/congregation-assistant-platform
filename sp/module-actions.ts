import { randomBytes } from "node:crypto";
import { mutation } from "spacepress";
import { HttpError } from "spacepress/server";
import { isValidIsoDate } from "./lib/mobile-auth";
import {
  buildAttendanceRecordKey,
  computeMeetingSlotsForMonth,
  type AttendanceMeetingKind,
} from "./lib/mobile-attendance";
import { addDaysIso } from "./lib/mobile-hall-duties";
import { buildPeriodKey, buildReportKey, hoursToTenths } from "./lib/mobile-field-service";
import {
  NOTICE_MAX_BODY_CHARS,
  NOTICE_MAX_TITLE_CHARS,
  computeNoticeExpiresAt,
  isValidNoticeAudienceType,
  isValidNoticeCategory,
  parseNoticeAudienceType,
  parseNoticeCategory,
} from "./lib/mobile-notices";
import { isValidSpecialEventType, parseSpecialEventType } from "./lib/mobile-special-events";

export interface PostNoticeInput {
  title?: string;
  body: string;
  category?: string;
  audienceType?: string;
  audienceGroupLabel?: string;
  isPinned?: string;
  isStanding?: string;
  expiryDays?: string;
}

export const postWorkspaceNotice = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: PostNoticeInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const title = (input.title ?? "").trim();
    const body = input.body.trim();
    if (title.length > NOTICE_MAX_TITLE_CHARS) {
      throw new HttpError(422, "invalid_input", "Title is too long.");
    }
    if (body === "" || body.length > NOTICE_MAX_BODY_CHARS) {
      throw new HttpError(422, "invalid_input", "Enter a notice message.");
    }

    const catRaw = (input.category ?? "general").trim();
    if (!isValidNoticeCategory(catRaw)) {
      throw new HttpError(422, "invalid_input", "Choose a valid category.");
    }
    const category = parseNoticeCategory(catRaw);

    const audRaw = (input.audienceType ?? "all").trim();
    if (!isValidNoticeAudienceType(audRaw)) {
      throw new HttpError(422, "invalid_input", "Choose a valid audience.");
    }
    const audienceType = parseNoticeAudienceType(audRaw);
    const groupLabelRaw = (input.audienceGroupLabel ?? "").trim();
    const audienceGroupLabel =
      audienceType === "group" && groupLabelRaw !== "" ? groupLabelRaw.slice(0, 60) : null;

    if (audienceType === "group" && !audienceGroupLabel) {
      throw new HttpError(422, "invalid_input", "Enter a group label for group notices.");
    }

    const isPinned = input.isPinned === "1" || input.isPinned === "on" || input.isPinned === "true";
    const isStanding =
      input.isStanding === "1" || input.isStanding === "on" || input.isStanding === "true";
    const daysNum = Number((input.expiryDays ?? "30").trim());
    const expiryDays = Number.isInteger(daysNum) && daysNum >= 1 && daysNum <= 365 ? daysNum : 30;

    const nowIso = new Date().toISOString();
    const created = await db.system.notices.create({
      noticeUid: `notice_${randomBytes(8).toString("hex")}`,
      title,
      body,
      category,
      isPinned,
      isStanding,
      audienceType,
      audienceGroupLabel,
      authorParticipantId: null,
      authorName: user.name !== "" ? user.name : "Congregation",
      expiresAt: computeNoticeExpiresAt(isStanding, expiryDays),
      turnedOffAt: null,
      revision: randomBytes(16).toString("hex"),
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    return { noticeUid: created.noticeUid };
  },
);

export interface ToggleNoticePinInput {
  noticeUid: string;
}

export const toggleWorkspaceNoticePin = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: ToggleNoticePinInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const rows = await db.system.notices.list({
      where: { noticeUid: input.noticeUid.trim() },
      limit: 1,
    });
    const row = rows[0];
    if (!row || row.turnedOffAt) throw new HttpError(404, "not_found", "Notice not found.");
    const nextPinned = !row.isPinned;
    await db.system.notices.update(row.id, {
      isPinned: nextPinned,
      revision: randomBytes(16).toString("hex"),
      updatedAt: new Date().toISOString(),
    });
    return { noticeUid: row.noticeUid, isPinned: nextPinned };
  },
);

export interface TurnOffNoticeInput {
  noticeUid: string;
}

export const turnOffWorkspaceNotice = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: TurnOffNoticeInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const rows = await db.system.notices.list({
      where: { noticeUid: input.noticeUid.trim() },
      limit: 1,
    });
    const row = rows[0];
    if (!row) throw new HttpError(404, "not_found", "Notice not found.");
    const nowIso = new Date().toISOString();
    await db.system.notices.update(row.id, {
      turnedOffAt: nowIso,
      revision: randomBytes(16).toString("hex"),
      updatedAt: nowIso,
    });
    return { noticeUid: row.noticeUid };
  },
);

export interface SaveSpecialEventInput {
  eventType: string;
  label: string;
  startDate: string;
  endDate?: string;
  notes?: string;
  cancelsMidweek?: string;
  cancelsWeekend?: string;
  circuitOverseerName?: string;
  serviceTalkTitle?: string;
}

export const createWorkspaceSpecialEvent = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: SaveSpecialEventInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const typeRaw = input.eventType.trim();
    if (!isValidSpecialEventType(typeRaw)) {
      throw new HttpError(422, "invalid_input", "Choose a valid event type.");
    }
    const eventType = parseSpecialEventType(typeRaw);
    const label = input.label.trim();
    if (label === "" || label.length > 190) {
      throw new HttpError(422, "invalid_input", "Enter an event label (1 to 190 characters).");
    }
    const startDate = input.startDate.trim();
    const endDateRaw = (input.endDate ?? "").trim();
    const endDate = endDateRaw !== "" ? endDateRaw : startDate;
    if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate) || startDate > endDate) {
      throw new HttpError(422, "invalid_input", "Enter valid start and end dates (YYYY-MM-DD).");
    }

    const isCo = eventType === "circuit-visit";
    const cancelsMidweek = isCo
      ? false
      : input.cancelsMidweek === "1" ||
        input.cancelsMidweek === "on" ||
        input.cancelsMidweek === "true";
    const cancelsWeekend = isCo
      ? false
      : input.cancelsWeekend === "1" ||
        input.cancelsWeekend === "on" ||
        input.cancelsWeekend === "true";
    const notesTrim = (input.notes ?? "").trim();
    const coNameTrim = (input.circuitOverseerName ?? "").trim();
    const talkTrim = (input.serviceTalkTitle ?? "").trim();
    const nowIso = new Date().toISOString();

    const created = await db.system.special_events.create({
      eventUid: `event_${randomBytes(8).toString("hex")}`,
      eventType,
      label,
      startDate,
      endDate,
      notes: notesTrim !== "" ? notesTrim.slice(0, 2000) : null,
      circuitOverseerName: isCo && coNameTrim !== "" ? coNameTrim.slice(0, 190) : null,
      serviceTalkTitle: isCo && talkTrim !== "" ? talkTrim.slice(0, 500) : null,
      closingSongNumber: null,
      publicTalkTitle: null,
      concludingTalkTitle: null,
      weekendClosingSongNumber: null,
      cancelsMidweek,
      cancelsWeekend,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    return { eventUid: created.eventUid };
  },
);

export interface DeleteSpecialEventInput {
  eventUid: string;
}

export const deleteWorkspaceSpecialEvent = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: DeleteSpecialEventInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const rows = await db.system.special_events.list({
      where: { eventUid: input.eventUid.trim() },
      limit: 1,
    });
    const row = rows[0];
    if (!row) throw new HttpError(404, "not_found", "Special event not found.");
    await db.system.special_events.purge(row.id);
    return { deleted: true };
  },
);

export interface SaveAttendanceEntryInput {
  weekStart: string;
  kind: string;
  meetingDate: string;
  inPersonAttendance?: string;
  onlineAttendance?: string;
  skipped?: string;
  skipReason?: string;
}

export const saveWorkspaceAttendance = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: SaveAttendanceEntryInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const weekStart = input.weekStart.trim();
    const meetingDate = input.meetingDate.trim();
    const kindRaw = input.kind.trim();
    if (!isValidIsoDate(weekStart) || !isValidIsoDate(meetingDate)) {
      throw new HttpError(422, "invalid_input", "Invalid meeting date.");
    }
    if (kindRaw !== "midweek" && kindRaw !== "weekend") {
      throw new HttpError(422, "invalid_input", "Invalid meeting kind.");
    }
    const kind: AttendanceMeetingKind = kindRaw === "weekend" ? "weekend" : "midweek";
    const skipped = input.skipped === "1" || input.skipped === "on" || input.skipped === "true";
    const skipReasonTrim = (input.skipReason ?? "").trim();

    const ipRaw = (input.inPersonAttendance ?? "").trim();
    const onRaw = (input.onlineAttendance ?? "").trim();
    let inPersonAttendance: number | null = null;
    let onlineAttendance: number | null = null;
    if (!skipped && ipRaw !== "") {
      const n = Number(ipRaw);
      if (!Number.isInteger(n) || n < 0 || n > 2000) {
        throw new HttpError(422, "invalid_input", "In-person attendance must be 0 to 2000.");
      }
      inPersonAttendance = n;
    }
    if (!skipped && onRaw !== "") {
      const n = Number(onRaw);
      if (!Number.isInteger(n) || n < 0 || n > 2000) {
        throw new HttpError(422, "invalid_input", "Online attendance must be 0 to 2000.");
      }
      onlineAttendance = n;
    }
    const hasCounts = !skipped && (inPersonAttendance !== null || onlineAttendance !== null);
    const attendance = hasCounts ? (inPersonAttendance ?? 0) + (onlineAttendance ?? 0) : null;

    const recordKey = buildAttendanceRecordKey(weekStart, kind);
    const existingRows = await db.system.attendance_records.list({
      where: { recordKey },
      limit: 1,
    });
    const existing = existingRows[0];
    const nowIso = new Date().toISOString();

    const monthYear = Number(meetingDate.slice(0, 4));
    const monthNum = Number(meetingDate.slice(5, 7));
    const [settingsRows, events] = await Promise.all([
      db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
      db.system.special_events.list({
        where: {
          startDate: { lte: addDaysIso(meetingDate, 1) },
          endDate: { gte: addDaysIso(meetingDate, -1) },
        },
        limit: 10,
      }),
    ]);
    const settings = settingsRows[0];
    const slots = computeMeetingSlotsForMonth({
      month: monthNum,
      year: monthYear,
      midweekDay: settings ? settings.midweekMeetingDay : "thursday",
      weekendDay: settings ? settings.weekendMeetingDay : "sunday",
      events,
      records: [],
    });
    let isCircuitVisit = false;
    for (let i = 0; i < slots.length; i += 1) {
      const s = slots[i];
      if (s && s.weekStart === weekStart && s.kind === kind) {
        isCircuitVisit = s.circuitVisit;
        break;
      }
    }

    if (existing) {
      await db.system.attendance_records.update(existing.id, {
        meetingDate,
        attendance,
        inPersonAttendance,
        onlineAttendance,
        skipped,
        skipReason: skipped && skipReasonTrim !== "" ? skipReasonTrim.slice(0, 240) : null,
        circuitVisit: isCircuitVisit,
        updatedAt: nowIso,
      });
    } else {
      await db.system.attendance_records.create({
        recordKey,
        weekStart,
        kind,
        meetingDate,
        attendance,
        inPersonAttendance,
        onlineAttendance,
        skipped,
        skipReason: skipped && skipReasonTrim !== "" ? skipReasonTrim.slice(0, 240) : null,
        circuitVisit: isCircuitVisit,
        updatedAt: nowIso,
      });
    }
    return { recordKey, attendance };
  },
);

export interface SaveMemorialInput {
  year: string;
  eventDate: string;
  inPersonAttendance?: string;
  onlineAttendance?: string;
  partakers?: string;
}

export const saveWorkspaceMemorial = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: SaveMemorialInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const year = Number(input.year.trim());
    const eventDate = input.eventDate.trim();
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      throw new HttpError(422, "invalid_input", "Enter a valid year.");
    }
    if (!isValidIsoDate(eventDate) || !eventDate.startsWith(`${String(year)}-`)) {
      throw new HttpError(422, "invalid_input", `Memorial date must be inside ${String(year)}.`);
    }

    const ipRaw = (input.inPersonAttendance ?? "").trim();
    const onRaw = (input.onlineAttendance ?? "").trim();
    const pkRaw = (input.partakers ?? "").trim();
    const inPersonAttendance = ipRaw !== "" ? Number(ipRaw) : null;
    const onlineAttendance = onRaw !== "" ? Number(onRaw) : null;
    const partakers = pkRaw !== "" ? Number(pkRaw) : null;

    if (
      (inPersonAttendance !== null &&
        (!Number.isInteger(inPersonAttendance) || inPersonAttendance < 0)) ||
      (onlineAttendance !== null &&
        (!Number.isInteger(onlineAttendance) || onlineAttendance < 0)) ||
      (partakers !== null && (!Number.isInteger(partakers) || partakers < 0))
    ) {
      throw new HttpError(422, "invalid_input", "Counts must be whole numbers of 0 or more.");
    }

    const attendance =
      inPersonAttendance !== null || onlineAttendance !== null
        ? (inPersonAttendance ?? 0) + (onlineAttendance ?? 0)
        : null;
    if (partakers !== null && attendance !== null && partakers > attendance) {
      throw new HttpError(422, "invalid_input", "Partakers cannot exceed total attendance.");
    }

    const existingRows = await db.system.memorial_attendance.list({ where: { year }, limit: 1 });
    const existing = existingRows[0];
    const nowIso = new Date().toISOString();
    if (existing) {
      await db.system.memorial_attendance.update(existing.id, {
        eventDate,
        inPersonAttendance,
        onlineAttendance,
        attendance,
        partakers,
        updatedAt: nowIso,
      });
    } else {
      await db.system.memorial_attendance.create({
        year,
        eventDate,
        inPersonAttendance,
        onlineAttendance,
        attendance,
        partakers,
        updatedAt: nowIso,
      });
    }
    return { year, attendance };
  },
);

export interface SaveWorkspaceServiceReportInput {
  participantUid: string;
  month: string;
  year: string;
  sharedInMinistry?: string;
  auxiliaryPioneer?: string;
  bibleStudies?: string;
  hours?: string;
  creditHours?: string;
  remarks?: string;
}

export const saveWorkspaceServiceReport = mutation(
  { access: "admin", rateLimit: "60/min" },
  async ({ db, user }, input: SaveWorkspaceServiceReportInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const participantUid = input.participantUid.trim();
    const month = Number(input.month.trim());
    const year = Number(input.year.trim());
    if (
      !Number.isInteger(month) ||
      month < 1 ||
      month > 12 ||
      !Number.isInteger(year) ||
      year < 2000
    ) {
      throw new HttpError(422, "invalid_input", "Provide a valid month and year.");
    }

    const pRows = await db.system.participants.list({ where: { participantUid }, limit: 1 });
    const participant = pRows[0];
    if (!participant) throw new HttpError(404, "not_found", "Participant not found.");

    const sharedInMinistry =
      input.sharedInMinistry === "1" ||
      input.sharedInMinistry === "on" ||
      input.sharedInMinistry === "true";
    const auxiliaryPioneer =
      input.auxiliaryPioneer === "1" ||
      input.auxiliaryPioneer === "on" ||
      input.auxiliaryPioneer === "true";
    const studiesRaw = (input.bibleStudies ?? "").trim();
    const bibleStudies = studiesRaw !== "" ? Number(studiesRaw) : 0;
    if (!Number.isInteger(bibleStudies) || bibleStudies < 0 || bibleStudies > 200) {
      throw new HttpError(422, "invalid_input", "Bible studies must be a whole number.");
    }

    const hoursStr = (input.hours ?? "").trim();
    const hoursOpt = hoursToTenths(hoursStr !== "" ? Number(hoursStr) : null);
    if (!hoursOpt.ok) throw new HttpError(422, "invalid_input", "Hours must be 0 to 744.");

    const creditStr = (input.creditHours ?? "").trim();
    const creditOpt = hoursToTenths(creditStr !== "" ? Number(creditStr) : null);
    if (!creditOpt.ok) throw new HttpError(422, "invalid_input", "Credit hours must be 0 to 744.");

    const rawRemarks = (input.remarks ?? "").trim();
    const remarks = rawRemarks !== "" ? rawRemarks.slice(0, 1000) : null;
    const reportKey = buildReportKey(participant.participantUid, year, month);
    const existingRows = await db.system.service_reports.list({ where: { reportKey }, limit: 1 });
    const existing = existingRows[0];
    const nowIso = new Date().toISOString();

    if (existing) {
      await db.system.service_reports.update(existing.id, {
        sharedInMinistry,
        bibleStudies,
        auxiliaryPioneer,
        hoursTenths: hoursOpt.value,
        creditHoursTenths: creditOpt.value,
        remarks,
        submittedBy: "congregation",
        locked: true,
        updatedAt: nowIso,
      });
    } else {
      await db.system.service_reports.create({
        reportKey,
        participantId: participant.id,
        participantUid: participant.participantUid,
        month,
        year,
        sharedInMinistry,
        bibleStudies,
        auxiliaryPioneer,
        hoursTenths: hoursOpt.value,
        creditHoursTenths: creditOpt.value,
        remarks,
        submittedBy: "congregation",
        submittedByParticipantId: null,
        locked: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }
    return { reportKey };
  },
);

export interface MarkBranchReportSentInput {
  month: string;
  year: string;
  lateReportCount?: string;
}

export const markBranchReportSent = mutation(
  { access: "admin", rateLimit: "20/min" },
  async ({ db, user }, input: MarkBranchReportSentInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const month = Number(input.month.trim());
    const year = Number(input.year.trim());
    if (
      !Number.isInteger(month) ||
      month < 1 ||
      month > 12 ||
      !Number.isInteger(year) ||
      year < 2000
    ) {
      throw new HttpError(422, "invalid_input", "Provide a valid month and year.");
    }
    const lateRaw = (input.lateReportCount ?? "0").trim();
    const lateNum = Number(lateRaw);
    const lateReportCount = Number.isInteger(lateNum) && lateNum >= 0 ? lateNum : 0;

    const periodKey = buildPeriodKey(year, month);
    const [existingRows, reportRows] = await Promise.all([
      db.system.branch_report_submissions.list({ where: { periodKey }, limit: 1 }),
      db.system.service_reports.list({ where: { year, month }, limit: 500 }),
    ]);
    const nowIso = new Date().toISOString();
    const existing = existingRows[0];
    if (existing) {
      await db.system.branch_report_submissions.update(existing.id, {
        state: "sent",
        sentAt: nowIso,
        sentReportCount: reportRows.length,
        lateReportCount,
        updatedAt: nowIso,
      });
    } else {
      await db.system.branch_report_submissions.create({
        periodKey,
        month,
        year,
        state: "sent",
        sentAt: nowIso,
        sentReportCount: reportRows.length,
        lateReportCount,
        updatedAt: nowIso,
      });
    }
    return { periodKey, sentReportCount: reportRows.length };
  },
);

export interface CreateHallMaintenanceCardInput {
  code: string;
  title: string;
  category?: string;
  frequencyMonths?: string;
  isHighRisk?: string;
  checklistLines?: string;
}

export const createHallMaintenanceCard = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: CreateHallMaintenanceCardInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const code = input.code.trim().toUpperCase();
    const title = input.title.trim();
    if (code === "" || code.length > 32) {
      throw new HttpError(422, "invalid_input", "Enter a short card code (1 to 32 characters).");
    }
    if (title === "" || title.length > 240) {
      throw new HttpError(422, "invalid_input", "Enter a card title (1 to 240 characters).");
    }
    const categoryRaw = (input.category ?? "general").trim().toLowerCase();
    const category = categoryRaw !== "" ? categoryRaw.slice(0, 32) : "general";
    const freqNum = Number((input.frequencyMonths ?? "12").trim());
    const frequencyMonths =
      Number.isInteger(freqNum) && freqNum >= 1 && freqNum <= 120 ? freqNum : 12;
    const isHighRisk =
      input.isHighRisk === "1" || input.isHighRisk === "on" || input.isHighRisk === "true";

    const settingsRows = await db.system.workspace_settings.list({
      where: { singletonKey: "default" },
      limit: 1,
    });
    const settings = settingsRows[0];
    const ownSlug = settings
      ? settings.congregationName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "") || "our-cong"
      : "our-cong";
    const peers = await db.system.hall_bridge_peers.list({ limit: 5 });
    const activePeer = peers.find((p) => !p.revokedAt);
    const hallUid = activePeer ? activePeer.hallUid : `hall_${ownSlug}`;

    const rawLines = (input.checklistLines ?? "").split("\n");
    const items: { id: string; text: string }[] = [];
    for (let i = 0; i < rawLines.length; i += 1) {
      const line = (rawLines[i] ?? "").trim();
      if (line !== "") {
        items.push({ id: `s1-i${items.length + 1}`, text: line.slice(0, 240) });
      }
    }
    const checklistJson =
      items.length > 0 ? JSON.stringify([{ id: "s1", heading: "Checklist", items }]) : "[]";
    const nowIso = new Date().toISOString();
    const bridgeCardId = `card_${randomBytes(6).toString("hex")}`;

    await db.system.hall_bridge_cards.create({
      bridgeCardId,
      hallUid,
      code,
      title,
      category,
      frequencyMonths,
      scheduledMonthsJson: "[]",
      isHighRisk,
      defaultHolderPeerId: ownSlug,
      remindersJson: "[]",
      checklistJson,
      active: true,
      sortOrder: 0,
      rowVersion: 1,
      updatedAtIso: nowIso,
    });
    return { bridgeCardId, code };
  },
);

export interface CreateHallMaintenanceAssignmentInput {
  bridgeCardId: string;
  scheduledMonth: string;
  dueDate?: string;
  holderPeerId?: string;
}

export const createHallMaintenanceAssignment = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: CreateHallMaintenanceAssignmentInput) => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const bridgeCardId = input.bridgeCardId.trim();
    const scheduledMonth = input.scheduledMonth.trim();
    const dueDateRaw = (input.dueDate ?? "").trim();
    if (!/^\d{4}-\d{2}$/.test(scheduledMonth)) {
      throw new HttpError(422, "invalid_input", "scheduledMonth must be YYYY-MM.");
    }
    if (dueDateRaw !== "" && !isValidIsoDate(dueDateRaw)) {
      throw new HttpError(422, "invalid_input", "dueDate must be YYYY-MM-DD.");
    }
    const cardRows = await db.system.hall_bridge_cards.list({
      where: { bridgeCardId },
      limit: 1,
    });
    const card = cardRows[0];
    if (!card || !card.active) {
      throw new HttpError(404, "not_found", "Active maintenance card not found.");
    }
    const requestedHolder = (input.holderPeerId ?? "").trim().toLowerCase();
    const holderPeerId = requestedHolder !== "" ? requestedHolder : card.defaultHolderPeerId;
    const bridgeAssignmentId = `asg_${randomBytes(8).toString("hex")}`;
    const nowIso = new Date().toISOString();

    await db.system.hall_bridge_assignments.create({
      bridgeAssignmentId,
      hallUid: card.hallUid,
      bridgeCardId: card.bridgeCardId,
      code: card.code,
      scheduledMonth,
      dueDate: dueDateRaw !== "" ? dueDateRaw : null,
      holderPeerId,
      previousHolderPeerId: null,
      status: "assigned",
      checklistStateJson: "{}",
      completedDate: null,
      durationMinutes: null,
      volunteerCount: null,
      repairNotes: "",
      completedAtIso: null,
      recordedAtIso: null,
      rowVersion: 1,
      updatedAtIso: nowIso,
    });
    return { bridgeAssignmentId };
  },
);

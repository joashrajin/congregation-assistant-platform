import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  buildAttendanceRecordKey,
  canAccessAttendance,
  computeMeetingSlotsForMonth,
  type AttendanceMeetingKind,
  type AttendanceRecordLike,
} from "../../../../lib/mobile-attendance";
import { buildMobileBatchRanges } from "../../../../lib/mobile-batch";
import { addDaysIso, mondayOfDate } from "../../../../lib/mobile-hall-duties";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../lib/mobile-http";

export const access = "anyone";

const MAX_ATTENDANCE_TOTAL = 2000;
const SKIP_REASON_MAX = 240;

interface AttendanceCounts {
  attendance: number | null;
  inPersonAttendance: number | null;
  onlineAttendance: number | null;
  skipped: boolean;
  skipReason: string | null;
}

interface ExistingAttendanceRow {
  id: number;
  recordKey: string;
  attendance: number | null;
  inPersonAttendance: number | null;
  onlineAttendance: number | null;
  skipped: boolean;
  skipReason: string | null;
}

interface SlotRow {
  kind: AttendanceMeetingKind;
  weekStart: string;
  date: string;
  circuitVisit: boolean;
}

interface PendingAttendanceWrite {
  recordKey: string;
  weekStart: string;
  kind: AttendanceMeetingKind;
  meetingDate: string;
  attendance: number | null;
  inPersonAttendance: number | null;
  onlineAttendance: number | null;
  skipped: boolean;
  skipReason: string | null;
  circuitVisit: boolean;
  existingId: number | null;
}

function parseMonthYear(
  monthRaw: string | null | undefined,
  yearRaw: string | null | undefined,
  todayIso: string,
): { ok: boolean; month: number; year: number } {
  const defaultYear = Number(todayIso.slice(0, 4));
  const defaultMonth = Number(todayIso.slice(5, 7));
  const month =
    monthRaw && monthRaw.trim() !== "" ? Number(monthRaw.trim()) : defaultMonth;
  const year =
    yearRaw && yearRaw.trim() !== "" ? Number(yearRaw.trim()) : defaultYear;
  if (
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12 ||
    !Number.isInteger(year) ||
    year < 2000 ||
    year > 2100
  ) {
    return { ok: false, month: defaultMonth, year: defaultYear };
  }
  return { ok: true, month, year };
}

function parseOptionalCount(raw: unknown): { ok: boolean; value: number | null } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > MAX_ATTENDANCE_TOTAL) {
    return { ok: false, value: null };
  }
  return { ok: true, value: raw };
}

function countsMatch(existing: AttendanceCounts, expectedObj: Record<string, unknown>): boolean {
  const expAtt = expectedObj.attendance === undefined ? existing.attendance : expectedObj.attendance;
  const expInPerson =
    expectedObj.inPersonAttendance === undefined
      ? existing.inPersonAttendance
      : expectedObj.inPersonAttendance;
  const expOnline =
    expectedObj.onlineAttendance === undefined
      ? existing.onlineAttendance
      : expectedObj.onlineAttendance;
  const expSkipped = expectedObj.skipped === undefined ? existing.skipped : expectedObj.skipped;
  const expReason =
    expectedObj.skipReason === undefined
      ? existing.skipReason
      : expectedObj.skipReason === null
        ? null
        : typeof expectedObj.skipReason === "string"
          ? expectedObj.skipReason.trim() || null
          : expectedObj.skipReason;

  return (
    expAtt === existing.attendance &&
    expInPerson === existing.inPersonAttendance &&
    expOnline === existing.onlineAttendance &&
    expSkipped === existing.skipped &&
    expReason === existing.skipReason
  );
}

function findMemorialHint(
  year: number,
  month: number,
  todayIso: string,
  events: { eventType: string; startDate: string }[],
  memorialDate: string | null,
): { year: number; date: string } | null {
  let evDate = memorialDate;
  if (!evDate) {
    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      if (!ev) continue;
      if (ev.eventType === "memorial" && ev.startDate.startsWith(`${String(year)}-`)) {
        evDate = ev.startDate;
        break;
      }
    }
  }
  if (!evDate) return null;
  const monthPrefix = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
  if (!evDate.startsWith(monthPrefix)) return null;
  const weekMonday = mondayOfDate(evDate);
  if (todayIso < weekMonday) return null;
  return { year, date: evDate };
}

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/attendance",
    requiredScopes: ["attendance:read", "schedule:read", "assignments:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (!canAccessAttendance(device.scopes, device.participantRoleKind, "attendance:read")) {
    return mobileError(403, "mobile_scope_denied", "This device cannot view attendance.");
  }

  const today = new Date().toISOString().slice(0, 10);
  const parsed = parseMonthYear(request.query.get("month"), request.query.get("year"), today);
  if (!parsed.ok) {
    return mobileError(400, "invalid_request", "Provide valid month (1-12) and year.");
  }

  const monthPrefix = `${String(parsed.year).padStart(4, "0")}-${String(parsed.month).padStart(2, "0")}`;
  const rangeStart = addDaysIso(`${monthPrefix}-01`, -7);
  const rangeEnd = addDaysIso(`${monthPrefix}-28`, 10);

  const [settingsRows, events, records, memorialRows] = await Promise.all([
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.special_events.list({
      where: { startDate: { lte: rangeEnd }, endDate: { gte: rangeStart } },
      limit: 100,
    }),
    db.system.attendance_records.list({
      where: { meetingDate: { gte: rangeStart, lte: rangeEnd } },
      limit: 60,
    }),
    db.system.memorial_attendance.list({ where: { year: parsed.year }, limit: 1 }),
  ]);

  const settings = settingsRows[0];
  const midweekDay = settings ? settings.midweekMeetingDay : "thursday";
  const weekendDay = settings ? settings.weekendMeetingDay : "sunday";

  const meetings = computeMeetingSlotsForMonth({
    month: parsed.month,
    year: parsed.year,
    midweekDay,
    weekendDay,
    events,
    records,
  });

  const memorialRec = memorialRows[0];
  const memorialHint = findMemorialHint(
    parsed.year,
    parsed.month,
    today,
    events,
    memorialRec ? memorialRec.eventDate : null,
  );

  const body: Record<string, unknown> = {
    month: parsed.month,
    year: parsed.year,
    meetings,
    graphs: true,
    split: true,
  };
  if (memorialHint) {
    body.memorial = memorialHint;
  }

  return mobileJson(200, body);
}

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "PUT",
    routePath: "/clm-mobile/v1/attendance",
    requiredScopes: ["attendance:write", "schedule:read", "assignments:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (!canAccessAttendance(device.scopes, device.participantRoleKind, "attendance:write")) {
    return mobileError(403, "mobile_scope_denied", "This device cannot edit attendance.");
  }

  const payload = parseJsonObject(request.body);
  if (!payload) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const today = new Date().toISOString().slice(0, 10);
  const monthVal = typeof payload.month === "number" ? String(payload.month) : null;
  const yearVal = typeof payload.year === "number" ? String(payload.year) : null;
  const parsed = parseMonthYear(monthVal, yearVal, today);
  if (!parsed.ok) {
    return mobileError(400, "invalid_request", "Provide valid month (1-12) and year.");
  }

  const rawMeetings = payload.meetings;
  if (!Array.isArray(rawMeetings)) {
    return mobileError(400, "invalid_request", "meetings must be an array.");
  }
  const meetingsList: unknown[] = rawMeetings as unknown[];

  const monthPrefix = `${String(parsed.year).padStart(4, "0")}-${String(parsed.month).padStart(2, "0")}`;
  const rangeStart = addDaysIso(`${monthPrefix}-01`, -7);
  const rangeEnd = addDaysIso(`${monthPrefix}-28`, 10);

  const [settingsRows, events, existingRecords, memorialRows] = await Promise.all([
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.special_events.list({
      where: { startDate: { lte: rangeEnd }, endDate: { gte: rangeStart } },
      limit: 100,
    }),
    db.system.attendance_records.list({
      where: { meetingDate: { gte: rangeStart, lte: rangeEnd } },
      limit: 60,
    }),
    db.system.memorial_attendance.list({ where: { year: parsed.year }, limit: 1 }),
  ]);

  const settings = settingsRows[0];
  const midweekDay = settings ? settings.midweekMeetingDay : "thursday";
  const weekendDay = settings ? settings.weekendMeetingDay : "sunday";

  const slots = computeMeetingSlotsForMonth({
    month: parsed.month,
    year: parsed.year,
    midweekDay,
    weekendDay,
    events,
    records: existingRecords,
  });

  const existingByKey: Record<string, ExistingAttendanceRow> = {};
  for (let i = 0; i < existingRecords.length; i += 1) {
    const rec = existingRecords[i];
    if (rec) existingByKey[`r:${rec.recordKey}`] = rec;
  }

  const slotByKey: Record<string, SlotRow> = {};
  for (let i = 0; i < slots.length; i += 1) {
    const s = slots[i];
    if (s) slotByKey[`s:${buildAttendanceRecordKey(s.weekStart, s.kind)}`] = s;
  }

  const pendingWrites: PendingAttendanceWrite[] = [];

  for (let i = 0; i < meetingsList.length; i += 1) {
    const item = meetingsList[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return mobileError(400, "invalid_request", "Each meeting entry must be an object.");
    }
    const entry = item as Record<string, unknown>;
    const kindRaw = typeof entry.kind === "string" ? entry.kind.trim() : "";
    const weekStart = typeof entry.weekStart === "string" ? entry.weekStart.trim() : "";
    if ((kindRaw !== "midweek" && kindRaw !== "weekend") || weekStart.length !== 10) {
      return mobileError(400, "invalid_request", "Each meeting needs a valid kind and weekStart.");
    }
    const kind: AttendanceMeetingKind = kindRaw === "weekend" ? "weekend" : "midweek";
    const key = buildAttendanceRecordKey(weekStart, kind);
    const slotKey = `s:${key}`;
    const slot = Object.hasOwn(slotByKey, slotKey) ? slotByKey[slotKey] : undefined;
    if (!slot) {
      return mobileError(400, "invalid_request", `Meeting ${key} is not in ${monthPrefix}.`);
    }

    const existingKey = `r:${key}`;
    const existing = Object.hasOwn(existingByKey, existingKey) ? existingByKey[existingKey] : undefined;

    if (entry.expected && typeof entry.expected === "object" && !Array.isArray(entry.expected)) {
      const currentCounts: AttendanceCounts = existing
        ? {
            attendance: existing.attendance,
            inPersonAttendance: existing.inPersonAttendance,
            onlineAttendance: existing.onlineAttendance,
            skipped: existing.skipped,
            skipReason: existing.skipReason,
          }
        : {
            attendance: null,
            inPersonAttendance: null,
            onlineAttendance: null,
            skipped: false,
            skipReason: null,
          };
      if (!countsMatch(currentCounts, entry.expected as Record<string, unknown>)) {
        return mobileError(
          409,
          "attendance_changed",
          "Attendance was updated by someone else. Reload and try again.",
        );
      }
    }

    const skipped = entry.skipped === true;
    const skipReasonRaw =
      typeof entry.skipReason === "string" ? entry.skipReason.trim() : "";
    if (skipReasonRaw.length > SKIP_REASON_MAX) {
      return mobileError(400, "invalid_request", "Skip reason is too long.");
    }
    const skipReason = skipped && skipReasonRaw !== "" ? skipReasonRaw : null;

    const inPersonOpt = parseOptionalCount(entry.inPersonAttendance);
    const onlineOpt = parseOptionalCount(entry.onlineAttendance);
    const totalOpt = parseOptionalCount(entry.attendance);
    if (!inPersonOpt.ok || !onlineOpt.ok || !totalOpt.ok) {
      return mobileError(
        400,
        "attendance_total_too_high",
        `Attendance counts must be integers between 0 and ${MAX_ATTENDANCE_TOTAL}.`,
      );
    }

    let inPersonAttendance = skipped ? null : inPersonOpt.value;
    let onlineAttendance = skipped ? null : onlineOpt.value;
    let attendance = skipped ? null : totalOpt.value;

    if (!skipped && (inPersonAttendance !== null || onlineAttendance !== null)) {
      const computed = (inPersonAttendance ?? 0) + (onlineAttendance ?? 0);
      if (computed > MAX_ATTENDANCE_TOTAL) {
        return mobileError(
          400,
          "attendance_total_too_high",
          `Combined attendance cannot exceed ${MAX_ATTENDANCE_TOTAL}.`,
        );
      }
      if (attendance === null || attendance !== computed) {
        attendance = computed;
      }
    }

    pendingWrites.push({
      recordKey: key,
      weekStart,
      kind,
      meetingDate: slot.date,
      attendance,
      inPersonAttendance,
      onlineAttendance,
      skipped,
      skipReason,
      circuitVisit: slot.circuitVisit,
      existingId: existing ? existing.id : null,
    });
  }

  // Coalesce duplicate recordKey entries (keeping the last entry for each key)
  // so parallel writes never race on the same row or recordKey.
  const lastIndexByKey: Record<string, number> = {};
  for (let i = 0; i < pendingWrites.length; i += 1) {
    const w = pendingWrites[i];
    if (w) lastIndexByKey[`r:${w.recordKey}`] = i;
  }

  const coalescedWrites: PendingAttendanceWrite[] = [];
  for (let i = 0; i < pendingWrites.length; i += 1) {
    const w = pendingWrites[i];
    if (!w) continue;
    if (lastIndexByKey[`r:${w.recordKey}`] !== i) continue;
    coalescedWrites.push(w);
  }

  const nowIso = new Date().toISOString();
  const ranges = buildMobileBatchRanges(coalescedWrites.length);
  for (let r = 0; r < ranges.length; r += 1) {
    const range = ranges[r];
    if (!range) continue;
    const batch: Promise<unknown>[] = [];
    for (let i = range.start; i < range.end; i += 1) {
      const w = coalescedWrites[i];
      if (!w) continue;
      if (w.existingId !== null) {
        batch.push(
          db.system.attendance_records.update(w.existingId, {
            meetingDate: w.meetingDate,
            attendance: w.attendance,
            inPersonAttendance: w.inPersonAttendance,
            onlineAttendance: w.onlineAttendance,
            skipped: w.skipped,
            skipReason: w.skipReason,
            circuitVisit: w.circuitVisit,
            updatedAt: nowIso,
          }),
        );
      } else {
        batch.push(
          db.system.attendance_records.create({
            recordKey: w.recordKey,
            weekStart: w.weekStart,
            kind: w.kind,
            meetingDate: w.meetingDate,
            attendance: w.attendance,
            inPersonAttendance: w.inPersonAttendance,
            onlineAttendance: w.onlineAttendance,
            skipped: w.skipped,
            skipReason: w.skipReason,
            circuitVisit: w.circuitVisit,
            updatedAt: nowIso,
          }),
        );
      }
    }
    if (batch.length > 0) {
      await Promise.all(batch);
    }
  }

  const writtenByKey: Record<string, AttendanceRecordLike> = {};
  for (let i = 0; i < coalescedWrites.length; i += 1) {
    const w = coalescedWrites[i];
    if (!w) continue;
    writtenByKey[`r:${w.recordKey}`] = {
      recordKey: w.recordKey,
      weekStart: w.weekStart,
      kind: w.kind,
      meetingDate: w.meetingDate,
      attendance: w.attendance,
      inPersonAttendance: w.inPersonAttendance,
      onlineAttendance: w.onlineAttendance,
      skipped: w.skipped,
      skipReason: w.skipReason,
      circuitVisit: w.circuitVisit,
    };
  }

  const mergedRecords: AttendanceRecordLike[] = [];
  const includedKeys: Record<string, true> = {};
  for (let i = 0; i < existingRecords.length; i += 1) {
    const rec = existingRecords[i];
    if (!rec) continue;
    const mapKey = `r:${rec.recordKey}`;
    includedKeys[mapKey] = true;
    const updated = Object.hasOwn(writtenByKey, mapKey) ? writtenByKey[mapKey] : undefined;
    if (updated) {
      mergedRecords.push(updated);
    } else {
      mergedRecords.push({
        recordKey: rec.recordKey,
        weekStart: rec.weekStart,
        kind: rec.kind,
        meetingDate: rec.meetingDate,
        attendance: rec.attendance,
        inPersonAttendance: rec.inPersonAttendance,
        onlineAttendance: rec.onlineAttendance,
        skipped: rec.skipped,
        skipReason: rec.skipReason,
        circuitVisit: rec.circuitVisit,
      });
    }
  }
  for (let i = 0; i < coalescedWrites.length; i += 1) {
    const w = coalescedWrites[i];
    if (!w) continue;
    const mapKey = `r:${w.recordKey}`;
    if (Object.hasOwn(includedKeys, mapKey)) continue;
    const created = writtenByKey[mapKey];
    if (created) {
      mergedRecords.push(created);
    }
  }

  const freshMeetings = computeMeetingSlotsForMonth({
    month: parsed.month,
    year: parsed.year,
    midweekDay,
    weekendDay,
    events,
    records: mergedRecords,
  });

  const memorialRec = memorialRows[0];
  const memorialHint = findMemorialHint(
    parsed.year,
    parsed.month,
    today,
    events,
    memorialRec ? memorialRec.eventDate : null,
  );

  const response: Record<string, unknown> = {
    month: parsed.month,
    year: parsed.year,
    meetings: freshMeetings,
    graphs: true,
    split: true,
  };
  if (memorialHint) {
    response.memorial = memorialHint;
  }

  return mobileJson(200, response);
}

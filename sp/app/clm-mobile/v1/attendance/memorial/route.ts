import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { canAccessAttendance } from "../../../../../lib/mobile-attendance";
import { isValidIsoDate } from "../../../../../lib/mobile-auth";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";

export const access = "anyone";

const MAX_MEMORIAL_ATTENDANCE = 5000;

function canWriteMemorialPartakers(mode: string, roleKind: string): boolean {
  return mode === "admin" && (roleKind === "coordinator" || roleKind === "secretary");
}

function parseOptionalInt(raw: unknown, max: number): { ok: boolean; value: number | null } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > max) {
    return { ok: false, value: null };
  }
  return { ok: true, value: raw };
}

async function buildMemorialResponse(
  db: RouteCtx["db"],
  year: number,
  today: string,
  canWritePartakers: boolean,
) {
  const [memorialRows, allEvents] = await Promise.all([
    db.system.memorial_attendance.list({ orderBy: { year: "desc" }, limit: 15 }),
    db.system.special_events.list({
      where: {
        eventType: "memorial",
        startDate: { gte: `${String(year)}-01-01`, lte: `${String(year)}-12-31` },
      },
      limit: 1,
    }),
  ]);

  let current: {
    id: number;
    year: number;
    eventDate: string;
    inPersonAttendance: number | null;
    onlineAttendance: number | null;
    attendance: number | null;
    partakers: number | null;
  } | null = null;
  const previous: {
    year: number;
    date: string;
    inPersonAttendance: number | null;
    onlineAttendance: number | null;
    attendance: number | null;
    partakers: number | null;
  }[] = [];

  for (let i = 0; i < memorialRows.length; i += 1) {
    const row = memorialRows[i];
    if (!row) continue;
    if (row.year === year) {
      current = row;
    } else if (row.year < year && previous.length < 10) {
      previous.push({
        year: row.year,
        date: row.eventDate,
        inPersonAttendance: row.inPersonAttendance,
        onlineAttendance: row.onlineAttendance,
        attendance: row.attendance,
        partakers: row.partakers,
      });
    }
  }

  const memorialEvent = allEvents[0];
  const eventDate = memorialEvent ? memorialEvent.startDate : null;
  const effectiveDate = current ? current.eventDate : eventDate;
  const dateFromEvent = eventDate !== null && effectiveDate === eventDate;

  return {
    today,
    year,
    date: effectiveDate,
    dateFromEvent,
    inPersonAttendance: current ? current.inPersonAttendance : null,
    onlineAttendance: current ? current.onlineAttendance : null,
    attendance: current ? current.attendance : null,
    partakers: current ? current.partakers : null,
    canWritePartakers,
    previous,
  };
}

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/attendance/memorial",
    requiredScopes: ["attendance:read", "schedule:read", "assignments:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (!canAccessAttendance(device.scopes, device.participantRoleKind, "attendance:read")) {
    return mobileError(403, "mobile_scope_denied", "This device cannot view Memorial attendance.");
  }
  const today = new Date().toISOString().slice(0, 10);
  const yearRaw = (request.query.get("year") ?? "").trim();
  const year = yearRaw !== "" ? Number(yearRaw) : Number(today.slice(0, 4));
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    return mobileError(400, "invalid_request", "Provide a valid year.");
  }

  const canWrite = canWriteMemorialPartakers(device.mode, device.participantRoleKind);
  const response = await buildMemorialResponse(db, year, today, canWrite);
  return mobileJson(200, response);
}

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "PUT",
    routePath: "/clm-mobile/v1/attendance/memorial",
    requiredScopes: ["attendance:write", "schedule:read", "assignments:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (!canAccessAttendance(device.scopes, device.participantRoleKind, "attendance:write")) {
    return mobileError(403, "mobile_scope_denied", "This device cannot edit Memorial attendance.");
  }
  const payload = parseJsonObject(request.body);
  if (!payload) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const today = new Date().toISOString().slice(0, 10);
  const year = typeof payload.year === "number" ? payload.year : Number(today.slice(0, 4));
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    return mobileError(400, "invalid_request", "Provide a valid year.");
  }

  const dateRaw = typeof payload.date === "string" ? payload.date.trim() : "";
  if (dateRaw === "" || !isValidIsoDate(dateRaw)) {
    return mobileError(400, "memorial_date_required", "Enter the date of the Memorial.");
  }
  if (!dateRaw.startsWith(`${String(year)}-`)) {
    return mobileError(
      400,
      "memorial_date_outside_year",
      `Memorial date must be within ${String(year)}.`,
    );
  }
  if (dateRaw > today) {
    return mobileError(400, "memorial_not_held_yet", "The Memorial has not been held yet.");
  }

  const inPersonOpt = parseOptionalInt(payload.inPersonAttendance, MAX_MEMORIAL_ATTENDANCE);
  const onlineOpt = parseOptionalInt(payload.onlineAttendance, MAX_MEMORIAL_ATTENDANCE);
  const partakersOpt = parseOptionalInt(payload.partakers, MAX_MEMORIAL_ATTENDANCE);
  if (!inPersonOpt.ok || !onlineOpt.ok) {
    return mobileError(
      400,
      "attendance_total_too_high",
      `Attendance counts must be integers between 0 and ${MAX_MEMORIAL_ATTENDANCE}.`,
    );
  }
  if (!partakersOpt.ok) {
    return mobileError(
      400,
      "memorial_partakers_too_many",
      "Partakers count is invalid.",
    );
  }

  const existingRows = await db.system.memorial_attendance.list({ where: { year }, limit: 1 });
  const existing = existingRows[0];

  if (payload.expected && typeof payload.expected === "object" && !Array.isArray(payload.expected)) {
    const exp = payload.expected as Record<string, unknown>;
    const curDate = existing ? existing.eventDate : null;
    const curInPerson = existing ? existing.inPersonAttendance : null;
    const curOnline = existing ? existing.onlineAttendance : null;
    const curPartakers = existing ? existing.partakers : null;

    if (
      (exp.date !== undefined && exp.date !== curDate) ||
      (exp.inPersonAttendance !== undefined && exp.inPersonAttendance !== curInPerson) ||
      (exp.onlineAttendance !== undefined && exp.onlineAttendance !== curOnline) ||
      (exp.partakers !== undefined && exp.partakers !== curPartakers)
    ) {
      return mobileError(
        409,
        "attendance_changed",
        "Memorial attendance was updated elsewhere. Reload and try again.",
      );
    }
  }

  const canWritePartakers = canWriteMemorialPartakers(device.mode, device.participantRoleKind);
  const existingPartakers = existing ? existing.partakers : null;
  let nextPartakers = existingPartakers;
  if (Object.hasOwn(payload, "partakers")) {
    if (partakersOpt.value !== existingPartakers && !canWritePartakers) {
      return mobileError(
        403,
        "memorial_partakers_forbidden",
        "Only the Coordinator or Secretary can enter the number of partakers.",
      );
    }
    nextPartakers = partakersOpt.value;
  }

  const inPersonAttendance = inPersonOpt.value;
  const onlineAttendance = onlineOpt.value;
  const hasCounts = inPersonAttendance !== null || onlineAttendance !== null;
  const attendance = hasCounts
    ? (inPersonAttendance ?? 0) + (onlineAttendance ?? 0)
    : null;

  if (attendance !== null && attendance > MAX_MEMORIAL_ATTENDANCE) {
    return mobileError(
      400,
      "attendance_total_too_high",
      `Combined attendance cannot exceed ${MAX_MEMORIAL_ATTENDANCE}.`,
    );
  }
  if (nextPartakers !== null && attendance !== null && nextPartakers > attendance) {
    return mobileError(
      400,
      "memorial_partakers_too_many",
      "Partakers cannot exceed total Memorial attendance.",
    );
  }
  if (attendance !== null && attendance < 0) {
    return mobileError(
      400,
      "memorial_attendance_too_low",
      "Memorial attendance cannot be negative.",
    );
  }

  const nowIso = new Date().toISOString();
  if (existing) {
    await db.system.memorial_attendance.update(existing.id, {
      eventDate: dateRaw,
      inPersonAttendance,
      onlineAttendance,
      attendance,
      partakers: nextPartakers,
      updatedAt: nowIso,
    });
  } else {
    await db.system.memorial_attendance.create({
      year,
      eventDate: dateRaw,
      inPersonAttendance,
      onlineAttendance,
      attendance,
      partakers: nextPartakers,
      updatedAt: nowIso,
    });
  }

  const response = await buildMemorialResponse(db, year, today, canWritePartakers);
  return mobileJson(200, response);
}

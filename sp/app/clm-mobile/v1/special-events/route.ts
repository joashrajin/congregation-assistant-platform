import { randomBytes } from "node:crypto";
import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { isValidIsoDate } from "../../../../lib/mobile-auth";
import { addDaysIso } from "../../../../lib/mobile-hall-duties";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../lib/mobile-http";
import {
  DEFAULT_CANCELLING_EVENT_TYPES,
  LABEL_MAX_CHARS,
  SPECIAL_EVENT_MAX_COUNT,
  buildSpecialEventWritePayload,
  canManageSpecialEvents,
  checkCircuitVisitConflict,
  formatFullSpecialEvent,
  isValidSpecialEventType,
  normalizeSpecialEventCancellations,
  parseSpecialEventOptionalFields,
  parseSpecialEventType,
} from "../../../../lib/mobile-special-events";

export const access = "anyone";

const PAST_DAYS = 365;

function hasWeekendCancellation(
  eventType: string,
  cancelsWeekend: boolean,
  startDate: string,
  endDate: string,
  weekendDay: string,
): boolean {
  if (eventType !== "circuit-visit" && !cancelsWeekend) {
    return false;
  }
  const targetDow = weekendDay === "saturday" ? 6 : 0;
  let cursor = startDate;
  for (let guard = 0; guard < 14 && cursor <= endDate; guard += 1) {
    const dt = new Date(`${cursor}T00:00:00Z`);
    if (dt.getUTCDay() === targetDow) {
      return true;
    }
    cursor = addDaysIso(cursor, 1);
  }
  return false;
}

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/special-events",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (!canManageSpecialEvents(device.mode, device.participantRoleKind)) {
    return mobileError(
      403,
      "special_events_forbidden",
      "Only a Coordinator administrator device can manage special events.",
    );
  }

  const today = new Date().toISOString().slice(0, 10);
  const cutoff = addDaysIso(today, -PAST_DAYS);

  const allRows = await db.system.special_events.list({
    where: { endDate: { gte: cutoff } },
    orderBy: { startDate: "asc" },
    limit: 500,
  });

  const upcoming = allRows.filter((row) => row.endDate >= today);
  const past = allRows.filter((row) => row.endDate < today);

  upcoming.sort((a, b): number => {
    if (a.startDate < b.startDate) return -1;
    if (a.startDate > b.startDate) return 1;
    if (a.endDate < b.endDate) return -1;
    if (a.endDate > b.endDate) return 1;
    return a.eventUid < b.eventUid ? -1 : a.eventUid > b.eventUid ? 1 : 0;
  });

  past.sort((a, b): number => {
    if (a.startDate < b.startDate) return 1;
    if (a.startDate > b.startDate) return -1;
    if (a.endDate < b.endDate) return 1;
    if (a.endDate > b.endDate) return -1;
    return a.eventUid < b.eventUid ? -1 : a.eventUid > b.eventUid ? 1 : 0;
  });

  const combined = upcoming.concat(past);
  const eventsOut: unknown[] = [];
  for (let i = 0; i < combined.length && i < SPECIAL_EVENT_MAX_COUNT; i += 1) {
    const row = combined[i];
    if (row) eventsOut.push(formatFullSpecialEvent(row));
  }

  return mobileJson(200, {
    today,
    events: eventsOut,
    cancellingTypes: DEFAULT_CANCELLING_EVENT_TYPES,
    weekendProgramme: true,
  });
}

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/special-events",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (!canManageSpecialEvents(device.mode, device.participantRoleKind)) {
    return mobileError(
      403,
      "special_events_forbidden",
      "Only a Coordinator administrator device can manage special events.",
    );
  }

  const payload = parseJsonObject(request.body);
  if (!payload) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const typeRaw = typeof payload.type === "string" ? payload.type.trim() : "";
  if (!isValidSpecialEventType(typeRaw)) {
    return mobileError(400, "invalid_request", "Choose a valid special event type.");
  }
  const eventType = parseSpecialEventType(typeRaw);

  const label = typeof payload.label === "string" ? payload.label.trim() : "";
  if (label === "" || label.length > LABEL_MAX_CHARS) {
    return mobileError(400, "invalid_request", "Enter an event label (1 to 190 characters).");
  }

  const startDate = typeof payload.startDate === "string" ? payload.startDate.trim() : "";
  const endDate = typeof payload.endDate === "string" ? payload.endDate.trim() : startDate;
  if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate) || startDate > endDate) {
    return mobileError(
      400,
      "invalid_request",
      "startDate and endDate must be valid YYYY-MM-DD dates with startDate <= endDate.",
    );
  }

  const optionalResult = parseSpecialEventOptionalFields(payload);
  const optionalFields = optionalResult.fields;
  if (!optionalResult.ok || !optionalFields) {
    return mobileError(400, "invalid_request", "One or more special event fields are invalid.");
  }

  const { cancelsMidweek, cancelsWeekend } = normalizeSpecialEventCancellations(eventType, payload);

  const conflict = await checkCircuitVisitConflict(db, eventType, startDate, endDate);
  if (!conflict.ok) {
    const code =
      typeof conflict.code === "string" ? conflict.code : "circuit_visit_week_conflict";
    const message =
      typeof conflict.message === "string"
        ? conflict.message
        : "Another circuit visit is already scheduled for those dates.";
    return mobileError(409, code, message);
  }

  const nowIso = new Date().toISOString();
  const eventUid = `event_${randomBytes(8).toString("hex")}`;
  const writePayload = buildSpecialEventWritePayload({
    eventType,
    label,
    startDate,
    endDate,
    optionalFields,
    cancelsMidweek,
    cancelsWeekend,
    updatedAt: nowIso,
  });

  const created = await db.system.special_events.create({
    eventUid,
    ...writePayload,
    createdAt: nowIso,
  });

  const settingsRows = await db.system.workspace_settings.list({
    where: { singletonKey: "default" },
    limit: 1,
  });
  const firstSettings = settingsRows[0];
  const weekendDay = firstSettings ? firstSettings.weekendMeetingDay : "sunday";

  const responsePayload = formatFullSpecialEvent(created);
  if (hasWeekendCancellation(eventType, cancelsWeekend, startDate, endDate, weekendDay)) {
    const noticeRows = await db.system.meeting_weeks.list({
      where: { weekendDate: { gte: startDate, lte: endDate } },
      limit: 1,
    });
    if (noticeRows.length > 0) {
      return mobileJson(201, {
        ...responsePayload,
        talkNotice:
          eventType === "circuit-visit"
            ? `A meeting week falls on the circuit visit weekend (${startDate} to ${endDate}). Confirm the circuit overseer talk details.`
            : `A meeting week falls during this event (${startDate} to ${endDate}) with the weekend meeting cancelled.`,
      });
    }
  }

  return mobileJson(201, responsePayload);
}

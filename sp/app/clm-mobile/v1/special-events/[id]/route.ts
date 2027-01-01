import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { isValidIsoDate } from "../../../../../lib/mobile-auth";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";
import {
  LABEL_MAX_CHARS,
  buildSpecialEventWritePayload,
  canManageSpecialEvents,
  checkCircuitVisitConflict,
  formatFullSpecialEvent,
  isValidSpecialEventType,
  normalizeSpecialEventCancellations,
  parseSpecialEventOptionalFields,
  parseSpecialEventType,
} from "../../../../../lib/mobile-special-events";

export const access = "anyone";

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const eventUid = (request.params.id ?? "").trim();
  if (eventUid === "" || eventUid.length > 64) {
    return mobileError(400, "invalid_request", "Invalid special event ID.");
  }

  const auth = await requireMobileAuth(request, db, {
    method: "PUT",
    routePath: `/clm-mobile/v1/special-events/${eventUid}`,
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

  const rows = await db.system.special_events.list({ where: { eventUid }, limit: 1 });
  const existing = rows[0];
  if (!existing) {
    return mobileError(404, "not_found", "Special event not found.");
  }

  let nextType = existing.eventType;
  if (typeof payload.type === "string") {
    const rawType = payload.type.trim();
    if (!isValidSpecialEventType(rawType)) {
      return mobileError(400, "invalid_request", "Choose a valid special event type.");
    }
    nextType = parseSpecialEventType(rawType);
  }

  const nextLabel =
    typeof payload.label === "string" ? payload.label.trim() : existing.label;
  if (nextLabel === "" || nextLabel.length > LABEL_MAX_CHARS) {
    return mobileError(400, "invalid_request", "Enter an event label (1 to 190 characters).");
  }

  const nextStart =
    typeof payload.startDate === "string" ? payload.startDate.trim() : existing.startDate;
  const nextEnd =
    typeof payload.endDate === "string" ? payload.endDate.trim() : existing.endDate;
  if (!isValidIsoDate(nextStart) || !isValidIsoDate(nextEnd) || nextStart > nextEnd) {
    return mobileError(
      400,
      "invalid_request",
      "startDate and endDate must be valid YYYY-MM-DD dates with startDate <= endDate.",
    );
  }

  const optionalResult = parseSpecialEventOptionalFields(payload, existing);
  const optionalFields = optionalResult.fields;
  if (!optionalResult.ok || !optionalFields) {
    return mobileError(400, "invalid_request", "One or more special event fields are invalid.");
  }

  const { cancelsMidweek: nextCancelsMidweek, cancelsWeekend: nextCancelsWeekend } =
    normalizeSpecialEventCancellations(nextType, payload, existing);

  const conflict = await checkCircuitVisitConflict(
    db,
    nextType,
    nextStart,
    nextEnd,
    existing.eventUid,
  );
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
  const updated = await db.system.special_events.update(
    existing.id,
    buildSpecialEventWritePayload({
      eventType: nextType,
      label: nextLabel,
      startDate: nextStart,
      endDate: nextEnd,
      optionalFields,
      cancelsMidweek: nextCancelsMidweek,
      cancelsWeekend: nextCancelsWeekend,
      updatedAt: nowIso,
    }),
  );

  return mobileJson(200, formatFullSpecialEvent(updated));
}

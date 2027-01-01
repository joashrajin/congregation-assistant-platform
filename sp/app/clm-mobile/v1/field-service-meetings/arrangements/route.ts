import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";
import {
  canManageMinistrySchedules,
  isValidMeetingType,
  isValidTimeHHMM,
  parseMeetingType,
  sanitizeHttpsUrl,
} from "../../../../../lib/mobile-ministry";
import { generateUid, isValidRequestId } from "../../../../../lib/mobile-requests";

export const access = "anyone";

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "PUT",
    routePath: "/clm-mobile/v1/field-service-meetings/arrangements",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManageMinistrySchedules(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Managing field service meetings requires authorization.");
  }
  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }
  const rawId = typeof body.id === "string" ? body.id.trim() : "";
  const arrangementUid = rawId !== "" && isValidRequestId(rawId) ? rawId : generateUid("fsm");
  const startTime = typeof body.startTime === "string" ? body.startTime.trim() : "";
  const locationLabel =
    typeof body.locationLabel === "string" ? body.locationLabel.trim().slice(0, 160) : "";
  if (!isValidTimeHHMM(startTime) || locationLabel === "") {
    return mobileError(400, "invalid_request", "startTime (HH:MM) and locationLabel are required.");
  }
  const groupLabel =
    (typeof body.groupLabel === "string" ? body.groupLabel.trim() : "") !== ""
      ? (typeof body.groupLabel === "string" ? body.groupLabel.trim() : "").slice(0, 60)
      : "Congregation";
  const weekday = typeof body.weekday === "number" ? Math.floor(body.weekday) : 6;
  if (weekday < 1 || weekday > 7) {
    return mobileError(400, "invalid_request", "weekday must be 1 (Mon) through 7 (Sun).");
  }
  const typeRaw = typeof body.type === "string" ? body.type.trim() : "midweek";
  if (typeRaw !== "" && !isValidMeetingType(typeRaw)) {
    return mobileError(400, "invalid_request", "Unsupported meeting type.");
  }
  const meetingType = parseMeetingType(typeRaw);
  const locationNotes =
    (typeof body.locationNotes === "string" ? body.locationNotes.trim() : "") !== ""
      ? (typeof body.locationNotes === "string" ? body.locationNotes.trim() : "").slice(0, 500)
      : undefined;
  const zoomUrlRaw = typeof body.zoomUrl === "string" ? body.zoomUrl.trim() : "";
  const zoomUrl = sanitizeHttpsUrl(zoomUrlRaw) ?? undefined;
  const nowIso = new Date().toISOString();

  const existing = await db.system.field_service_arrangements.list({
    where: { arrangementUid },
    limit: 1,
  });
  const existingRow = existing[0];
  if (existingRow) {
    await db.system.field_service_arrangements.update(existingRow.id, {
      groupLabel,
      weekday,
      startTime,
      locationLabel,
      locationNotes,
      zoomUrl,
      meetingType,
      active: true,
      updatedAt: nowIso,
    });
  } else {
    await db.system.field_service_arrangements.create({
      arrangementUid,
      groupLabel,
      weekday,
      startTime,
      locationLabel,
      locationNotes,
      zoomUrl,
      meetingType,
      active: true,
      updatedAt: nowIso,
    });
  }

  return mobileJson(200, {
    id: arrangementUid,
    groupLabel,
    weekday,
    startTime,
    locationLabel,
    locationNotes: locationNotes ?? null,
    zoomUrl: zoomUrl ?? null,
    type: meetingType,
  });
}

import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";
import { canManageMinistrySchedules } from "../../../../../lib/mobile-ministry";
import { isValidIsoDate } from "../../../../../lib/mobile-pioneers";
import { generateUid, isValidRequestId } from "../../../../../lib/mobile-requests";

export const access = "anyone";

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "PUT",
    routePath: "/clm-mobile/v1/field-service-meetings/dates",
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
  const arrangementUid = typeof body.arrangementId === "string" ? body.arrangementId.trim() : "";
  const meetingDate = typeof body.date === "string" ? body.date.trim() : "";
  if (arrangementUid === "" || !isValidIsoDate(meetingDate)) {
    return mobileError(
      400,
      "invalid_request",
      "arrangementId and valid date (YYYY-MM-DD) are required.",
    );
  }
  const rawId = typeof body.id === "string" ? body.id.trim() : "";
  const dateUid = rawId !== "" && isValidRequestId(rawId) ? rawId : generateUid("fsmd");
  const statusRaw = typeof body.status === "string" ? body.status.trim() : "scheduled";
  const status: "scheduled" | "cancelled" = statusRaw === "cancelled" ? "cancelled" : "scheduled";
  const conductorName =
    (typeof body.conductorName === "string" ? body.conductorName.trim() : "") !== ""
      ? (typeof body.conductorName === "string" ? body.conductorName.trim() : "").slice(0, 120)
      : undefined;
  const locationOverride =
    (typeof body.locationOverride === "string" ? body.locationOverride.trim() : "") !== ""
      ? (typeof body.locationOverride === "string" ? body.locationOverride.trim() : "").slice(
          0,
          160,
        )
      : undefined;
  const notes =
    (typeof body.notes === "string" ? body.notes.trim() : "") !== ""
      ? (typeof body.notes === "string" ? body.notes.trim() : "").slice(0, 500)
      : undefined;
  const nowIso = new Date().toISOString();

  const existing = await db.system.field_service_dates.list({
    where: { dateUid },
    limit: 1,
  });
  const existingRow = existing[0];
  if (existingRow) {
    await db.system.field_service_dates.update(existingRow.id, {
      arrangementUid,
      meetingDate,
      status,
      conductorName,
      locationOverride,
      notes,
      updatedAt: nowIso,
    });
  } else {
    await db.system.field_service_dates.create({
      dateUid,
      arrangementUid,
      meetingDate,
      status,
      conductorName,
      locationOverride,
      notes,
      updatedAt: nowIso,
    });
  }

  return mobileJson(200, {
    id: dateUid,
    arrangementId: arrangementUid,
    date: meetingDate,
    status,
    conductorName: conductorName ?? null,
    locationOverride: locationOverride ?? null,
    notes: notes ?? null,
  });
}

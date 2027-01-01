import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../lib/mobile-http";
import { canManageMinistrySchedules, parseGroupVisitStatus } from "../../../../lib/mobile-ministry";
import { isValidIsoDate } from "../../../../lib/mobile-pioneers";
import { generateUid, isValidRequestId } from "../../../../lib/mobile-requests";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/group-visits",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const visits = await db.system.group_visits.list({ limit: 200 });
  return mobileJson(200, {
    contractVersion: 1,
    canManage: canManageMinistrySchedules(device.mode, device.participantRoleKind),
    visits: visits.map((v) => ({
      id: v.visitUid,
      groupLabel: v.groupLabel,
      visitDate: v.visitDate,
      endDate: v.endDate ?? null,
      overseerName: v.overseerName ?? null,
      status: v.status,
      notes: v.notes ?? "",
    })),
  });
}

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "PUT",
    routePath: "/clm-mobile/v1/group-visits",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManageMinistrySchedules(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Managing group visits requires authorization.");
  }
  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }
  const groupLabel = typeof body.groupLabel === "string" ? body.groupLabel.trim().slice(0, 60) : "";
  const visitDate = typeof body.visitDate === "string" ? body.visitDate.trim() : "";
  if (groupLabel === "" || !isValidIsoDate(visitDate)) {
    return mobileError(
      400,
      "invalid_request",
      "groupLabel and valid visitDate (YYYY-MM-DD) are required.",
    );
  }
  const rawId = typeof body.id === "string" ? body.id.trim() : "";
  const visitUid = rawId !== "" && isValidRequestId(rawId) ? rawId : generateUid("gv");
  const rawEnd = typeof body.endDate === "string" ? body.endDate.trim() : "";
  const endDate = rawEnd !== "" && isValidIsoDate(rawEnd) ? rawEnd : undefined;
  const overseerName =
    (typeof body.overseerName === "string" ? body.overseerName.trim() : "") !== ""
      ? (typeof body.overseerName === "string" ? body.overseerName.trim() : "").slice(0, 120)
      : undefined;
  const status = parseGroupVisitStatus(
    typeof body.status === "string" ? body.status.trim() : "scheduled",
  );
  const notes =
    (typeof body.notes === "string" ? body.notes.trim() : "") !== ""
      ? (typeof body.notes === "string" ? body.notes.trim() : "").slice(0, 1000)
      : undefined;
  const nowIso = new Date().toISOString();

  const existing = await db.system.group_visits.list({
    where: { visitUid },
    limit: 1,
  });
  const existingRow = existing[0];
  if (existingRow) {
    await db.system.group_visits.update(existingRow.id, {
      groupLabel,
      visitDate,
      endDate,
      overseerName,
      status,
      notes,
      updatedAt: nowIso,
    });
  } else {
    await db.system.group_visits.create({
      visitUid,
      groupLabel,
      visitDate,
      endDate,
      overseerName,
      status,
      notes,
      updatedAt: nowIso,
    });
  }

  return mobileJson(200, {
    id: visitUid,
    groupLabel,
    visitDate,
    endDate: endDate ?? null,
    overseerName: overseerName ?? null,
    status,
    notes: notes ?? "",
  });
}

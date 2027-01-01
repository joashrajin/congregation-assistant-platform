import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { isValidBridgeDate, isValidBridgeId } from "../../../../../../../lib/hall-bridge";
import {
  commitMaintenanceAssignmentUpdate,
  loadOpenMaintenanceAssignment,
} from "../../../../../../../lib/mobile-maintenance";
import {
  mobileError,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const assignmentId = (request.params.id ?? "").trim();
  if (!isValidBridgeId(assignmentId)) {
    return mobileError(400, "invalid_request", "Invalid maintenance assignment ID.");
  }

  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/maintenance/assignments/${assignmentId}/complete`,
    requiredScopes: ["assignments:self", "schedule:read", "session:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (device.mode !== "admin") {
    return mobileError(403, "forbidden", "Only a maintenance manager can complete assignments.");
  }

  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const completedDate =
    typeof body.completedDate === "string" ? body.completedDate.trim() : "";
  if (!isValidBridgeDate(completedDate)) {
    return mobileError(400, "invalid_date", "completedDate must be a YYYY-MM-DD date.");
  }

  let durationMinutes: number | null = null;
  if (body.durationMinutes !== null && body.durationMinutes !== undefined) {
    if (
      typeof body.durationMinutes !== "number" ||
      !Number.isInteger(body.durationMinutes) ||
      body.durationMinutes < 0
    ) {
      return mobileError(400, "invalid_request", "durationMinutes must be a non-negative integer or null.");
    }
    durationMinutes = body.durationMinutes;
  }

  let volunteerCount: number | null = null;
  if (body.volunteerCount !== null && body.volunteerCount !== undefined) {
    if (
      typeof body.volunteerCount !== "number" ||
      !Number.isInteger(body.volunteerCount) ||
      body.volunteerCount < 0
    ) {
      return mobileError(400, "invalid_request", "volunteerCount must be a non-negative integer or null.");
    }
    volunteerCount = body.volunteerCount;
  }

  const repairNotes =
    typeof body.repairNotes === "string" ? body.repairNotes.slice(0, 4000) : "";

  const loadedResult = await loadOpenMaintenanceAssignment(
    db,
    assignmentId,
    "Only open assignments can be completed.",
  );
  if (!loadedResult.ok) {
    return loadedResult.response!;
  }
  const loaded = loadedResult.data!;

  const nowIso = new Date().toISOString();
  return commitMaintenanceAssignmentUpdate(db, loaded, {
    patch: {
      status: "completed",
      completedDate,
      durationMinutes,
      volunteerCount,
      repairNotes,
      completedAtIso: nowIso,
    },
    updatedAtIso: nowIso,
    isManager: true,
  });
}

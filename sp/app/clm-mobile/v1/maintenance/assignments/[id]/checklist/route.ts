import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  isValidBridgeId,
  isValidChecklistStatus,
  mergeChecklistItem,
  sanitizeChecklistState,
} from "../../../../../../../lib/hall-bridge";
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
    routePath: `/clm-mobile/v1/maintenance/assignments/${assignmentId}/checklist`,
    requiredScopes: ["assignments:self", "schedule:read", "session:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;

  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }
  const itemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
  const statusRaw = typeof body.status === "string" ? body.status.trim() : "";
  if (itemId === "" || itemId.length > 64 || !isValidChecklistStatus(statusRaw)) {
    return mobileError(400, "invalid_request", "Valid itemId and checklist status are required.");
  }

  const loadedResult = await loadOpenMaintenanceAssignment(
    db,
    assignmentId,
    "Checklist items can only be updated on open assignments.",
  );
  if (!loadedResult.ok) {
    return loadedResult.response!;
  }
  const loaded = loadedResult.data!;
  const row = loaded.row;

  let existingRaw: unknown = {};
  try {
    existingRaw = JSON.parse(row.checklistStateJson);
  } catch {
    existingRaw = {};
  }
  const nowIso = new Date().toISOString();
  const checklistStatus: "done" | "na" | "" =
    statusRaw === "done" ? "done" : statusRaw === "na" ? "na" : "";
  const merged = mergeChecklistItem(
    sanitizeChecklistState(existingRaw),
    itemId,
    checklistStatus,
    nowIso,
  );
  const nextStatus: "assigned" | "in_progress" =
    row.status === "assigned" ? "in_progress" : "in_progress";

  return commitMaintenanceAssignmentUpdate(db, loaded, {
    patch: {
      status: nextStatus,
      checklistStateJson: JSON.stringify(merged.state),
    },
    updatedAtIso: nowIso,
    isManager: device.mode === "admin",
  });
}

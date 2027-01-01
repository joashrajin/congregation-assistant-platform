import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { hallBridgePushJob } from "../../../../../../../hall-bridge-push";
import {
  isValidBridgeId,
  isValidChecklistStatus,
  mergeChecklistItem,
  sanitizeChecklistState,
} from "../../../../../../../lib/hall-bridge";
import {
  formatMaintenanceAssignment,
  loadOpenMaintenanceAssignment,
} from "../../../../../../../lib/mobile-maintenance";
import {
  mobileError,
  mobileJson,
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
    auth.workspaceSettings ?? null,
  );
  const loaded = loadedResult.loaded;
  if (!loaded) {
    return loadedResult.error ?? mobileError(404, "not_found", "Maintenance assignment not found.");
  }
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
  const nextVersion = row.rowVersion + 1;

  const updatedRow = await db.system.hall_bridge_assignments.update(row.id, {
    status: nextStatus,
    checklistStateJson: JSON.stringify(merged.state),
    rowVersion: nextVersion,
    updatedAtIso: nowIso,
  });

  try {
    await hallBridgePushJob.enqueue(
      { hallUid: row.hallUid, bridgeAssignmentId: row.bridgeAssignmentId },
      { key: `asg:${row.bridgeAssignmentId}` },
    );
  } catch {
    // Periodic sync cron remains the fallback if enqueue fails.
  }

  return mobileJson(
    200,
    formatMaintenanceAssignment(updatedRow, loaded.cardRow, {
      ownPeerId: loaded.ownPeerId,
      ownCongName: loaded.ownCongName,
      isManager: device.mode === "admin",
      congIndex: loaded.congIndex,
    }),
  );
}

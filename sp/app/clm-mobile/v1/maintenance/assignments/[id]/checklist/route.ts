import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { hallBridgePushJob } from "../../../../../../../hall-bridge-push";
import {
  isValidBridgeId,
  isValidChecklistStatus,
  mergeChecklistItem,
  sanitizeChecklistState,
  slugifyPeerId,
} from "../../../../../../../lib/hall-bridge";
import { buildHallCongregations } from "../../../../../../../lib/mobile-hall-duties";
import { formatMaintenanceAssignment } from "../../../../../../../lib/mobile-maintenance";
import {
  authenticateMobileRequest,
  mobileError,
  mobileJson,
  parseJsonObject,
} from "../../../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const assignmentId = (request.params.id ?? "").trim();
  if (!isValidBridgeId(assignmentId)) {
    return mobileError(400, "invalid_request", "Invalid maintenance assignment ID.");
  }

  const auth = await authenticateMobileRequest({
    method: "POST",
    routePath: `/clm-mobile/v1/maintenance/assignments/${assignmentId}/checklist`,
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
    requiredScopes: ["assignments:self", "schedule:read", "session:self"],
  });
  const device = auth.device;
  if (!auth.ok || !device) {
    return auth.error ?? mobileError(401, "mobile_auth_failed", "Unauthorized");
  }

  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }
  const itemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
  const statusRaw = typeof body.status === "string" ? body.status.trim() : "";
  if (itemId === "" || itemId.length > 64 || !isValidChecklistStatus(statusRaw)) {
    return mobileError(400, "invalid_request", "Valid itemId and checklist status are required.");
  }

  const [assignmentRows, settingsRows, peerRows] = await Promise.all([
    db.system.hall_bridge_assignments.list({
      where: { bridgeAssignmentId: assignmentId },
      limit: 1,
    }),
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.hall_bridge_peers.list({ limit: 20 }),
  ]);

  const row = assignmentRows[0];
  if (!row) {
    return mobileError(404, "not_found", "Maintenance assignment not found.");
  }

  const settings = settingsRows[0];
  const ownCongName = settings ? settings.congregationName : "Our congregation";
  const ownPeerId = settings ? slugifyPeerId(settings.congregationName) : "partner-cong";
  const congIndex = buildHallCongregations(peerRows, ownPeerId);

  if (row.holderPeerId !== ownPeerId) {
    return mobileError(403, "forbidden", "This assignment is currently held by another congregation.");
  }
  if (row.status !== "assigned" && row.status !== "in_progress") {
    return mobileError(409, "invalid_status", "Checklist items can only be updated on open assignments.");
  }

  const cardRows = await db.system.hall_bridge_cards.list({
    where: { bridgeCardId: row.bridgeCardId },
    limit: 1,
  });
  const cardRow = cardRows[0] ?? null;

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
    formatMaintenanceAssignment(updatedRow, cardRow, {
      ownPeerId,
      ownCongName,
      isManager: device.mode === "admin",
      congIndex,
    }),
  );
}

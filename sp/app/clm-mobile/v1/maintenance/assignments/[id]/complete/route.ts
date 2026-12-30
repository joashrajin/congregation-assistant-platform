import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { hallBridgePushJob } from "../../../../../../../hall-bridge-push";
import { isValidBridgeDate, isValidBridgeId, slugifyPeerId } from "../../../../../../../lib/hall-bridge";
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
    routePath: `/clm-mobile/v1/maintenance/assignments/${assignmentId}/complete`,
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
    return mobileError(409, "invalid_status", "Only open assignments can be completed.");
  }

  const cardRows = await db.system.hall_bridge_cards.list({
    where: { bridgeCardId: row.bridgeCardId },
    limit: 1,
  });
  const cardRow = cardRows[0] ?? null;

  const nowIso = new Date().toISOString();
  const nextVersion = row.rowVersion + 1;
  const updatedRow = await db.system.hall_bridge_assignments.update(row.id, {
    status: "completed",
    completedDate,
    durationMinutes,
    volunteerCount,
    repairNotes,
    completedAtIso: nowIso,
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
      isManager: true,
      congIndex,
    }),
  );
}

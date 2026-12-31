import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { isValidBridgeDate, isValidBridgeId } from "../../../../../../../lib/hall-bridge";
import {
  authenticateBridgeRequest,
  bridgeError,
  bridgeJson,
  guardBridgeAssignmentMutation,
  serializeAssignmentRow,
} from "../../../../../../../lib/hall-bridge-http";
import { parseJsonObject } from "../../../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const bridgeAssignmentId = (request.params.id ?? "").trim();
  const routePath = `/clm-hall-bridge/v1/maintenance/assignments/${bridgeAssignmentId}/complete`;

  const auth = await authenticateBridgeRequest({
    method: "POST",
    routePath,
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
  });
  const peer = auth.peer;
  if (!auth.ok || !peer) {
    return auth.error ?? bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request.");
  }

  if (!isValidBridgeId(bridgeAssignmentId)) {
    return bridgeError(400, "invalid_request", "Valid assignment ID is required.");
  }

  const body = parseJsonObject(request.body);
  if (!body) {
    return bridgeError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const completedDate = typeof body.completedDate === "string" ? body.completedDate.trim() : "";
  const durationMinutes =
    typeof body.durationMinutes === "number" && body.durationMinutes >= 0
      ? Math.floor(body.durationMinutes)
      : null;
  const volunteerCount =
    typeof body.volunteerCount === "number" && body.volunteerCount >= 0
      ? Math.floor(body.volunteerCount)
      : null;
  const repairNotes =
    typeof body.repairNotes === "string" ? body.repairNotes.slice(0, 4000) : "";
  const expectedVersion =
    typeof body.expectedVersion === "number" ? Math.floor(body.expectedVersion) : 0;

  if (!isValidBridgeDate(completedDate)) {
    return bridgeError(400, "invalid_request", "completedDate (YYYY-MM-DD) is required.");
  }

  const rows = await db.system.hall_bridge_assignments.list({
    where: { hallUid: peer.hallUid, bridgeAssignmentId },
    limit: 1,
  });
  const row = rows[0];
  if (!row || row.hallUid !== peer.hallUid) {
    return bridgeError(404, "not_found", "Bridge assignment not found.");
  }

  const guardError = guardBridgeAssignmentMutation(peer, row);
  if (guardError) {
    return guardError;
  }

  if (expectedVersion > 0 && row.rowVersion > expectedVersion) {
    return bridgeError(
      409,
      "bridge_version_conflict",
      "A newer version of this assignment exists on the hall host.",
      {
        expectedVersion,
        currentVersion: row.rowVersion,
        current: serializeAssignmentRow(row),
      },
    );
  }

  const nowIso = new Date().toISOString();
  const nextVersion = row.rowVersion + 1;
  const nextCompletedAt = row.completedAtIso ?? nowIso;

  await db.system.hall_bridge_assignments.update(row.id, {
    status: "completed",
    completedDate,
    durationMinutes,
    volunteerCount,
    repairNotes,
    completedAtIso: nextCompletedAt,
    rowVersion: nextVersion,
    updatedAtIso: nowIso,
  });

  const updated = serializeAssignmentRow({
    ...row,
    status: "completed",
    completedDate,
    durationMinutes,
    volunteerCount,
    repairNotes,
    completedAtIso: nextCompletedAt,
    rowVersion: nextVersion,
    updatedAtIso: nowIso,
  });

  return bridgeJson(200, {
    assignment: updated,
  });
}

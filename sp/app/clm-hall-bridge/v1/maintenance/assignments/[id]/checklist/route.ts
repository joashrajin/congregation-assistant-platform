import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  isValidBridgeId,
  isValidChecklistStatus,
  mergeChecklistItem,
  sanitizeChecklistState,
} from "../../../../../../../lib/hall-bridge";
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
  const routePath = `/clm-hall-bridge/v1/maintenance/assignments/${bridgeAssignmentId}/checklist`;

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

  const itemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
  const statusRaw = typeof body.status === "string" ? body.status.trim() : "";
  const updatedAt =
    typeof body.updatedAt === "string" && body.updatedAt.trim() !== ""
      ? body.updatedAt.trim()
      : new Date().toISOString();
  const expectedVersion =
    typeof body.expectedVersion === "number" ? Math.floor(body.expectedVersion) : 0;

  if (itemId === "" || itemId.length > 64 || !isValidChecklistStatus(statusRaw)) {
    return bridgeError(400, "invalid_request", "Valid itemId and status (done, na, or '') are required.");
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

  let existingStateRaw: unknown = {};
  try {
    existingStateRaw = JSON.parse(row.checklistStateJson);
  } catch {
    existingStateRaw = {};
  }
  const checklistStatus: "done" | "na" | "" =
    statusRaw === "done" ? "done" : statusRaw === "na" ? "na" : "";
  const merged = mergeChecklistItem(
    sanitizeChecklistState(existingStateRaw),
    itemId,
    checklistStatus,
    updatedAt,
  );

  const nextVersion = merged.changed ? row.rowVersion + 1 : row.rowVersion;
  const nextStatus =
    row.status === "assigned" && statusRaw !== "" ? "in_progress" : row.status;
  const nextUpdatedAt = merged.changed && updatedAt > row.updatedAtIso ? updatedAt : row.updatedAtIso;

  await db.system.hall_bridge_assignments.update(row.id, {
    checklistStateJson: JSON.stringify(merged.state),
    status: nextStatus,
    rowVersion: nextVersion,
    updatedAtIso: nextUpdatedAt,
  });

  const updated = serializeAssignmentRow({
    ...row,
    checklistStateJson: JSON.stringify(merged.state),
    status: nextStatus,
    rowVersion: nextVersion,
    updatedAtIso: nextUpdatedAt,
  });

  return bridgeJson(200, {
    changed: merged.changed,
    assignment: updated,
  });
}

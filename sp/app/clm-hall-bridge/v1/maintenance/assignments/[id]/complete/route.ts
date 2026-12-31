import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { isValidBridgeDate, type BridgeAssignmentStatus } from "../../../../../../../lib/hall-bridge";
import {
  bridgeError,
  bridgeJson,
  loadAssignmentForMutation,
  parseAssignmentMutationRequest,
  serializeAssignmentRow,
} from "../../../../../../../lib/hall-bridge-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const parsed = await parseAssignmentMutationRequest(request, db, "complete");
  if (!parsed.ok) return parsed.error!;
  const peer = parsed.peer!;
  const bridgeAssignmentId = parsed.bridgeAssignmentId!;
  const body = parsed.body!;
  const expectedVersion = parsed.expectedVersion!;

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

  if (!isValidBridgeDate(completedDate)) {
    return bridgeError(400, "invalid_request", "completedDate (YYYY-MM-DD) is required.");
  }

  const loaded = await loadAssignmentForMutation(db, peer.hallUid, bridgeAssignmentId, expectedVersion);
  if (!loaded.ok) return loaded.error!;
  const row = loaded.row!;

  const nowIso = new Date().toISOString();
  const nextVersion = row.rowVersion + 1;
  const nextCompletedAt = row.completedAtIso ?? nowIso;
  const completedStatus: BridgeAssignmentStatus = "completed";
  const patch = {
    status: completedStatus,
    completedDate,
    durationMinutes,
    volunteerCount,
    repairNotes,
    completedAtIso: nextCompletedAt,
    rowVersion: nextVersion,
    updatedAtIso: nowIso,
  };

  await db.system.hall_bridge_assignments.update(row.id, patch);

  const updated = serializeAssignmentRow({
    ...row,
    ...patch,
  });

  return bridgeJson(200, {
    assignment: updated,
  });
}

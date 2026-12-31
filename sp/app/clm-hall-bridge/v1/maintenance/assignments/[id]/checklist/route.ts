import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  isValidChecklistStatus,
  mergeChecklistItem,
  sanitizeChecklistState,
  type BridgeAssignmentStatus,
} from "../../../../../../../lib/hall-bridge";
import {
  bridgeError,
  bridgeJson,
  loadAssignmentForMutation,
  parseAssignmentMutationRequest,
  serializeAssignmentRow,
} from "../../../../../../../lib/hall-bridge-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const parsed = await parseAssignmentMutationRequest(request, db, "checklist");
  if (!parsed.ok) return parsed.error!;
  const peer = parsed.peer!;
  const bridgeAssignmentId = parsed.bridgeAssignmentId!;
  const body = parsed.body!;
  const expectedVersion = parsed.expectedVersion!;

  const itemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
  const statusRaw = typeof body.status === "string" ? body.status.trim() : "";
  const updatedAt =
    typeof body.updatedAt === "string" && body.updatedAt.trim() !== ""
      ? body.updatedAt.trim()
      : new Date().toISOString();

  if (itemId === "" || itemId.length > 64 || !isValidChecklistStatus(statusRaw)) {
    return bridgeError(400, "invalid_request", "Valid itemId and status (done, na, or '') are required.");
  }

  const loaded = await loadAssignmentForMutation(db, peer.hallUid, bridgeAssignmentId, expectedVersion);
  if (!loaded.ok) return loaded.error!;
  const row = loaded.row!;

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
  const nextStatus: BridgeAssignmentStatus =
    row.status === "assigned" && statusRaw !== "" ? "in_progress" : row.status;
  const nextUpdatedAt = merged.changed && updatedAt > row.updatedAtIso ? updatedAt : row.updatedAtIso;
  const checklistStateJson = JSON.stringify(merged.state);
  const patch = {
    checklistStateJson,
    status: nextStatus,
    rowVersion: nextVersion,
    updatedAtIso: nextUpdatedAt,
  };

  await db.system.hall_bridge_assignments.update(row.id, patch);

  const updated = serializeAssignmentRow({
    ...row,
    ...patch,
  });

  return bridgeJson(200, {
    changed: merged.changed,
    assignment: updated,
  });
}

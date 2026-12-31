import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { applyBridgeBatch } from "../../../../../lib/hall-bridge-batch";
import {
  authenticateBridgeRequest,
  bridgeError,
  bridgeJson,
} from "../../../../../lib/hall-bridge-http";
import { parseJsonObject } from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateBridgeRequest({
    method: "POST",
    routePath: "/clm-hall-bridge/v1/sync/push",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
  });
  const peer = auth.peer;
  if (!auth.ok || !peer) {
    return auth.error ?? bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request.");
  }

  const body = parseJsonObject(request.body);
  if (!body) {
    return bridgeError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const hallUid = typeof body.hallUid === "string" ? body.hallUid.trim() : "";
  if (hallUid !== "" && hallUid !== peer.hallUid) {
    return bridgeError(403, "clm_bridge_hall_mismatch", "hallUid does not match this peer link.");
  }

  const result = await applyBridgeBatch(
    db.system,
    peer.hallUid,
    {
      hallDuties: body.hallDuties,
      maintenanceCards: body.maintenanceCards,
      maintenanceAssignments: body.maintenanceAssignments,
    },
    { mode: "push" },
  );

  const watermark =
    typeof body.watermark === "string" && body.watermark.trim() !== ""
      ? body.watermark.trim()
      : new Date().toISOString();

  await db.system.hall_bridge_peers.update(peer.peerRowId, {
    lastWatermark: watermark,
    lastSyncAt: new Date().toISOString(),
  });

  return bridgeJson(result.conflicts.length > 0 ? 409 : 200, {
    applied: result.applied,
    skipped: result.skipped,
    conflicts: result.conflicts,
    watermark,
  });
}

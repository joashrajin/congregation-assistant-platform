import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  authenticateBridgeRequest,
  bridgeError,
  bridgeJson,
} from "../../../../lib/hall-bridge-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateBridgeRequest({
    method: "POST",
    routePath: "/clm-hall-bridge/v1/disconnect",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
  });
  const peer = auth.peer;
  if (!auth.ok || !peer) {
    return auth.error ?? bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request.");
  }

  await db.system.hall_bridge_peers.update(peer.peerRowId, {
    revokedAt: new Date().toISOString(),
  });

  return bridgeJson(200, {
    disconnected: true,
    peerId: peer.peerId,
  });
}

import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { authenticateBridgeRoute, bridgeJson } from "../../../../lib/hall-bridge-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateBridgeRoute(request, db, "POST", "/clm-hall-bridge/v1/disconnect");
  if (!auth.ok) return auth.error!;
  const peer = auth.peer!;

  await db.system.hall_bridge_peers.update(peer.peerRowId, {
    revokedAt: new Date().toISOString(),
  });

  return bridgeJson(200, {
    disconnected: true,
    peerId: peer.peerId,
  });
}

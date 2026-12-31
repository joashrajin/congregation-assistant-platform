import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { BRIDGE_PROTOCOL, BRIDGE_VERSION } from "../../../../lib/hall-bridge";
import {
  authenticateBridgeRoute,
  bridgeJson,
  loadBridgeCollections,
} from "../../../../lib/hall-bridge-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateBridgeRoute(request, db, "GET", "/clm-hall-bridge/v1/snapshot");
  if (!auth.ok) return auth.error!;
  const peer = auth.peer!;

  const [peerRows, collections] = await Promise.all([
    db.system.hall_bridge_peers.list({ where: { hallUid: peer.hallUid }, limit: 20 }),
    loadBridgeCollections(db, peer.hallUid, { ordered: true }),
  ]);

  const peersOut: unknown[] = [];
  let hostPeerId = peer.role === "host" ? peer.peerId : "";
  for (let i = 0; i < peerRows.length; i += 1) {
    const p = peerRows[i];
    if (!p || p.revokedAt) continue;
    if (p.role === "host") {
      hostPeerId = p.peerId;
    }
    peersOut.push({
      peerId: p.peerId,
      name: p.displayName,
      role: p.role,
      platform: p.platform,
    });
  }

  return bridgeJson(200, {
    version: BRIDGE_VERSION,
    protocol: BRIDGE_PROTOCOL,
    hall: {
      hallUid: peer.hallUid,
      name: peer.hallName,
      hostPeerId,
      watermark: collections.watermark,
    },
    peers: peersOut,
    hallDuties: collections.hallDuties,
    maintenanceCards: collections.maintenanceCards,
    maintenanceAssignments: collections.maintenanceAssignments,
  });
}

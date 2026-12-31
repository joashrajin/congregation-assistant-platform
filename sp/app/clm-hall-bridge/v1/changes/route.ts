import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { BRIDGE_PROTOCOL, BRIDGE_VERSION } from "../../../../lib/hall-bridge";
import {
  authenticateBridgeRoute,
  bridgeJson,
  loadBridgeCollections,
} from "../../../../lib/hall-bridge-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateBridgeRoute(request, db, "GET", "/clm-hall-bridge/v1/changes");
  if (!auth.ok) return auth.error!;
  const peer = auth.peer!;

  const since = (request.query.get("since") ?? "").trim();
  const collections = await loadBridgeCollections(db, peer.hallUid, { since });

  return bridgeJson(200, {
    version: BRIDGE_VERSION,
    protocol: BRIDGE_PROTOCOL,
    hallUid: peer.hallUid,
    since: since !== "" ? since : null,
    watermark: collections.watermark,
    hallDuties: collections.hallDuties,
    maintenanceCards: collections.maintenanceCards,
    maintenanceAssignments: collections.maintenanceAssignments,
  });
}

import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { BRIDGE_PROTOCOL, BRIDGE_VERSION } from "../../../../lib/hall-bridge";
import {
  authenticateBridgeRequest,
  bridgeError,
  bridgeJson,
  maxIsoWatermark,
  serializeAssignmentRow,
  serializeCardRow,
  serializeDutyRow,
} from "../../../../lib/hall-bridge-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateBridgeRequest({
    method: "GET",
    routePath: "/clm-hall-bridge/v1/snapshot",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
  });
  const peer = auth.peer;
  if (!auth.ok || !peer) {
    return auth.error ?? bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request.");
  }

  const [peerRows, dutyRows, cardRows, assignmentRows] = await Promise.all([
    db.system.hall_bridge_peers.list({ where: { hallUid: peer.hallUid }, limit: 20 }),
    db.system.hall_bridge_duties.list({
      where: { hallUid: peer.hallUid },
      orderBy: { weekStart: "asc" },
      limit: 500,
    }),
    db.system.hall_bridge_cards.list({
      where: { hallUid: peer.hallUid },
      orderBy: { sortOrder: "asc" },
      limit: 200,
    }),
    db.system.hall_bridge_assignments.list({
      where: { hallUid: peer.hallUid },
      orderBy: { scheduledMonth: "desc" },
      limit: 500,
    }),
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

  const timestamps: string[] = [];
  const dutiesOut = [];
  for (let i = 0; i < dutyRows.length; i += 1) {
    const row = dutyRows[i];
    if (!row) continue;
    timestamps.push(row.updatedAtIso);
    dutiesOut.push(serializeDutyRow(row));
  }

  const cardsOut = [];
  for (let i = 0; i < cardRows.length; i += 1) {
    const row = cardRows[i];
    if (!row) continue;
    timestamps.push(row.updatedAtIso);
    cardsOut.push(serializeCardRow(row));
  }

  const assignmentsOut = [];
  for (let i = 0; i < assignmentRows.length; i += 1) {
    const row = assignmentRows[i];
    if (!row) continue;
    timestamps.push(row.updatedAtIso);
    assignmentsOut.push(serializeAssignmentRow(row));
  }

  const watermark = maxIsoWatermark(timestamps);

  return bridgeJson(200, {
    version: BRIDGE_VERSION,
    protocol: BRIDGE_PROTOCOL,
    hall: {
      hallUid: peer.hallUid,
      name: peer.hallName,
      hostPeerId,
      watermark,
    },
    peers: peersOut,
    hallDuties: dutiesOut,
    maintenanceCards: cardsOut,
    maintenanceAssignments: assignmentsOut,
  });
}

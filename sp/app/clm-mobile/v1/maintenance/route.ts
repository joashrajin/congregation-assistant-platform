import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  serializeAssignmentRow,
  serializeCardRow,
} from "../../../../lib/hall-bridge-http";
import { authenticateMobileRequest, mobileError, mobileJson } from "../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateMobileRequest({
    method: "GET",
    routePath: "/clm-mobile/v1/maintenance",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
    requiredScopes: ["assignments:self", "schedule:read", "session:self"],
  });
  const device = auth.device;
  if (!auth.ok || !device) {
    return auth.error ?? mobileError(401, "mobile_auth_failed", "Unauthorized");
  }

  const [cardRows, assignmentRows, peerRows] = await Promise.all([
    db.system.hall_bridge_cards.list({ orderBy: { sortOrder: "asc" }, limit: 100 }),
    db.system.hall_bridge_assignments.list({ orderBy: { scheduledMonth: "desc" }, limit: 200 }),
    db.system.hall_bridge_peers.list({ limit: 20 }),
  ]);

  const cardsOut: unknown[] = [];
  for (let i = 0; i < cardRows.length; i += 1) {
    const row = cardRows[i];
    if (row) {
      cardsOut.push(serializeCardRow(row));
    }
  }

  const assignmentsOut: unknown[] = [];
  for (let i = 0; i < assignmentRows.length; i += 1) {
    const row = assignmentRows[i];
    if (row) {
      assignmentsOut.push(serializeAssignmentRow(row));
    }
  }

  const congregationsOut: unknown[] = [];
  for (let i = 0; i < peerRows.length; i += 1) {
    const peer = peerRows[i];
    if (peer && !peer.revokedAt) {
      congregationsOut.push({
        peerId: peer.peerId,
        name: peer.displayName,
        role: peer.role,
      });
    }
  }

  return mobileJson(200, {
    currentMonth: new Date().toISOString().slice(0, 7),
    isManager: device.mode === "admin",
    congregations: congregationsOut,
    cards: cardsOut,
    assignments: assignmentsOut,
  });
}

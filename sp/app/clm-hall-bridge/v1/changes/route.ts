import type { Db, RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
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

const DUTIES_LIMIT = 500;
const CARDS_LIMIT = 200;
const ASSIGNMENTS_LIMIT = 500;

export const access = "anyone";

async function loadBridgeChangeRows(db: Db, hallUid: string, since: string) {
  if (since !== "") {
    const [dutyRowsRaw, cardRowsRaw, assignmentRowsRaw] = await Promise.all([
      db.system.hall_bridge_duties.list({
        where: { hallUid, updatedAtIso: { gt: since } },
        orderBy: { updatedAtIso: "asc" },
        limit: DUTIES_LIMIT + 1,
      }),
      db.system.hall_bridge_cards.list({
        where: { hallUid, updatedAtIso: { gt: since } },
        orderBy: { updatedAtIso: "asc" },
        limit: CARDS_LIMIT + 1,
      }),
      db.system.hall_bridge_assignments.list({
        where: { hallUid, updatedAtIso: { gt: since } },
        orderBy: { updatedAtIso: "asc" },
        limit: ASSIGNMENTS_LIMIT + 1,
      }),
    ]);
    return { dutyRowsRaw, cardRowsRaw, assignmentRowsRaw };
  }

  const [dutyRowsRaw, cardRowsRaw, assignmentRowsRaw] = await Promise.all([
    db.system.hall_bridge_duties.list({
      where: { hallUid },
      orderBy: { updatedAtIso: "asc" },
      limit: DUTIES_LIMIT + 1,
    }),
    db.system.hall_bridge_cards.list({
      where: { hallUid },
      orderBy: { updatedAtIso: "asc" },
      limit: CARDS_LIMIT + 1,
    }),
    db.system.hall_bridge_assignments.list({
      where: { hallUid },
      orderBy: { updatedAtIso: "asc" },
      limit: ASSIGNMENTS_LIMIT + 1,
    }),
  ]);
  return { dutyRowsRaw, cardRowsRaw, assignmentRowsRaw };
}

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateBridgeRequest({
    method: "GET",
    routePath: "/clm-hall-bridge/v1/changes",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
  });
  const peer = auth.peer;
  if (!auth.ok || !peer) {
    return auth.error ?? bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request.");
  }

  const since = (request.query.get("since") ?? "").trim();

  const { dutyRowsRaw, cardRowsRaw, assignmentRowsRaw } = await loadBridgeChangeRows(
    db,
    peer.hallUid,
    since,
  );

  const dutiesTruncated = dutyRowsRaw.length > DUTIES_LIMIT;
  const dutyLimit = dutiesTruncated ? DUTIES_LIMIT : dutyRowsRaw.length;

  const cardsTruncated = cardRowsRaw.length > CARDS_LIMIT;
  const cardLimit = cardsTruncated ? CARDS_LIMIT : cardRowsRaw.length;

  const assignmentsTruncated = assignmentRowsRaw.length > ASSIGNMENTS_LIMIT;
  const assignmentLimit = assignmentsTruncated ? ASSIGNMENTS_LIMIT : assignmentRowsRaw.length;

  const timestamps: string[] = [];
  const dutiesOut: unknown[] = [];
  let lastDutyUpdatedAt = "";
  for (let i = 0; i < dutyLimit; i += 1) {
    const row = dutyRowsRaw[i];
    if (!row) continue;
    lastDutyUpdatedAt = row.updatedAtIso;
    timestamps.push(row.updatedAtIso);
    dutiesOut.push(serializeDutyRow(row));
  }

  const cardsOut: unknown[] = [];
  let lastCardUpdatedAt = "";
  for (let i = 0; i < cardLimit; i += 1) {
    const row = cardRowsRaw[i];
    if (!row) continue;
    lastCardUpdatedAt = row.updatedAtIso;
    timestamps.push(row.updatedAtIso);
    cardsOut.push(serializeCardRow(row));
  }

  const assignmentsOut: unknown[] = [];
  let lastAssignmentUpdatedAt = "";
  for (let i = 0; i < assignmentLimit; i += 1) {
    const row = assignmentRowsRaw[i];
    if (!row) continue;
    lastAssignmentUpdatedAt = row.updatedAtIso;
    timestamps.push(row.updatedAtIso);
    assignmentsOut.push(serializeAssignmentRow(row));
  }

  let watermark = "";
  if (timestamps.length > 0) {
    watermark = maxIsoWatermark(timestamps);
  } else if (since !== "") {
    watermark = since;
  } else {
    watermark = new Date().toISOString();
  }

  let clampBoundary = "";
  if (dutiesTruncated && lastDutyUpdatedAt !== "") {
    clampBoundary = lastDutyUpdatedAt;
  }
  if (cardsTruncated && lastCardUpdatedAt !== "") {
    if (clampBoundary === "" || lastCardUpdatedAt < clampBoundary) {
      clampBoundary = lastCardUpdatedAt;
    }
  }
  if (assignmentsTruncated && lastAssignmentUpdatedAt !== "") {
    if (clampBoundary === "" || lastAssignmentUpdatedAt < clampBoundary) {
      clampBoundary = lastAssignmentUpdatedAt;
    }
  }
  if (clampBoundary !== "" && clampBoundary < watermark) {
    watermark = clampBoundary;
  }

  return bridgeJson(200, {
    version: BRIDGE_VERSION,
    protocol: BRIDGE_PROTOCOL,
    hallUid: peer.hallUid,
    since: since !== "" ? since : null,
    watermark,
    hallDuties: dutiesOut,
    maintenanceCards: cardsOut,
    maintenanceAssignments: assignmentsOut,
  });
}

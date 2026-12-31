import { randomBytes } from "node:crypto";
import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { hallBridgePushJob } from "../../../../../hall-bridge-push";
import {
  isValidBridgeDate,
  isValidBridgeMonth,
  slugifyPeerId,
} from "../../../../../lib/hall-bridge";
import {
  buildHallCongregations,
  findCongregationById,
} from "../../../../../lib/mobile-hall-duties";
import { formatMaintenanceAssignment } from "../../../../../lib/mobile-maintenance";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/maintenance/assignments",
    requiredScopes: ["assignments:self", "schedule:read", "session:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (device.mode !== "admin") {
    return mobileError(
      403,
      "forbidden",
      "Only an administrator can create maintenance assignments.",
    );
  }

  const payload = parseJsonObject(request.body);
  if (!payload) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const bridgeCardId = typeof payload.bridgeCardId === "string" ? payload.bridgeCardId.trim() : "";
  const scheduledMonth =
    typeof payload.scheduledMonth === "string" ? payload.scheduledMonth.trim() : "";
  const rawDueDate = typeof payload.dueDate === "string" ? payload.dueDate.trim() : "";
  const dueDate = rawDueDate !== "" ? rawDueDate : null;

  if (bridgeCardId === "" || !isValidBridgeMonth(scheduledMonth)) {
    return mobileError(
      400,
      "invalid_request",
      "Provide a valid bridgeCardId and scheduledMonth (YYYY-MM).",
    );
  }
  if (dueDate !== null && !isValidBridgeDate(dueDate)) {
    return mobileError(400, "invalid_request", "dueDate must be YYYY-MM-DD.");
  }

  const [cardRows, settingsRows, peerRows] = await Promise.all([
    db.system.hall_bridge_cards.list({ where: { bridgeCardId }, limit: 1 }),
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.hall_bridge_peers.list({ limit: 20 }),
  ]);
  const card = cardRows[0];
  if (!card || !card.active) {
    return mobileError(404, "not_found", "Active maintenance task card not found.");
  }

  const settings = settingsRows[0];
  const ownCongName = settings ? settings.congregationName : "Our congregation";
  const ownPeerId = settings ? slugifyPeerId(settings.congregationName) : "partner-cong";
  const congIndex = buildHallCongregations(peerRows, ownPeerId);

  let holderPeerId = ownPeerId;
  if (typeof payload.congregationId === "number" && Number.isInteger(payload.congregationId)) {
    const cong = findCongregationById(congIndex, payload.congregationId);
    if (!cong) {
      return mobileError(400, "invalid_request", "Selected congregation was not found.");
    }
    holderPeerId = cong.peerId;
  } else if (typeof payload.holderPeerId === "string" && payload.holderPeerId.trim() !== "") {
    const requested = payload.holderPeerId.trim().toLowerCase();
    if (requested === ownPeerId) {
      holderPeerId = ownPeerId;
    } else {
      const matchedPeer = peerRows.find((p) => !p.revokedAt && p.peerId === requested);
      if (!matchedPeer) {
        return mobileError(400, "invalid_request", "Requested holder congregation was not found.");
      }
      holderPeerId = matchedPeer.peerId;
    }
  } else if (card.defaultHolderPeerId !== "") {
    holderPeerId = card.defaultHolderPeerId;
  }

  const nowIso = new Date().toISOString();
  const bridgeAssignmentId = `asg_${randomBytes(8).toString("hex")}`;
  const created = await db.system.hall_bridge_assignments.create({
    bridgeAssignmentId,
    hallUid: card.hallUid,
    bridgeCardId: card.bridgeCardId,
    code: card.code,
    scheduledMonth,
    dueDate,
    holderPeerId,
    previousHolderPeerId: null,
    status: "assigned",
    checklistStateJson: "{}",
    completedDate: null,
    durationMinutes: null,
    volunteerCount: null,
    repairNotes: "",
    completedAtIso: null,
    recordedAtIso: null,
    rowVersion: 1,
    updatedAtIso: nowIso,
  });

  const activePeer = peerRows.find((p) => !p.revokedAt && p.hallUid === card.hallUid);
  if (activePeer) {
    await hallBridgePushJob.enqueue({
      hallUid: card.hallUid,
      bridgeAssignmentId: created.bridgeAssignmentId,
    });
  }

  return mobileJson(
    201,
    formatMaintenanceAssignment(created, card, {
      ownPeerId,
      ownCongName,
      isManager: true,
      congIndex,
    }),
  );
}

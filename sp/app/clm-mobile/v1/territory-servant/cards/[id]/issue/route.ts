import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../../../lib/mobile-http";
import { canManageTerritories } from "../../../../../../../lib/mobile-care-and-witnessing";
import { addDaysIso } from "../../../../../../../lib/mobile-ministry";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/territory-servant/cards/${id}/issue`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManageTerritories(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Issuing territories requires territory servant access.");
  }
  const rows = await db.system.territories.list({ where: { territoryUid: id }, limit: 1 });
  const card = rows[0];
  if (!card) return mobileError(404, "not_found", "Territory card not found.");
  const body = parseJsonObject(request.body);
  if (!body) return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  const participantUid =
    typeof body.participantId === "string" ? body.participantId.trim() : "";
  if (participantUid === "") {
    return mobileError(400, "invalid_request", "participantId is required.");
  }
  const partRows = await db.system.participants.list({
    where: { participantUid },
    limit: 1,
  });
  const assignee = partRows[0];
  if (!assignee || !assignee.active) {
    return mobileError(404, "not_found", "Active participant not found.");
  }
  const todayIso = new Date().toISOString().slice(0, 10);
  const dueDate = addDaysIso(todayIso, 120);
  await db.system.territories.update(card.id, {
    assigneeParticipantId: assignee.id,
    assigneeName: assignee.displayName,
    checkedOutDate: todayIso,
    dueDate,
    updatedAt: new Date().toISOString(),
  });
  return mobileJson(200, {
    id: card.territoryUid,
    assigneeName: assignee.displayName,
    checkedOutDate: todayIso,
    dueDate,
  });
}

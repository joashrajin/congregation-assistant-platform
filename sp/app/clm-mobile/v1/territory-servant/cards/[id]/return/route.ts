import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../../lib/mobile-http";
import { canManageTerritories } from "../../../../../../../lib/mobile-care-and-witnessing";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/territory-servant/cards/${id}/return`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManageTerritories(device.mode, device.participantRoleKind)) {
    return mobileError(
      403,
      "forbidden",
      "Returning territories requires territory servant access.",
    );
  }
  const rows = await db.system.territories.list({ where: { territoryUid: id }, limit: 1 });
  const card = rows[0];
  if (!card) return mobileError(404, "not_found", "Territory card not found.");
  const todayIso = new Date().toISOString().slice(0, 10);
  await db.system.territories.update(card.id, {
    assigneeParticipantId: undefined,
    assigneeName: undefined,
    checkedOutDate: undefined,
    dueDate: undefined,
    lastWorkedDate: todayIso,
    updatedAt: new Date().toISOString(),
  });
  return mobileJson(200, { id: card.territoryUid, returned: true, lastWorkedDate: todayIso });
}

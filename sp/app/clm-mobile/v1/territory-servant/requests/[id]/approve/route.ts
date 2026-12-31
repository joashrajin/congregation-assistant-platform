import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../../lib/mobile-http";
import { canManageTerritories } from "../../../../../../../lib/mobile-care-and-witnessing";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/territory-servant/requests/${id}/approve`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManageTerritories(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Approving territory requests requires authorization.");
  }
  const rows = await db.system.territory_requests.list({ where: { requestUid: id }, limit: 1 });
  const req = rows[0];
  if (!req) return mobileError(404, "not_found", "Territory request not found.");
  await db.system.territory_requests.update(req.id, {
    status: "approved",
    decidedByName: device.participantDisplayName,
    decidedAt: new Date().toISOString(),
  });
  return mobileJson(200, { id: req.requestUid, status: "approved" });
}

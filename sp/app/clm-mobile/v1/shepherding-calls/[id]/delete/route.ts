import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../lib/mobile-http";
import { isElderAuthorized } from "../../../../../../lib/mobile-care-and-witnessing";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/shepherding-calls/${id}/delete`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!isElderAuthorized(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Shepherding records are restricted to elders.");
  }
  const rows = await db.system.shepherding_calls.list({ where: { callUid: id }, limit: 1 });
  const row = rows[0];
  if (row) {
    await db.system.shepherding_calls.purge(row.id);
  }
  return mobileJson(200, { deleted: true, id });
}

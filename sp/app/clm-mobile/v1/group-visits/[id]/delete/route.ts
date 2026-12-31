import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../lib/mobile-http";
import { canManageMinistrySchedules } from "../../../../../../lib/mobile-ministry";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/group-visits/${id}/delete`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManageMinistrySchedules(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Deleting group visits requires authorization.");
  }
  const rows = await db.system.group_visits.list({
    where: { visitUid: id },
    limit: 1,
  });
  if (rows[0]) {
    await db.system.group_visits.purge(rows[0].id);
  }
  return mobileJson(200, { deleted: true, id });
}

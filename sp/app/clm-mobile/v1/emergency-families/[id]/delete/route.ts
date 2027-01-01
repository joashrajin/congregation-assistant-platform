import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../lib/mobile-http";
import { canManageEmergency } from "../../../../../../lib/mobile-care-and-witnessing";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/emergency-families/${id}/delete`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManageEmergency(device.mode, device.participantRoleKind)) {
    return mobileError(
      403,
      "forbidden",
      "Emergency records are restricted to authorized coordinators.",
    );
  }
  const rows = await db.system.emergency_families.list({ where: { familyUid: id }, limit: 1 });
  const fam = rows[0];
  if (fam) {
    await db.system.emergency_families.purge(fam.id);
  }
  return mobileJson(200, { deleted: true, id });
}

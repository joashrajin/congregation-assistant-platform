import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../lib/mobile-http";
import { canManageEmergency } from "../../../../lib/mobile-care-and-witnessing";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/emergency-deletion-requests",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManageEmergency(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Emergency deletion requests are restricted.");
  }
  const rows = await db.system.emergency_deletion_requests.list({ limit: 100 });
  return mobileJson(200, {
    requests: rows.map((r) => ({
      id: r.requestUid,
      familyId: r.familyUid,
      requestedByName: r.requestedByName,
      reason: r.reason,
      status: r.status,
      resolvedByName: r.resolvedByName ?? null,
      resolvedAt: r.resolvedAt ?? null,
    })),
  });
}

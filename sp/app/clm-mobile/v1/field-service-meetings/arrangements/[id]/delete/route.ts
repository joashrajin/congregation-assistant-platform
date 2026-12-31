import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../../lib/mobile-http";
import { canManageMinistrySchedules } from "../../../../../../../lib/mobile-ministry";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/field-service-meetings/arrangements/${id}/delete`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManageMinistrySchedules(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Managing field service meetings requires authorization.");
  }
  const rows = await db.system.field_service_arrangements.list({
    where: { arrangementUid: id },
    limit: 1,
  });
  const row = rows[0];
  if (row) {
    await db.system.field_service_arrangements.update(row.id, {
      active: false,
      updatedAt: new Date().toISOString(),
    });
  }
  return mobileJson(200, { deleted: true, id });
}

import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { handleRevokeDeviceRoute } from "../../../../../../lib/mobile-admin-pairing";

export const access = "anyone";

export async function DELETE(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const targetDeviceUid = (request.params.id ?? "").trim();
  return handleRevokeDeviceRoute(request, db, {
    method: "DELETE",
    routePath: `/clm-mobile/v1/mobile/devices/${targetDeviceUid}`,
    targetDeviceUid,
    validateRouteId: true,
    enforceManageScope: true,
    cleanupPushSubscriptions: true,
    forbiddenMessage: "Only administrator devices can revoke connected devices.",
    notFoundMessage: "Device not found.",
    auditAction: "mobile.device.revoke",
    auditSummary: "Disconnected mobile device via admin route.",
    includeAuditCreatedAt: true,
  });
}

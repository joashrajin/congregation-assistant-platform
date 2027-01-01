import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { handleRevokeDeviceRoute } from "../../../../../../lib/mobile-admin-pairing";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const targetDeviceUid = (request.params.id ?? "").trim();
  return handleRevokeDeviceRoute(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/devices/${targetDeviceUid}/revoke`,
    targetDeviceUid,
    validateRouteId: true,
    enforceManageScope: true,
    cleanupPushSubscriptions: true,
    forbiddenMessage: "Only administrator devices can disconnect devices.",
    notFoundMessage: "Connected device not found.",
    auditAction: "mobile.device_revoked",
    auditSummary: "Disconnected mobile device via administrator device.",
    includeAuditCreatedAt: false,
  });
}

import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { handleRevokeConnectLinkRoute } from "../../../../../../lib/mobile-admin-pairing";

export const access = "anyone";

export async function DELETE(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const grantUid = (request.params.id ?? "").trim();
  return handleRevokeConnectLinkRoute(request, db, {
    method: "DELETE",
    routePath: `/clm-mobile/v1/mobile/connect-links/${grantUid}`,
    grantUid,
    requiredScopes: ["schedule:read", "session:self"],
    auditSource: "wp_admin",
    returnOverview: false,
  });
}

import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { handleRevokeConnectLinkRoute } from "../../../../../../lib/mobile-admin-pairing";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const grantUid = (request.params.id ?? "").trim();
  return handleRevokeConnectLinkRoute(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/connect-links/${grantUid}/revoke`,
    grantUid,
    requiredScopes: ["schedule:read"],
    auditSource: "app",
    returnOverview: true,
  });
}

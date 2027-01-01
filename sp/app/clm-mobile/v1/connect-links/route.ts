import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  handleCreateConnectLinkRoute,
  handleGetConnectLinksRoute,
} from "../../../../lib/mobile-admin-pairing";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  return handleGetConnectLinksRoute(request, db, {
    routePath: "/clm-mobile/v1/connect-links",
    requiredScopes: ["schedule:read"],
  });
}

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  return handleCreateConnectLinkRoute(request, db, {
    routePath: "/clm-mobile/v1/connect-links",
    requiredScopes: ["schedule:read"],
    allowWebClient: true,
    auditSource: "app",
  });
}

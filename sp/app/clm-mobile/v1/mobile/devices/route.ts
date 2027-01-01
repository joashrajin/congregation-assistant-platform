import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { handleListDevicesRoute } from "../../../../../lib/mobile-admin-pairing";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  return handleListDevicesRoute(request, db, {
    routePath: "/clm-mobile/v1/mobile/devices",
    enforceManageScope: true,
    responseFormat: "admin",
  });
}

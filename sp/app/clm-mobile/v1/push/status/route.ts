import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { handlePushSubscriptionStatus } from "../../../../../lib/mobile-push-subscriptions";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  return handlePushSubscriptionStatus(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/push/status",
  });
}

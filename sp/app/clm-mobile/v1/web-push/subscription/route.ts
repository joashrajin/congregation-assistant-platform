import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  handlePushSubscriptionDelete,
  handlePushSubscriptionStatus,
  handlePushSubscriptionUpsert,
} from "../../../../../lib/mobile-push-subscriptions";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  return handlePushSubscriptionStatus(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/web-push/subscription",
  });
}

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  return handlePushSubscriptionUpsert(request, db, {
    method: "PUT",
    routePath: "/clm-mobile/v1/web-push/subscription",
  });
}

export async function DELETE(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  return handlePushSubscriptionDelete(request, db, {
    method: "DELETE",
    routePath: "/clm-mobile/v1/web-push/subscription",
  });
}

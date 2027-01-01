import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  handlePushSubscriptionDelete,
  handlePushSubscriptionUpsert,
} from "../../../../../lib/mobile-push-subscriptions";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  return handlePushSubscriptionUpsert(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/push/subscribe",
  });
}

export async function DELETE(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  return handlePushSubscriptionDelete(request, db, {
    method: "DELETE",
    routePath: "/clm-mobile/v1/push/subscribe",
  });
}

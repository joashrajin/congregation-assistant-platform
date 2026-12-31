import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  buildInboxFeedPayload,
  mobileJson,
  requireMobileAuth,
} from "../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/inbox",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;

  const feed = await buildInboxFeedPayload(db, device);
  return mobileJson(200, feed);
}

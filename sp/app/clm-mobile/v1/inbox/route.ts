import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  authenticateMobileRequest,
  buildInboxFeedPayload,
  mobileError,
  mobileJson,
} from "../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateMobileRequest({
    method: "GET",
    routePath: "/clm-mobile/v1/inbox",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
    requiredScopes: ["assignments:self"],
  });
  const device = auth.device;
  if (!auth.ok || !device) {
    return auth.error ?? mobileError(401, "mobile_auth_failed", "Unauthorized");
  }

  const feed = await buildInboxFeedPayload(db, device);
  return mobileJson(200, feed);
}

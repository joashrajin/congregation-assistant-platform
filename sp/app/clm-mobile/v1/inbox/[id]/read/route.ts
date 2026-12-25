import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  authenticateMobileRequest,
  buildInboxFeedPayload,
  mobileError,
  mobileJson,
} from "../../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const notificationUid = (request.params.id ?? "").trim();
  const routePath = `/clm-mobile/v1/inbox/${notificationUid}/read`;

  const auth = await authenticateMobileRequest({
    method: "POST",
    routePath,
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

  if (notificationUid === "") {
    return mobileError(400, "invalid_request", "Notification ID is required.");
  }

  const rows = await db.system.mobile_notifications.list({
    where: { notificationUid },
    limit: 1,
  });
  const row = rows[0];
  if (!row || row.participantId !== device.participantRowId) {
    return mobileError(404, "not_found", "Notification not found.");
  }

  if (!row.readAt) {
    await db.system.mobile_notifications.update(row.id, {
      readAt: new Date().toISOString(),
    });
  }

  const feed = await buildInboxFeedPayload(db, device);
  return mobileJson(200, feed);
}

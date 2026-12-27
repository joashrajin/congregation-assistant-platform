import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  buildInboxFeedPayload,
  mobileError,
  mobileJson,
  requireMobileAuth,
} from "../../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const notificationUid = (request.params.id ?? "").trim();
  const routePath = `/clm-mobile/v1/inbox/${notificationUid}/read`;

  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath,
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;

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

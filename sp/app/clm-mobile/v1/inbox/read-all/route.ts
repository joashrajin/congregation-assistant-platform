import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  authenticateMobileRequest,
  buildInboxFeedPayload,
  mobileError,
  mobileJson,
} from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateMobileRequest({
    method: "POST",
    routePath: "/clm-mobile/v1/inbox/read-all",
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

  const rows = await db.system.mobile_notifications.list({
    where: { participantId: device.participantRowId },
    limit: 200,
  });

  const nowIso = new Date().toISOString();
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row && !row.readAt) {
      await db.system.mobile_notifications.update(row.id, { readAt: nowIso });
    }
  }

  const feed = await buildInboxFeedPayload(db, device);
  return mobileJson(200, feed);
}

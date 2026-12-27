import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  buildInboxFeedPayload,
  mobileJson,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/inbox/read-all",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;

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

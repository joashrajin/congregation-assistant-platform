import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { computeInboxVersion, deriveInboxVersionToken } from "../../../../lib/mobile-auth";
import { authenticateMobileRequest, mobileError, mobileJson } from "../../../../lib/mobile-http";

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

  const rows = await db.system.mobile_notifications.list({
    where: { participantId: device.participantRowId },
    orderBy: { createdAt: "desc" },
    limit: 50,
  });

  const items: unknown[] = [];
  const versionInput: { notificationUid: string; readAt: string | null }[] = [];
  let unreadCount = 0;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;
    if (!row.readAt) {
      unreadCount += 1;
    }
    versionInput.push({ notificationUid: row.notificationUid, readAt: row.readAt });
    items.push({
      id: row.notificationUid,
      kind: row.kind,
      category: row.category,
      title: row.title,
      body: row.body,
      targetTab: row.targetTab,
      occurrenceDate: row.occurrenceDate,
      previousDate: null,
      month: null,
      year: null,
      createdAt: row.createdAt,
      readAt: row.readAt,
    });
  }

  return mobileJson(200, {
    items,
    unreadCount,
    version: computeInboxVersion(versionInput),
    versionToken: deriveInboxVersionToken(device.deviceUid, device.tokenKey),
  });
}

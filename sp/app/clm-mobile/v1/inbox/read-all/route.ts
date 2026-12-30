import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  type InboxNotificationRow,
  authenticateMobileRequest,
  formatInboxFeedPayload,
  mobileError,
  mobileJson,
} from "../../../../../lib/mobile-http";

const READ_ALL_BATCH_SIZE = 25;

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

  const [unreadRows, latestRows] = await Promise.all([
    db.system.mobile_notifications.list({
      where: { participantId: device.participantRowId, readAt: { isNull: true } },
      orderBy: { createdAt: "desc" },
      limit: 200,
    }),
    db.system.mobile_notifications.list({
      where: { participantId: device.participantRowId },
      orderBy: { createdAt: "desc" },
      limit: 50,
    }),
  ]);

  const nowIso = new Date().toISOString();
  const updatedById: Record<string, boolean> = {};

  for (let start = 0; start < unreadRows.length; start += READ_ALL_BATCH_SIZE) {
    const end = Math.min(start + READ_ALL_BATCH_SIZE, unreadRows.length);
    const batch: Promise<unknown>[] = [];
    for (let i = start; i < end; i += 1) {
      const row = unreadRows[i];
      if (row && !row.readAt) {
        updatedById[String(row.id)] = true;
        batch.push(db.system.mobile_notifications.update(row.id, { readAt: nowIso }));
      }
    }
    if (batch.length > 0) {
      await Promise.all(batch);
    }
  }

  const feedRows: InboxNotificationRow[] = [];
  for (let i = 0; i < latestRows.length; i += 1) {
    const row = latestRows[i];
    if (!row) continue;
    feedRows.push({
      notificationUid: row.notificationUid,
      kind: row.kind,
      category: row.category,
      title: row.title,
      body: row.body,
      targetTab: row.targetTab,
      occurrenceDate: row.occurrenceDate,
      createdAt: row.createdAt,
      readAt: updatedById[String(row.id)] ? nowIso : row.readAt,
    });
  }

  const feed = formatInboxFeedPayload(feedRows, device);
  return mobileJson(200, feed);
}

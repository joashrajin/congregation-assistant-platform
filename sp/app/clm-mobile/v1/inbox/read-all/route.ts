import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { buildMobileBatchRanges } from "../../../../../lib/mobile-batch";
import {
  type InboxNotificationRow,
  formatInboxFeedPayload,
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
  const toMarkRead: { id: number }[] = [];

  for (let i = 0; i < unreadRows.length; i += 1) {
    const row = unreadRows[i];
    if (row && !row.readAt) {
      updatedById[String(row.id)] = true;
      toMarkRead.push({ id: row.id });
    }
  }

  const ranges = buildMobileBatchRanges(toMarkRead.length);
  for (let r = 0; r < ranges.length; r += 1) {
    const range = ranges[r];
    if (!range) continue;
    const batch: Promise<unknown>[] = [];
    for (let i = range.start; i < range.end; i += 1) {
      const row = toMarkRead[i];
      if (!row) continue;
      batch.push(db.system.mobile_notifications.update(row.id, { readAt: nowIso }));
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

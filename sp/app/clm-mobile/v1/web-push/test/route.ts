import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../lib/mobile-http";
import { readVapidConfig, sendWebPushNotification } from "../../../../../lib/web-push-sender";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/web-push/test",
  });
  if (!auth.ok) return auth.response!;
  const vapid = readVapidConfig();
  if (!vapid) {
    return mobileError(
      503,
      "push_not_configured",
      "Push notifications are not enabled on this server yet.",
    );
  }
  const device = auth.device!;
  const rows = await db.system.push_subscriptions.list({
    where: { deviceUid: device.deviceUid },
    limit: 1,
  });
  const sub = rows[0];
  if (!sub) {
    return mobileError(404, "not_found", "No push subscription registered for this device.");
  }

  const result = await sendWebPushNotification(
    { endpoint: sub.endpoint, p256dh: sub.p256dh, authSecret: sub.authSecret },
    { type: "test", tag: "clm-test", url: "/app" },
    vapid,
  );
  if (result.gone) {
    await db.system.push_subscriptions.purge(sub.id);
    return mobileError(410, "push_subscription_gone", "Subscription expired and was removed.");
  }
  if (!result.ok) {
    return mobileError(502, "push_delivery_failed", "Could not deliver test push notification.");
  }
  return mobileJson(200, { sent: true, status: result.status });
}

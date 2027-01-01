import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileJson, requireMobileAuth } from "../../../../lib/mobile-http";
import { purgePushSubscriptions } from "../../../../lib/web-push-fanout";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/disconnect",
    skipLastSeenUpdate: true,
    allowUnacknowledgedPrivacyNotice: true,
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;

  const nowIso = new Date().toISOString();
  await db.system.mobile_devices.update(device.deviceRowId, {
    revokedAt: nowIso,
    lastSeenAt: nowIso,
  });

  await db.system.audit_events.create({
    action: "mobile.device_disconnected",
    targetType: "mobile_device",
    targetId: device.deviceRowId,
    outcome: "ok",
    summary: "Connected mobile device disconnected itself.",
    createdAt: nowIso,
  });

  await purgePushSubscriptions(db, { deviceUid: device.deviceUid });

  return mobileJson(200, { success: true });
}

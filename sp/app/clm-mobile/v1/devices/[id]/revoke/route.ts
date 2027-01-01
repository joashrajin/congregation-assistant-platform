import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  requireMobileAuth,
} from "../../../../../../lib/mobile-http";
import { purgePushSubscriptions } from "../../../../../../lib/web-push-fanout";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const targetDeviceUid = (request.params.id ?? "").trim();
  const routePath = `/clm-mobile/v1/devices/${targetDeviceUid}/revoke`;

  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath,
    requiredScopes: ["schedule:read", "session:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;

  if (device.mode !== "admin") {
    return mobileError(
      403,
      "forbidden",
      "Only administrator devices can disconnect devices.",
    );
  }

  if (targetDeviceUid === "") {
    return mobileError(400, "invalid_request", "Device ID is required.");
  }

  if (targetDeviceUid === device.deviceUid) {
    return mobileError(
      409,
      "current_device",
      "Use Sign out on this device to disconnect it.",
    );
  }

  const rows = await db.system.mobile_devices.list({
    where: { deviceUid: targetDeviceUid },
    limit: 1,
  });
  const target = rows[0];
  if (!target) {
    return mobileError(404, "not_found", "Connected device not found.");
  }

  if (!target.revokedAt) {
    await db.system.mobile_devices.update(target.id, {
      revokedAt: new Date().toISOString(),
    });
    await db.system.audit_events.create({
      action: "mobile.device_revoked",
      targetType: "mobile_device",
      targetId: target.id,
      outcome: "ok",
      summary: "Disconnected mobile device via administrator device.",
    });
  }

  await purgePushSubscriptions(db, { deviceUid: target.deviceUid });

  return mobileJson(200, { success: true });
}

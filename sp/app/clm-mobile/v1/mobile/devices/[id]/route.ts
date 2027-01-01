import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  canManageDeviceRow,
  isValidRouteId,
  requireAdminDevice,
} from "../../../../../../lib/mobile-admin-pairing";
import { mobileError, mobileJson } from "../../../../../../lib/mobile-http";
import { purgePushSubscriptions } from "../../../../../../lib/web-push-fanout";

export const access = "anyone";

export async function DELETE(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const targetDeviceUid = (request.params.id ?? "").trim();
  const routePath = `/clm-mobile/v1/mobile/devices/${targetDeviceUid}`;

  const auth = await requireAdminDevice(
    request,
    db,
    "DELETE",
    routePath,
    ["schedule:read", "session:self"],
    "Only administrator devices can revoke connected devices.",
  );
  if (!auth.ok || !auth.device) {
    return auth.response!;
  }
  const caller = auth.device;

  if (!isValidRouteId(targetDeviceUid)) {
    return mobileError(400, "invalid_request", "Device ID is required.");
  }
  if (targetDeviceUid === caller.deviceUid) {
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
    return mobileError(404, "not_found", "Device not found.");
  }
  if (!canManageDeviceRow(target, caller)) {
    return mobileError(403, "forbidden", "You are not allowed to revoke this device.");
  }

  if (!target.revokedAt) {
    const nowIso = new Date().toISOString();
    await db.system.mobile_devices.update(target.id, {
      revokedAt: nowIso,
    });
    await db.system.audit_events.create({
      action: "mobile.device.revoke",
      targetType: "mobile_device",
      targetId: target.id,
      outcome: "ok",
      summary: "Disconnected mobile device via admin route.",
      createdAt: nowIso,
    });
  }

  await purgePushSubscriptions(db, { deviceUid: target.deviceUid });

  return mobileJson(200, { success: true });
}

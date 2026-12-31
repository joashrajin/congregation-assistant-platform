import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  canManageDeviceRow,
  isValidRouteId,
  requireAdminDevice,
} from "../../../../../../lib/mobile-admin-pairing";
import { mobileError, mobileJson } from "../../../../../../lib/mobile-http";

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

    try {
      const subs = await db.system.push_subscriptions.list({
        where: { deviceUid: target.deviceUid },
        limit: 5,
      });
      for (let i = 0; i < subs.length; i += 1) {
        const sub = subs[i];
        if (sub) {
          await db.system.push_subscriptions.purge(sub.id);
        }
      }
    } catch {
      // Best-effort cleanup of push subscription for revoked device.
    }
  }

  return mobileJson(200, { success: true });
}

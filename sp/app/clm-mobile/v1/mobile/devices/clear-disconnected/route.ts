import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  MAX_DISCONNECTED_SCAN_LIMIT,
  canManageDeviceRow,
  requireAdminDevice,
} from "../../../../../../lib/mobile-admin-pairing";
import { parseMobileDateTimeMs } from "../../../../../../lib/mobile-auth";
import { mobileJson } from "../../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireAdminDevice(
    request,
    db,
    "POST",
    "/clm-mobile/v1/mobile/devices/clear-disconnected",
    ["schedule:read", "session:self"],
    "Only administrator devices can clear disconnected devices.",
  );
  if (!auth.ok || !auth.device) {
    return auth.response!;
  }
  const caller = auth.device;

  const deviceRows = await db.system.mobile_devices.list({
    orderBy: { createdAt: "asc" },
    limit: MAX_DISCONNECTED_SCAN_LIMIT,
  });

  const nowMs = Date.now();
  const clearable: { id: number; deviceUid: string }[] = [];
  for (let i = 0; i < deviceRows.length; i += 1) {
    const row = deviceRows[i];
    if (!row) continue;
    if (row.deviceUid === caller.deviceUid) continue;
    if (!canManageDeviceRow(row, caller)) continue;
    const refreshExpMs = parseMobileDateTimeMs(row.refreshExpiresAt);
    const isExpired = !Number.isFinite(refreshExpMs) || refreshExpMs < nowMs;
    if (row.revokedAt || isExpired) {
      clearable.push({ id: row.id, deviceUid: row.deviceUid });
    }
  }

  let cleared = 0;
  const nowIso = new Date(nowMs).toISOString();
  for (let i = 0; i < clearable.length; i += 1) {
    const target = clearable[i];
    if (!target) continue;

    try {
      const nonces = await db.system.mobile_request_nonces.list({
        where: { deviceUid: target.deviceUid },
        limit: 100,
      });
      for (let n = 0; n < nonces.length; n += 1) {
        const nonceRow = nonces[n];
        if (nonceRow) {
          await db.system.mobile_request_nonces.purge(nonceRow.id);
        }
      }
    } catch {
      // Best-effort cleanup of replay nonces for cleared device.
    }

    try {
      const subs = await db.system.push_subscriptions.list({
        where: { deviceUid: target.deviceUid },
        limit: 5,
      });
      for (let s = 0; s < subs.length; s += 1) {
        const subRow = subs[s];
        if (subRow) {
          await db.system.push_subscriptions.purge(subRow.id);
        }
      }
    } catch {
      // Best-effort cleanup of push subscriptions for cleared device.
    }

    await db.system.mobile_devices.purge(target.id);
    await db.system.audit_events.create({
      action: "mobile.device.clear",
      targetType: "mobile_device",
      targetId: target.id,
      outcome: "ok",
      summary: "Cleared disconnected mobile device record.",
      createdAt: nowIso,
    });
    cleared += 1;
  }

  return mobileJson(200, { cleared });
}

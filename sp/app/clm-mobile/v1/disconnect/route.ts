import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { authenticateMobileRequest, mobileJson } from "../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateMobileRequest({
    method: "POST",
    routePath: "/clm-mobile/v1/disconnect",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
    requiredScopes: [],
    skipLastSeenUpdate: true,
  });
  const device = auth.device;
  if (!auth.ok || !device) {
    return auth.error ?? mobileJson(401, { code: "clm_mobile_auth_failed", message: "Unauthorized", data: { status: 401 } });
  }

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

  return mobileJson(200, { success: true });
}

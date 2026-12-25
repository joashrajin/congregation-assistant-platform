import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  MOBILE_ACCESS_TTL_MS,
  MOBILE_NEVER_EXPIRES,
  MOBILE_NEVER_EXPIRES_ISO,
  formatMobileDateTime,
  generateMobileToken,
  hashMobileSecret,
} from "../../../../../lib/mobile-auth";
import { authenticateMobileRequest, mobileJson } from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateMobileRequest({
    method: "POST",
    routePath: "/clm-mobile/v1/token/refresh",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
    requiredScopes: ["schedule:read", "session:self"],
    isRefresh: true,
  });
  const device = auth.device;
  if (!auth.ok || !device) {
    return auth.error ?? mobileJson(401, { code: "clm_mobile_auth_failed", message: "Unauthorized", data: { status: 401 } });
  }

  const now = new Date();
  const accessEndDate = new Date(now.getTime() + MOBILE_ACCESS_TTL_MS);
  const accessToken = generateMobileToken();
  const refreshToken = generateMobileToken();

  await db.system.mobile_devices.update(device.deviceRowId, {
    accessTokenHash: hashMobileSecret("mobile.access", accessToken, device.tokenKey),
    accessExpiresAt: accessEndDate.toISOString(),
    refreshTokenHash: hashMobileSecret("mobile.refresh", refreshToken, device.tokenKey),
    refreshExpiresAt: MOBILE_NEVER_EXPIRES_ISO,
    lastSeenAt: now.toISOString(),
  });

  return mobileJson(200, {
    deviceId: device.deviceUid,
    mode: device.mode,
    scopes: device.scopes,
    accessToken,
    accessExpiresAt: formatMobileDateTime(accessEndDate),
    refreshToken,
    refreshExpiresAt: MOBILE_NEVER_EXPIRES,
  });
}

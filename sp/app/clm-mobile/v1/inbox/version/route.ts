import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { readConfiguredKeys } from "../../../../../lib/crypto";
import { computeInboxVersion, hashMobileSecret } from "../../../../../lib/mobile-auth";
import { mobileError, mobileJson, parseJsonObject } from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const keys = readConfiguredKeys();
  if (!keys.tokenKey || !keys.dataKey || !keys.keysDistinct) {
    return mobileError(503, "mobile_unavailable", "Mobile authentication keys are not configured.");
  }

  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Expected a JSON object body.");
  }
  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (token.length < 16 || token.length > 256) {
    return mobileError(401, "invalid_token", "Invalid inbox version token.");
  }

  const tokenHash = hashMobileSecret("mobile.inbox_version", token, keys.tokenKey);
  const devices = await db.system.mobile_devices.list({
    where: { inboxVersionTokenHash: tokenHash },
    limit: 1,
  });
  const device = devices[0];
  if (!device || device.revokedAt) {
    return mobileError(401, "invalid_token", "Invalid inbox version token.");
  }

  const rows = await db.system.mobile_notifications.list({
    where: { participantId: device.participantId },
    limit: 50,
  });
  const versionInput: { notificationUid: string; readAt: string | null }[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row) {
      versionInput.push({ notificationUid: row.notificationUid, readAt: row.readAt });
    }
  }

  return mobileJson(200, {
    version: computeInboxVersion(versionInput),
  });
}

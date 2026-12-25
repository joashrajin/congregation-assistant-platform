import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { readConfiguredKeys } from "../../../../../lib/crypto";
import {
  computeInboxVersion,
  hashInboxVersionToken,
  parseMobileDateTimeMs,
} from "../../../../../lib/mobile-auth";
import { mobileJson, parseJsonObject } from "../../../../../lib/mobile-http";

const INBOX_VERSION_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const keys = readConfiguredKeys();
  if (!keys.tokenKey || !keys.dataKey || !keys.keysDistinct) {
    return mobileJson(200, { version: "" });
  }

  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileJson(200, { version: "" });
  }
  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (!INBOX_VERSION_TOKEN_PATTERN.test(token)) {
    return mobileJson(200, { version: "" });
  }

  const tokenHash = hashInboxVersionToken(token, keys.tokenKey);
  const devices = await db.system.mobile_devices.list({
    where: { inboxVersionTokenHash: tokenHash },
    limit: 1,
  });
  const device = devices[0];
  if (!device || device.revokedAt) {
    return mobileJson(200, { version: "" });
  }

  const refreshExpiryMs = parseMobileDateTimeMs(device.refreshExpiresAt);
  if (!Number.isFinite(refreshExpiryMs) || refreshExpiryMs <= Date.now()) {
    return mobileJson(200, { version: "" });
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

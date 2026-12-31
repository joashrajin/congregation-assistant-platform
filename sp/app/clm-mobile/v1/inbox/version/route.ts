import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { readValidConfiguredKeys } from "../../../../../lib/crypto";
import {
  computeInboxVersion,
  hashInboxVersionToken,
  parseMobileDateTimeMs,
} from "../../../../../lib/mobile-auth";
import {
  isPrivacyNoticeAckPending,
  listRecentMobileNotifications,
  mobileJson,
  parseJsonObject,
} from "../../../../../lib/mobile-http";

const INBOX_VERSION_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const keys = readValidConfiguredKeys();
  if (!keys) {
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

  const [participant, settingsRows] = await Promise.all([
    db.system.participants.get(device.participantId),
    db.system.workspace_settings.list({
      where: { singletonKey: "default" },
      limit: 1,
    }),
  ]);
  if (!participant || !participant.active) {
    return mobileJson(200, { version: "" });
  }
  if (isPrivacyNoticeAckPending(settingsRows[0], participant.privacyNoticeRevisionAck)) {
    return mobileJson(200, { version: "" });
  }

  const rows = await listRecentMobileNotifications(db, device.participantId);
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

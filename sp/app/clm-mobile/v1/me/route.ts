import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { authenticateMobileRequest, mobileJson } from "../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateMobileRequest({
    method: "GET",
    routePath: "/clm-mobile/v1/me",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
    requiredScopes: [],
  });
  const device = auth.device;
  if (!auth.ok || !device) {
    return auth.error ?? mobileJson(401, { code: "clm_mobile_auth_failed", message: "Unauthorized", data: { status: 401 } });
  }

  const [settingsRows, activeCardSample] = await Promise.all([
    db.system.workspace_settings.list({
      where: { singletonKey: "default" },
      limit: 1,
    }),
    db.system.hall_bridge_cards.list({
      where: { active: true },
      limit: 1,
    }),
  ]);
  const settings = settingsRows[0];

  const basePayload: {
    deviceId: string;
    mode: string;
    scopes: string[];
    participant: { participantId: string; displayName: string };
    accessExpiresAt: string;
    refreshExpiresAt: string;
    isAdministrator: boolean;
    maintenance: boolean;
    privacyNotice?: { revision: number; text: string; buttonLabel: string };
  } = {
    deviceId: device.deviceUid,
    mode: device.mode,
    scopes: device.scopes,
    participant: {
      participantId: device.participantUid,
      displayName: device.participantDisplayName,
    },
    accessExpiresAt: device.accessExpiresAt,
    refreshExpiresAt: device.refreshExpiresAt,
    isAdministrator: device.mode === "admin",
    maintenance: device.mode === "admin" || activeCardSample.length > 0,
  };

  if (
    settings &&
    settings.privacyNoticeEnabled &&
    settings.privacyNoticeText &&
    settings.privacyNoticeText.trim() !== "" &&
    device.participantPrivacyAckRev < settings.privacyNoticeRevision
  ) {
    basePayload.privacyNotice = {
      revision: settings.privacyNoticeRevision,
      text: settings.privacyNoticeText,
      buttonLabel: settings.privacyNoticeButtonLabel,
    };
  }

  return mobileJson(200, basePayload);
}

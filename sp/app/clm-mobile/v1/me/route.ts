import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileJson, requireMobileAuth } from "../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/me",
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;

  const [settingsRows, activeCardSample] = await Promise.all([
    db.system.workspace_settings.list({
      where: { singletonKey: "default" },
      limit: 1,
    }),
    device.mode === "admin"
      ? Promise.resolve([] as Array<{ id: number }>)
      : db.system.hall_bridge_cards.list({
          where: { active: true },
          limit: 1,
          columns: { id: true },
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

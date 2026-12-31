import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { canAccessAttendance } from "../../../../lib/mobile-attendance";
import { canActAsGroupLeader } from "../../../../lib/mobile-field-service";
import { buildLocalGroups } from "../../../../lib/mobile-hall-duties";
import {
  isPrivacyNoticeAckPending,
  mobileJson,
  requireMobileAuth,
} from "../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/me",
    allowUnacknowledgedPrivacyNotice: true,
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;

  const isLeader = canActAsGroupLeader(
    device.mode,
    device.participantRoleKind,
    device.participantGroupLabel,
  );

  const [settingsRows, activeCardSample, groupParticipants] = await Promise.all([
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
    isLeader
      ? db.system.participants.list({
          where: { active: true },
          limit: 2500,
          columns: { groupLabel: true },
        })
      : Promise.resolve([] as Array<{ groupLabel: string | null }>),
  ]);
  const settings = settingsRows[0];

  const canViewAttendance = canAccessAttendance(
    device.scopes,
    device.participantRoleKind,
    "attendance:read",
  );
  const canEditAttendance = canAccessAttendance(
    device.scopes,
    device.participantRoleKind,
    "attendance:write",
  );

  const basePayload: {
    deviceId: string;
    mode: string;
    scopes: string[];
    participant: { participantId: string; displayName: string };
    accessExpiresAt: string;
    refreshExpiresAt: string;
    isAdministrator: boolean;
    maintenance: boolean;
    canViewAttendance: boolean;
    canEditAttendance: boolean;
    groupLeader?: {
      groups: { id: number; label: string; role: string }[];
      canReadReports: boolean;
      canEnterMissingReports: boolean;
    };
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
    canViewAttendance,
    canEditAttendance,
  };

  if (isLeader && device.participantGroupLabel) {
    const groups = buildLocalGroups(groupParticipants);
    const labelTarget = device.participantGroupLabel.trim();
    const matched = groups.filter((g) => g.label === labelTarget);
    const firstMatch = matched[0];
    if (firstMatch) {
      basePayload.groupLeader = {
        groups: [{ id: firstMatch.id, label: firstMatch.label, role: "overseer" }],
        canReadReports: true,
        canEnterMissingReports: true,
      };
    }
  }

  if (settings) {
    if (isPrivacyNoticeAckPending(settings, device.participantPrivacyAckRev)) {
      basePayload.privacyNotice = {
        revision: settings.privacyNoticeRevision,
        text: settings.privacyNoticeText ?? "",
        buttonLabel: settings.privacyNoticeButtonLabel,
      };
    }
  }

  return mobileJson(200, basePayload);
}

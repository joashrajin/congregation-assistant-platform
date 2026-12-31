import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileJson, requireMobileAuth } from "../../../../lib/mobile-http";
import { canManagePublicTalks } from "../../../../lib/mobile-ministry";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/public-talk-programme",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const canManage = canManagePublicTalks(device.mode, device.participantRoleKind);
  const [talks, awayTalks] = await Promise.all([
    db.system.public_talks.list({ limit: 200 }),
    db.system.away_talks.list({ limit: 100 }),
  ]);
  const visible = canManage ? talks : talks.filter((t) => !t.isDraft);
  return mobileJson(200, {
    contractVersion: 1,
    canManage,
    talks: visible.map((t) => ({
      id: t.talkUid,
      date: t.talkDate,
      outlineNumber: t.outlineNumber ?? null,
      title: t.title,
      speakerName: t.speakerName,
      speakerCongregation: t.speakerCongregation,
      chairmanName: t.chairmanName ?? null,
      watchtowerReaderName: t.watchtowerReaderName ?? null,
      hospitalityGroup: t.hospitalityGroup ?? null,
      hospitalityHostName: t.hospitalityHostName ?? null,
      isDraft: t.isDraft,
    })),
    awayTalks: awayTalks.map((a) => ({
      id: a.awayTalkUid,
      date: a.talkDate,
      speakerName: a.speakerName,
      hostCongregation: a.hostCongregation,
      outlineNumber: a.outlineNumber ?? null,
      title: a.title,
    })),
  });
}

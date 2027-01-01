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
    canManage
      ? db.system.public_talks.list({
          orderBy: { talkDate: "desc" },
          limit: 200,
          columns: {
            talkUid: true,
            talkDate: true,
            outlineNumber: true,
            title: true,
            speakerName: true,
            speakerCongregation: true,
            chairmanName: true,
            watchtowerReaderName: true,
            hospitalityGroup: true,
            hospitalityHostName: true,
            isDraft: true,
          },
        })
      : db.system.public_talks.list({
          where: { isDraft: false },
          orderBy: { talkDate: "desc" },
          limit: 200,
          columns: {
            talkUid: true,
            talkDate: true,
            outlineNumber: true,
            title: true,
            speakerName: true,
            speakerCongregation: true,
            chairmanName: true,
            watchtowerReaderName: true,
            hospitalityGroup: true,
            hospitalityHostName: true,
            isDraft: true,
          },
        }),
    db.system.away_talks.list({
      orderBy: { talkDate: "desc" },
      limit: 100,
      columns: {
        awayTalkUid: true,
        talkDate: true,
        speakerName: true,
        hostCongregation: true,
        outlineNumber: true,
        title: true,
      },
    }),
  ]);
  const orderedTalks = [...talks].reverse();
  const orderedAwayTalks = [...awayTalks].reverse();
  const visible = canManage ? orderedTalks : orderedTalks.filter((t) => !t.isDraft);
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
    awayTalks: orderedAwayTalks.map((a) => ({
      id: a.awayTalkUid,
      date: a.talkDate,
      speakerName: a.speakerName,
      hostCongregation: a.hostCongregation,
      outlineNumber: a.outlineNumber ?? null,
      title: a.title,
    })),
  });
}

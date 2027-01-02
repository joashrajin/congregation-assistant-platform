import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileJson, requireMobileAuth } from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/public-talks/speakers",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const [participants, talks] = await Promise.all([
    db.system.participants.list({
      where: { active: true },
      limit: 500,
      columns: {
        participantUid: true,
        displayName: true,
        roleKind: true,
      },
    }),
    db.system.public_talks.list({
      orderBy: { talkDate: "desc" },
      limit: 300,
      columns: {
        speakerName: true,
        speakerCongregation: true,
      },
    }),
  ]);

  const localSpeakers = participants
    .filter(
      (p) =>
        p.roleKind === "elder" ||
        p.roleKind === "coordinator" ||
        p.roleKind === "secretary" ||
        p.roleKind === "ministerial_servant",
    )
    .map((p) => ({
      id: p.participantUid,
      name: p.displayName,
      roleKind: p.roleKind,
    }));

  const seenVisiting: Record<string, true> = {};
  const visitingSpeakers: { name: string; congregation: string }[] = [];
  for (let i = 0; i < talks.length; i += 1) {
    const t = talks[i];
    if (!t || t.speakerName.trim() === "") continue;
    const key = `${t.speakerName.trim()}|${t.speakerCongregation.trim()}`;
    if (Object.hasOwn(seenVisiting, key)) continue;
    seenVisiting[key] = true;
    visitingSpeakers.push({
      name: t.speakerName.trim(),
      congregation: t.speakerCongregation.trim(),
    });
  }

  return mobileJson(200, {
    localSpeakers,
    visitingSpeakers,
  });
}

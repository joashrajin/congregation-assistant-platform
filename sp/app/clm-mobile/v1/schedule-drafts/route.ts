import { createHash } from "node:crypto";
import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../lib/mobile-http";
import { canManagePublicTalks } from "../../../../lib/mobile-ministry";

export const access = "anyone";

function tokenForDraft(kind: string, month: string, count: number): string {
  return createHash("sha256").update(`${kind}|${month}|${count}`).digest("hex").slice(0, 32);
}

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/schedule-drafts",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (device.mode !== "admin" && !canManagePublicTalks(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Schedule drafts require an administrator device.");
  }

  const [pubRows, talks] = await Promise.all([
    db.system.schedule_draft_publications.list({
      limit: 200,
      columns: {
        draftKey: true,
        published: true,
        publishedAt: true,
        stateToken: true,
      },
    }),
    db.system.public_talks.list({
      where: { isDraft: true },
      orderBy: { talkDate: "asc" },
      limit: 300,
      columns: {
        talkDate: true,
        isDraft: true,
      },
    }),
  ]);

  const waitingByMonth: Record<string, number> = {};
  for (let i = 0; i < talks.length; i += 1) {
    const t = talks[i];
    if (!t || !t.isDraft) continue;
    const m = t.talkDate.slice(0, 7);
    const prev = Object.hasOwn(waitingByMonth, m) ? waitingByMonth[m] ?? 0 : 0;
    waitingByMonth[m] = prev + 1;
  }

  const pubByKey: Record<string, { published: boolean; publishedAt: string | null; stateToken: string }> = {};
  for (let i = 0; i < pubRows.length; i += 1) {
    const r = pubRows[i];
    if (!r) continue;
    pubByKey[r.draftKey] = {
      published: r.published,
      publishedAt: r.publishedAt ?? null,
      stateToken: r.stateToken,
    };
  }

  const months = Object.keys(waitingByMonth).sort();
  const drafts: unknown[] = [];
  for (let i = 0; i < months.length; i += 1) {
    const month = months[i];
    if (!month) continue;
    const waiting = waitingByMonth[month] ?? 0;
    const key = `publicTalks|${month}`;
    const rec = Object.hasOwn(pubByKey, key) ? pubByKey[key] : undefined;
    drafts.push({
      kind: "publicTalks",
      month,
      published: rec ? rec.published : false,
      publishedAt: rec ? rec.publishedAt : null,
      waiting,
      people: waiting,
      stateToken: rec ? rec.stateToken : tokenForDraft("publicTalks", month, waiting),
    });
  }

  return mobileJson(200, {
    contractVersion: 1,
    drafts,
  });
}

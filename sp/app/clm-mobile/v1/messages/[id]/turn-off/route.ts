import { randomBytes } from "node:crypto";
import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../lib/mobile-http";
import { computeNoticeBoardVersion } from "../../../../../../lib/mobile-notices";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const noticeUid = (request.params.id ?? "").trim();
  if (noticeUid === "" || noticeUid.length > 64) {
    return mobileError(400, "invalid_request", "Invalid notice ID.");
  }

  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/messages/${noticeUid}/turn-off`,
    requiredScopes: ["assignments:self", "schedule:read", "session:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (device.mode !== "admin") {
    return mobileError(403, "forbidden", "Only an administrator can remove notices.");
  }

  const rows = await db.system.notices.list({ where: { noticeUid }, limit: 1 });
  const existing = rows[0];
  if (!existing) {
    return mobileError(404, "not_found", "Notice not found.");
  }

  const nowIso = new Date().toISOString();
  await db.system.notices.update(existing.id, {
    turnedOffAt: nowIso,
    isPinned: false,
    revision: randomBytes(16).toString("hex") as string,
    updatedAt: nowIso,
  });

  const allNotices = await db.system.notices.list({
    where: { turnedOffAt: { isNull: true } },
    orderBy: { createdAt: "desc" },
    limit: 150,
    columns: { noticeUid: true, revision: true, turnedOffAt: true },
  });

  return mobileJson(200, {
    success: true,
    version: computeNoticeBoardVersion(allNotices),
  });
}

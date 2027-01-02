import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileJson } from "../../../../../lib/mobile-http";
import { computeNoticeBoardVersion } from "../../../../../lib/mobile-notices";

export const access = "anyone";

export async function GET(_request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const rows = await db.system.notices.list({
    where: { turnedOffAt: { isNull: true } },
    orderBy: { createdAt: "desc" },
    limit: 150,
    columns: { noticeUid: true, revision: true, turnedOffAt: true },
  });
  return mobileJson(200, {
    version: computeNoticeBoardVersion(rows),
  });
}

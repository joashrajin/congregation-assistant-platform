import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/away-dates/remove",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const body = parseJsonObject(request.body);
  const key = body && typeof body.key === "string" ? body.key.trim() : "";
  if (key === "") {
    return mobileError(400, "invalid_request", "key is required.");
  }
  const device = auth.device!;
  const rows = await db.system.away_dates.list({
    where: { awayKey: key },
    limit: 1,
  });
  const row = rows[0];
  if (row && row.participantId === device.participantRowId) {
    await db.system.away_dates.purge(row.id);
  }
  return mobileJson(200, { removed: true, key });
}

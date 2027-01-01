import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../lib/mobile-http";
import { isElderAuthorized } from "../../../../../lib/mobile-care-and-witnessing";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/shepherding-calls/overview",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!isElderAuthorized(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Shepherding overview is restricted to elders.");
  }
  const rows = await db.system.shepherding_calls.list({
    limit: 500,
    columns: { status: true },
  });
  let planned = 0;
  let completed = 0;
  let skipped = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r) continue;
    if (r.status === "completed") completed += 1;
    else if (r.status === "skipped") skipped += 1;
    else planned += 1;
  }
  return mobileJson(200, {
    contractVersion: 1,
    totals: { total: rows.length, planned, completed, skipped },
  });
}

import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/participants",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (device.mode !== "admin") {
    return mobileError(403, "forbidden", "Participant directory requires an administrator device.");
  }
  const rows = await db.system.participants.list({ limit: 500 });
  return mobileJson(200, {
    participants: rows.map((p) => ({
      id: p.participantUid,
      displayName: p.displayName,
      groupLabel: p.groupLabel ?? null,
      roleKind: p.roleKind,
      active: p.active,
    })),
  });
}

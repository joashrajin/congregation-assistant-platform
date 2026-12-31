import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  requireAdminDevice,
  sortParticipantsByName,
} from "../../../../../lib/mobile-admin-pairing";
import { mobileJson } from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireAdminDevice(
    request,
    db,
    "GET",
    "/clm-mobile/v1/mobile/participants",
    ["participants:read", "schedule:read"],
    "Only administrator devices can list pairing participants.",
  );
  if (!auth.ok || !auth.device) {
    return auth.response!;
  }

  const rows = await db.system.participants.list({
    where: { active: true },
    limit: 2000,
  });
  const sorted = sortParticipantsByName(rows);
  const out: { id: string; displayName: string; groupLabel: string }[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const p = sorted[i];
    if (p) {
      out.push({
        id: p.participantUid,
        displayName: p.displayName,
        groupLabel: p.groupLabel ?? "",
      });
    }
  }

  return mobileJson(200, out);
}

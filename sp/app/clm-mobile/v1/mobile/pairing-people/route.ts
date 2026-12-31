import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  buildPairingPersonEntry,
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
    "/clm-mobile/v1/mobile/pairing-people",
    ["schedule:read", "session:self"],
    "Only administrator devices can view pairing people.",
  );
  if (!auth.ok || !auth.device) {
    return auth.response!;
  }
  const caller = auth.device;

  const rows = await db.system.participants.list({
    where: { active: true },
    limit: 500,
  });
  const sorted = sortParticipantsByName(rows);
  const people: Record<string, unknown>[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const p = sorted[i];
    if (p) {
      people.push(buildPairingPersonEntry(p, caller, true));
    }
  }

  return mobileJson(200, {
    people,
    accounts: [],
  });
}

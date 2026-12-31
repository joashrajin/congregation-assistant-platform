import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileJson, requireMobileAuth } from "../../../../lib/mobile-http";
import { parseStringListJson } from "../../../../lib/mobile-requests";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/public-witnessing",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const shifts = await db.system.public_witnessing_shifts.list({
    where: { active: true },
    limit: 200,
  });

  return mobileJson(200, {
    contractVersion: 1,
    shifts: shifts.map((s) => {
      const booked = parseStringListJson(s.bookedJson);
      return {
        id: s.shiftUid,
        date: s.shiftDate,
        startTime: s.startTime,
        endTime: s.endTime,
        locationLabel: s.locationLabel,
        capacity: s.capacity,
        bookedCount: booked.length,
        youBooked: booked.includes(device.participantUid),
        full: booked.length >= s.capacity,
      };
    }),
  });
}

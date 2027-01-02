import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileJson, requireMobileAuth } from "../../../../lib/mobile-http";
import {
  getMergedShiftBookedParticipants,
  loadWitnessingBookingsByShift,
} from "../../../../lib/witnessing-bookings";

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

  const activeShiftUids: string[] = [];
  for (let i = 0; i < shifts.length; i += 1) {
    const s = shifts[i];
    if (s) {
      activeShiftUids.push(s.shiftUid);
    }
  }

  const bookingsByShift =
    activeShiftUids.length > 0 ? await loadWitnessingBookingsByShift(db, activeShiftUids) : {};

  return mobileJson(200, {
    contractVersion: 1,
    shifts: shifts.map((s) => {
      const booked = getMergedShiftBookedParticipants(bookingsByShift, s.shiftUid, s.bookedJson);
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

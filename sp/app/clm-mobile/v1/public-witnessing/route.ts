import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileJson, requireMobileAuth } from "../../../../lib/mobile-http";
import { mergeShiftBookedParticipants } from "../../../../lib/witnessing-bookings";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/public-witnessing",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const [shifts, bookings] = await Promise.all([
    db.system.public_witnessing_shifts.list({
      where: { active: true },
      limit: 200,
    }),
    db.system.public_witnessing_bookings.list({
      limit: 2000,
    }),
  ]);

  const bookingsByShift: Record<string, Array<{ participantUid: string }>> = {};
  for (let i = 0; i < bookings.length; i += 1) {
    const b = bookings[i];
    if (!b) continue;
    const list = bookingsByShift[b.shiftUid];
    if (list) {
      list.push(b);
    } else {
      bookingsByShift[b.shiftUid] = [b];
    }
  }

  return mobileJson(200, {
    contractVersion: 1,
    shifts: shifts.map((s) => {
      const shiftBookings = bookingsByShift[s.shiftUid] ?? [];
      const booked = mergeShiftBookedParticipants(shiftBookings, s.bookedJson);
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

import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../../lib/mobile-http";
import { migrateLegacyShiftBookings } from "../../../../../../../lib/witnessing-bookings";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/public-witnessing/shifts/${id}/cancel`,
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const rows = await db.system.public_witnessing_shifts.list({
    where: { shiftUid: id },
    limit: 1,
  });
  const shift = rows[0];
  if (!shift) {
    return mobileError(404, "not_found", "Witnessing shift not found.");
  }

  await migrateLegacyShiftBookings(db, shift);

  const ownRows = await db.system.public_witnessing_bookings.list({
    where: { shiftUid: shift.shiftUid, participantUid: device.participantUid },
    limit: 1,
  });
  const ownBooking = ownRows[0];
  if (ownBooking) {
    await db.system.public_witnessing_bookings.purge(ownBooking.id);
  }

  const remaining = await db.system.public_witnessing_bookings.list({
    where: { shiftUid: shift.shiftUid },
    limit: Math.max(shift.capacity + 10, 50),
  });
  return mobileJson(200, { id: shift.shiftUid, booked: false, bookedCount: remaining.length });
}

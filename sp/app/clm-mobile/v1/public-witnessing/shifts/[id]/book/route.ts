import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../../lib/mobile-http";
import {
  isUniqueViolationError,
  migrateLegacyShiftBookings,
} from "../../../../../../../lib/witnessing-bookings";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/public-witnessing/shifts/${id}/book`,
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const rows = await db.system.public_witnessing_shifts.list({
    where: { shiftUid: id },
    limit: 1,
  });
  const shift = rows[0];
  if (!shift || !shift.active) {
    return mobileError(404, "not_found", "Witnessing shift not found.");
  }

  await migrateLegacyShiftBookings(db, shift);

  const listLimit = Math.max(shift.capacity + 10, 50);
  const existing = await db.system.public_witnessing_bookings.list({
    where: { shiftUid: shift.shiftUid },
    limit: listLimit,
  });
  const takenSlots: number[] = [];
  for (let i = 0; i < existing.length; i += 1) {
    const row = existing[i];
    if (!row) continue;
    if (row.participantUid === device.participantUid) {
      return mobileJson(200, { id: shift.shiftUid, booked: true, bookedCount: existing.length });
    }
    if (!takenSlots.includes(row.slotIndex)) {
      takenSlots.push(row.slotIndex);
    }
  }

  if (shift.capacity <= 0) {
    return mobileError(409, "shift_full", "This witnessing shift is already full.");
  }

  for (let slotIndex = 0; slotIndex < shift.capacity; slotIndex += 1) {
    if (takenSlots.includes(slotIndex)) {
      continue;
    }
    try {
      await db.system.public_witnessing_bookings.create({
        shiftUid: shift.shiftUid,
        slotIndex,
        participantUid: device.participantUid,
        bookedAt: new Date().toISOString(),
      });
      const updated = await db.system.public_witnessing_bookings.list({
        where: { shiftUid: shift.shiftUid },
        limit: listLimit,
      });
      return mobileJson(200, { id: shift.shiftUid, booked: true, bookedCount: updated.length });
    } catch (err) {
      if (!isUniqueViolationError(err)) {
        throw err;
      }
      const current = await db.system.public_witnessing_bookings.list({
        where: { shiftUid: shift.shiftUid },
        limit: listLimit,
      });
      for (let i = 0; i < current.length; i += 1) {
        const row = current[i];
        if (!row) continue;
        if (row.participantUid === device.participantUid) {
          return mobileJson(200, { id: shift.shiftUid, booked: true, bookedCount: current.length });
        }
        if (!takenSlots.includes(row.slotIndex)) {
          takenSlots.push(row.slotIndex);
        }
      }
    }
  }

  return mobileError(409, "shift_full", "This witnessing shift is already full.");
}

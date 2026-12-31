import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../../lib/mobile-http";
import { parseStringListJson } from "../../../../../../../lib/mobile-requests";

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
  const booked = parseStringListJson(shift.bookedJson);
  if (booked.includes(device.participantUid)) {
    return mobileJson(200, { id: shift.shiftUid, booked: true, bookedCount: booked.length });
  }
  if (booked.length >= shift.capacity) {
    return mobileError(409, "shift_full", "This witnessing shift is already full.");
  }
  booked.push(device.participantUid);
  await db.system.public_witnessing_shifts.update(shift.id, {
    bookedJson: JSON.stringify(booked),
    updatedAt: new Date().toISOString(),
  });
  return mobileJson(200, { id: shift.shiftUid, booked: true, bookedCount: booked.length });
}

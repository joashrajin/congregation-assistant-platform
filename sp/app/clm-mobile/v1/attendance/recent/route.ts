import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { canAccessAttendance } from "../../../../../lib/mobile-attendance";
import { addDaysIso } from "../../../../../lib/mobile-hall-duties";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/attendance/recent",
    requiredScopes: ["attendance:read", "schedule:read", "assignments:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (!canAccessAttendance(device.scopes, device.participantRoleKind, "attendance:read")) {
    return mobileError(403, "mobile_scope_denied", "This device cannot view attendance.");
  }

  const today = new Date().toISOString().slice(0, 10);
  const fromDate = addDaysIso(today, -364);

  const records = await db.system.attendance_records.list({
    where: { meetingDate: { gte: fromDate, lte: today } },
    orderBy: { meetingDate: "asc" },
    limit: 200,
  });

  const meetings: {
    kind: string;
    weekStart: string;
    date: string;
    attendance: number | null;
    inPersonAttendance: number | null;
    onlineAttendance: number | null;
    skipped: boolean;
    circuitVisit: boolean;
  }[] = [];

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    if (!rec) continue;
    meetings.push({
      kind: rec.kind,
      weekStart: rec.weekStart,
      date: rec.meetingDate,
      attendance: rec.attendance,
      inPersonAttendance: rec.inPersonAttendance,
      onlineAttendance: rec.onlineAttendance,
      skipped: rec.skipped,
      circuitVisit: rec.circuitVisit,
    });
  }

  return mobileJson(200, {
    today,
    from: fromDate,
    to: today,
    meetings,
  });
}

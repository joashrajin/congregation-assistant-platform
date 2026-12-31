import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  buildServiceYearAttendance,
  canAccessAttendance,
  currentServiceYearFor,
} from "../../../../../lib/mobile-attendance";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/attendance/service-year",
    requiredScopes: ["attendance:read", "schedule:read", "assignments:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (!canAccessAttendance(device.scopes, device.participantRoleKind, "attendance:read")) {
    return mobileError(403, "mobile_scope_denied", "This device cannot view attendance graphs.");
  }

  const today = new Date().toISOString().slice(0, 10);
  const yearRaw = (request.query.get("year") ?? "").trim();
  const serviceYear = yearRaw !== "" ? Number(yearRaw) : currentServiceYearFor(today);
  if (!Number.isInteger(serviceYear) || serviceYear < 2000 || serviceYear > 2100) {
    return mobileError(400, "invalid_request", "Provide a valid service year.");
  }

  const fromDate = `${String(serviceYear - 1)}-09-01`;
  const toDate = `${String(serviceYear)}-08-31`;
  const records = await db.system.attendance_records.list({
    where: { meetingDate: { gte: fromDate, lte: toDate } },
    orderBy: { meetingDate: "asc" },
    limit: 200,
  });

  return mobileJson(200, buildServiceYearAttendance(serviceYear, records, today));
}

import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";
import { buildReportKey, isOpenReportMonth } from "../../../../../lib/mobile-field-service";
import { computePioneerTotals, monthDateBounds } from "../../../../../lib/mobile-pioneers";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/pioneer-hours/carry-forward",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }
  const year = typeof body.year === "number" ? Math.floor(body.year) : 0;
  const month = typeof body.month === "number" ? Math.floor(body.month) : 0;
  const separateCredit = body.separateCredit === true;
  if (year < 2020 || year > 2100 || month < 1 || month > 12) {
    return mobileError(400, "invalid_request", "Valid year and month are required.");
  }
  const today = new Date().toISOString().slice(0, 10);
  if (!isOpenReportMonth(year, month, today)) {
    return mobileError(
      409,
      "report_month_closed",
      "Only last month and the current month can be submitted from the app.",
    );
  }
  const bounds = monthDateBounds(year, month);
  const device = auth.device!;
  const monthEntries = await db.system.pioneer_hour_entries.list({
    where: {
      participantId: device.participantRowId,
      entryDate: { gte: bounds.from, lte: bounds.to },
    },
    orderBy: { entryDate: "asc" },
    limit: 35,
  });
  const totals = computePioneerTotals(monthEntries);
  const hoursTenths = Math.round((totals.totalMinutes / 60) * 10);
  const creditHoursTenths = separateCredit
    ? Math.round((totals.totalCreditMinutes / 60) * 10)
    : null;
  const reportKey = buildReportKey(device.participantUid, year, month);
  const existingRows = await db.system.service_reports.list({
    where: { reportKey },
    limit: 1,
  });
  const existing = existingRows[0];
  if (existing && (existing.locked || existing.submittedBy === "congregation")) {
    return mobileError(
      409,
      "report_locked",
      "This report has already been recorded by the congregation.",
    );
  }
  const nowIso = new Date().toISOString();
  if (existing) {
    await db.system.service_reports.update(existing.id, {
      sharedInMinistry:
        totals.totalMinutes > 0 || totals.totalCreditMinutes > 0 || existing.sharedInMinistry,
      hoursTenths,
      creditHoursTenths: creditHoursTenths ?? existing.creditHoursTenths ?? undefined,
      submittedBy: "self",
      submittedByParticipantId: device.participantRowId,
      updatedAt: nowIso,
    });
  } else {
    await db.system.service_reports.create({
      reportKey,
      participantId: device.participantRowId,
      participantUid: device.participantUid,
      year,
      month,
      sharedInMinistry: totals.totalMinutes > 0 || totals.totalCreditMinutes > 0,
      bibleStudies: 0,
      auxiliaryPioneer: false,
      hoursTenths,
      creditHoursTenths: creditHoursTenths ?? undefined,
      submittedBy: "self",
      submittedByParticipantId: device.participantRowId,
      locked: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  return mobileJson(200, {
    year,
    month,
    hours: hoursTenths / 10,
    creditHours: creditHoursTenths !== null ? creditHoursTenths / 10 : null,
    carriedForward: true,
  });
}

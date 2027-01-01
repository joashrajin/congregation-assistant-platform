import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  MAX_BIBLE_STUDIES,
  MAX_REMARKS_CHARS,
  buildReportKey,
  currentMonthPeriod,
  hoursToTenths,
  isDueMonth,
  isOpenReportMonth,
  nextMonthFirstIso,
  previousMonthPeriod,
  tenthsToHours,
  type ServiceReportRowLike,
} from "../../../../lib/mobile-field-service";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../lib/mobile-http";

export const access = "anyone";

function formatSelfReport(row: ServiceReportRowLike) {
  return {
    sharedInMinistry: row.sharedInMinistry,
    bibleStudies: row.bibleStudies,
    auxiliaryPioneer: row.auxiliaryPioneer,
    hours: tenthsToHours(row.hoursTenths),
    creditHours: tenthsToHours(row.creditHoursTenths),
    remarks: row.submittedBy === "congregation" ? null : row.remarks,
    sentBy: row.submittedBy === "self" ? "you" : "congregation",
    locked: row.locked,
  };
}

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/reports",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  const today = new Date().toISOString().slice(0, 10);
  const prev = previousMonthPeriod(today);
  const cur = currentMonthPeriod(today);
  const periods = [prev, cur];

  const [prevRows, curRows] = await Promise.all([
    db.system.service_reports.list({
      where: { participantId: device.participantRowId, year: prev.year, month: prev.month },
      limit: 1,
    }),
    db.system.service_reports.list({
      where: { participantId: device.participantRowId, year: cur.year, month: cur.month },
      limit: 1,
    }),
  ]);

  const byKey: Record<string, ServiceReportRowLike> = {};
  const firstPrev = prevRows[0];
  if (firstPrev) {
    byKey[`${prev.year}-${prev.month}`] = firstPrev;
  }
  const firstCur = curRows[0];
  if (firstCur) {
    byKey[`${cur.year}-${cur.month}`] = firstCur;
  }

  const periodEntries: {
    month: number;
    year: number;
    due: boolean;
    dueFrom: string | null;
    report: {
      sharedInMinistry: boolean;
      bibleStudies: number;
      auxiliaryPioneer: boolean;
      hours: number | null;
      creditHours: number | null;
      remarks: string | null;
      sentBy: string;
      locked: boolean;
    } | null;
  }[] = [];

  for (let i = 0; i < periods.length; i += 1) {
    const p = periods[i];
    if (!p) continue;
    const key = `${p.year}-${p.month}`;
    const existing = Object.hasOwn(byKey, key) ? byKey[key] : undefined;
    periodEntries.push({
      month: p.month,
      year: p.year,
      due: isDueMonth(p.year, p.month, today),
      dueFrom: nextMonthFirstIso(p.year, p.month),
      report: existing ? formatSelfReport(existing) : null,
    });
  }

  return mobileJson(200, {
    reminderSchedule: { enabled: false, days: [1, 8, 15], hour: 19 },
    periods,
    people: [
      {
        participantId: device.participantUid,
        displayName: device.participantDisplayName,
        isSelf: true,
        pioneerStatus: "none",
        isContinuousAuxiliary: false,
        reports: periodEntries,
      },
    ],
  });
}

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "PUT",
    routePath: "/clm-mobile/v1/reports",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  const payload = parseJsonObject(request.body);
  if (!payload) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const today = new Date().toISOString().slice(0, 10);
  const month = typeof payload.month === "number" ? payload.month : 0;
  const year = typeof payload.year === "number" ? payload.year : 0;
  if (
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12 ||
    !Number.isInteger(year) ||
    year < 2000
  ) {
    return mobileError(400, "invalid_request", "Provide valid month and year.");
  }
  if (!isOpenReportMonth(year, month, today)) {
    return mobileError(
      409,
      "report_month_closed",
      "Only last month and the current month can be submitted from the app.",
    );
  }

  const sharedInMinistry = payload.sharedInMinistry === true;
  const auxiliaryPioneer = payload.auxiliaryPioneer === true;
  const bibleStudiesRaw = typeof payload.bibleStudies === "number" ? payload.bibleStudies : 0;
  if (
    !Number.isInteger(bibleStudiesRaw) ||
    bibleStudiesRaw < 0 ||
    bibleStudiesRaw > MAX_BIBLE_STUDIES
  ) {
    return mobileError(400, "invalid_request", "Bible studies must be a whole number.");
  }

  const hoursOpt = hoursToTenths(payload.hours);
  if (!hoursOpt.ok) {
    return mobileError(400, "invalid_request", "Hours must be between 0 and 744.");
  }
  if (!sharedInMinistry && (bibleStudiesRaw > 0 || hoursOpt.value !== null || auxiliaryPioneer)) {
    return mobileError(
      400,
      "report_needs_ministry",
      "Tick Shared in the ministry before entering Bible studies, auxiliary pioneer, or hours.",
    );
  }
  if (hoursOpt.value !== null && !auxiliaryPioneer) {
    return mobileError(
      400,
      "hours_not_reported",
      "Hours are only reported for auxiliary or regular pioneers.",
    );
  }

  const rawRemarks = typeof payload.remarks === "string" ? payload.remarks.trim() : "";
  if (rawRemarks.length > MAX_REMARKS_CHARS) {
    return mobileError(400, "invalid_request", "Remarks are too long.");
  }
  const remarks = rawRemarks !== "" ? rawRemarks : null;

  const reportKey = buildReportKey(device.participantUid, year, month);
  const existingRows = await db.system.service_reports.list({
    where: { reportKey },
    limit: 1,
  });
  const existing = existingRows[0];
  if (existing && existing.locked) {
    return mobileError(
      409,
      "report_locked",
      "This report has already been recorded by the congregation.",
    );
  }

  // Optional creditHours: omitted preserves existing value; null/""/0 clears it.
  let creditHoursTenths: number | null = existing ? existing.creditHoursTenths : null;
  if (Object.hasOwn(payload, "creditHours")) {
    const creditOpt = hoursToTenths(payload.creditHours);
    if (!creditOpt.ok) {
      return mobileError(400, "invalid_request", "Credit hours must be between 0 and 744.");
    }
    creditHoursTenths = creditOpt.value;
  }

  const nowIso = new Date().toISOString();
  const saved = existing
    ? await db.system.service_reports.update(existing.id, {
        sharedInMinistry,
        bibleStudies: bibleStudiesRaw,
        auxiliaryPioneer,
        hoursTenths: hoursOpt.value,
        creditHoursTenths,
        remarks,
        submittedBy: "self",
        submittedByParticipantId: device.participantRowId,
        updatedAt: nowIso,
      })
    : await db.system.service_reports.create({
        reportKey,
        participantId: device.participantRowId,
        participantUid: device.participantUid,
        month,
        year,
        sharedInMinistry,
        bibleStudies: bibleStudiesRaw,
        auxiliaryPioneer,
        hoursTenths: hoursOpt.value,
        creditHoursTenths,
        remarks,
        submittedBy: "self",
        submittedByParticipantId: device.participantRowId,
        locked: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      });

  return mobileJson(200, {
    month,
    year,
    participantId: device.participantUid,
    report: formatSelfReport(saved),
  });
}

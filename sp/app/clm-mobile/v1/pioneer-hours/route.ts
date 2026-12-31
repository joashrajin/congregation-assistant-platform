import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileJson, readQueryParam, requireMobileAuth } from "../../../../lib/mobile-http";
import {
  PIONEER_CREDIT_KINDS,
  PIONEER_MAX_MINUTES,
  PIONEER_MONTH_CREDIT_LIMIT_HOURS,
  PIONEER_MONTH_GOAL_HOURS,
  PIONEER_NOTE_MAX_LENGTH,
  PIONEER_YEAR_GOAL_HOURS,
  computePioneerTotals,
  serviceYearBounds,
  serviceYearForDate,
} from "../../../../lib/mobile-pioneers";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/pioneer-hours",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const query = auth.query!;
  const todayIso = new Date().toISOString().slice(0, 10);
  const rawYear = readQueryParam(query, "serviceYear");
  const parsedYear = rawYear !== "" ? Number.parseInt(rawYear, 10) : serviceYearForDate(todayIso);
  const serviceYear =
    !Number.isNaN(parsedYear) && parsedYear >= 2020 && parsedYear <= 2100
      ? parsedYear
      : serviceYearForDate(todayIso);
  const bounds = serviceYearBounds(serviceYear);

  const [entriesRaw, goalsRaw] = await Promise.all([
    db.system.pioneer_hour_entries.list({
      where: { participantId: device.participantRowId },
      limit: 1000,
    }),
    db.system.pioneer_hour_goals.list({
      where: { participantId: device.participantRowId },
      limit: 60,
    }),
  ]);

  const entries = entriesRaw.filter(
    (row) => row.entryDate >= bounds.from && row.entryDate <= bounds.to,
  );
  const totals = computePioneerTotals(entries);

  const goals: Record<string, number> = {};
  for (let i = 0; i < goalsRaw.length; i += 1) {
    const g = goalsRaw[i];
    if (!g) continue;
    goals[g.period] = g.goalHours;
  }

  return mobileJson(200, {
    contractVersion: 1,
    today: todayIso,
    serviceYear,
    limits: {
      maxMinutes: PIONEER_MAX_MINUTES,
      noteMaxLength: PIONEER_NOTE_MAX_LENGTH,
      yearGoalHours: PIONEER_YEAR_GOAL_HOURS,
      monthGoalHours: PIONEER_MONTH_GOAL_HOURS,
      monthCreditLimitHours: PIONEER_MONTH_CREDIT_LIMIT_HOURS,
    },
    creditKinds: PIONEER_CREDIT_KINDS,
    entries: entries.map((e) => ({
      date: e.entryDate,
      minutes: e.minutes,
      creditMinutes: e.creditMinutes,
      creditKind: e.creditKind ?? null,
      note: e.note ?? "",
    })),
    goals,
    totals,
  });
}

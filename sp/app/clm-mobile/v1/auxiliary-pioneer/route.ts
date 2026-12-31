import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../lib/mobile-http";
import {
  AUX_CURRENT_MONTH_LAST_DAY,
  AUX_MAX_PER_MONTH,
  AUX_MONTH_GOAL_HOURS,
  auxiliaryOpenMonths,
  checkAuxiliaryEligibility,
} from "../../../../lib/mobile-pioneers";
import { generateUid } from "../../../../lib/mobile-requests";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/auxiliary-pioneer",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const todayIso = new Date().toISOString().slice(0, 10);

  const [participant, profileRows, apps] = await Promise.all([
    db.system.participants.get(device.participantRowId),
    db.system.pioneer_profiles.list({
      where: { participantId: device.participantRowId },
      limit: 1,
    }),
    db.system.auxiliary_pioneer_applications.list({
      where: { participantId: device.participantRowId },
      limit: 60,
    }),
  ]);
  const active = participant ? participant.active : false;
  const profile = profileRows[0];
  const pioneerStatus = profile ? profile.status : "none";
  const eligibility = checkAuxiliaryEligibility({ active, pioneerStatus });

  const candidateMonths = auxiliaryOpenMonths(todayIso);
  const openMonths: { year: number; month: number }[] = [];
  if (eligibility.eligible) {
    for (let i = 0; i < candidateMonths.length; i += 1) {
      const m = candidateMonths[i];
      if (!m) continue;
      const monthApps = apps.filter((a) => a.year === m.year && a.month === m.month);
      const hasOpenOrApproved = monthApps.some(
        (a) => a.status === "open" || a.status === "approved",
      );
      if (!hasOpenOrApproved && monthApps.length < AUX_MAX_PER_MONTH) {
        openMonths.push(m);
      }
    }
  }

  return mobileJson(200, {
    contractVersion: 1,
    today: todayIso,
    eligible: eligibility.eligible,
    reason: eligibility.reason,
    limits: {
      currentMonthLastDay: AUX_CURRENT_MONTH_LAST_DAY,
      maxPerMonth: AUX_MAX_PER_MONTH,
      monthGoalHours: AUX_MONTH_GOAL_HOURS,
    },
    openMonths,
    applications: apps.map((a) => ({
      id: a.applicationUid,
      year: a.year,
      month: a.month,
      continuous: a.continuous,
      status: a.status,
      decidedAt: a.decidedAt ?? null,
    })),
  });
}

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/auxiliary-pioneer",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }
  const year = typeof body.year === "number" ? Math.floor(body.year) : 0;
  const month = typeof body.month === "number" ? Math.floor(body.month) : 0;
  const continuous = body.continuous === true;
  const declared = body.declared === true;
  if (!declared) {
    return mobileError(400, "invalid_request", "Declaration must be accepted.");
  }
  const todayIso = new Date().toISOString().slice(0, 10);
  const openMonths = auxiliaryOpenMonths(todayIso);
  const allowedMonth = openMonths.some((m) => m.year === year && m.month === month);
  if (!allowedMonth) {
    return mobileError(400, "invalid_request", "Selected month is not open for application.");
  }

  const device = auth.device!;
  const [participant, profileRows] = await Promise.all([
    db.system.participants.get(device.participantRowId),
    db.system.pioneer_profiles.list({
      where: { participantId: device.participantRowId },
      limit: 1,
    }),
  ]);
  const profile = profileRows[0];
  const eligibility = checkAuxiliaryEligibility({
    active: participant ? participant.active : false,
    pioneerStatus: profile ? profile.status : "none",
  });
  if (!eligibility.eligible) {
    return mobileError(409, "auxiliary_pioneer_not_eligible", "Not eligible to apply.");
  }

  const existingApps = await db.system.auxiliary_pioneer_applications.list({
    where: { participantId: device.participantRowId, year, month },
    limit: 10,
  });
  const activeExisting = existingApps.find(
    (a) => a.status === "open" || a.status === "approved",
  );
  if (activeExisting) {
    return mobileJson(200, {
      id: activeExisting.applicationUid,
      year,
      month,
      continuous: activeExisting.continuous,
      status: activeExisting.status,
    });
  }
  if (existingApps.length >= AUX_MAX_PER_MONTH) {
    return mobileError(
      409,
      "auxiliary_pioneer_too_many",
      "Maximum applications reached for this month.",
    );
  }

  const applicationUid = generateUid("aux");
  await db.system.auxiliary_pioneer_applications.create({
    applicationUid,
    participantId: device.participantRowId,
    year,
    month,
    continuous,
    declared: true,
    status: "open",
  });

  return mobileJson(201, {
    id: applicationUid,
    year,
    month,
    continuous,
    status: "open",
  });
}

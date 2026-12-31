import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../../lib/mobile-http";
import { buildPioneerGoalKey, isValidPeriod } from "../../../../../../lib/mobile-pioneers";

export const access = "anyone";

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const period = (request.params.period ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "PUT",
    routePath: `/clm-mobile/v1/pioneer-hours/goal/${period}`,
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  if (!isValidPeriod(period)) {
    return mobileError(400, "invalid_request", "Valid YYYY-MM period is required.");
  }
  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }
  const goalHours = typeof body.goalHours === "number" ? Math.floor(body.goalHours) : -1;
  if (goalHours < 1 || goalHours > 200) {
    return mobileError(400, "invalid_request", "goalHours must be between 1 and 200.");
  }
  const device = auth.device!;
  const goalKey = buildPioneerGoalKey(device.participantUid, period);
  const existingRows = await db.system.pioneer_hour_goals.list({
    where: { goalKey },
    limit: 1,
  });
  const existing = existingRows[0];
  if (existing) {
    await db.system.pioneer_hour_goals.update(existing.id, {
      goalHours,
      updatedAt: new Date().toISOString(),
    });
  } else {
    await db.system.pioneer_hour_goals.create({
      goalKey,
      participantId: device.participantRowId,
      period,
      goalHours,
      updatedAt: new Date().toISOString(),
    });
  }
  return mobileJson(200, { period, goalHours });
}

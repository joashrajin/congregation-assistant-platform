import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../lib/mobile-http";
import { isValidIsoDate } from "../../../../lib/mobile-pioneers";
import { generateUid, parseStringListJson } from "../../../../lib/mobile-requests";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/away-dates",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const rows = await db.system.away_dates.list({
    where: { participantId: device.participantRowId },
    limit: 100,
  });
  return mobileJson(200, {
    awayDates: rows.map((row) => ({
      key: row.awayKey,
      start: row.startDate,
      end: row.endDate,
      days: parseStringListJson(row.daysJson),
      note: row.note,
    })),
  });
}

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/away-dates",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }
  const startDate = typeof body.start === "string" ? body.start.trim() : "";
  const endDateRaw = typeof body.end === "string" ? body.end.trim() : startDate;
  if (!isValidIsoDate(startDate) || !isValidIsoDate(endDateRaw) || endDateRaw < startDate) {
    return mobileError(
      400,
      "invalid_request",
      "Valid start and end dates (YYYY-MM-DD) are required.",
    );
  }
  const daysRaw = body.days;
  const days: string[] = [];
  if (Array.isArray(daysRaw)) {
    const items = daysRaw as unknown[];
    for (let i = 0; i < items.length; i += 1) {
      const entry = items[i];
      if (typeof entry === "string" && entry.trim() !== "") {
        days.push(entry.trim().slice(0, 16));
      }
    }
  }
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 240) : "";
  const device = auth.device!;
  const awayKey = generateUid("away");
  await db.system.away_dates.create({
    awayKey,
    participantId: device.participantRowId,
    startDate,
    endDate: endDateRaw,
    daysJson: JSON.stringify(days),
    note,
  });

  return mobileJson(201, {
    key: awayKey,
    start: startDate,
    end: endDateRaw,
    days,
    note,
  });
}

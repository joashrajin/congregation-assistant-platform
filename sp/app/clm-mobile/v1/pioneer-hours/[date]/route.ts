import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";
import {
  PIONEER_MAX_MINUTES,
  PIONEER_NOTE_MAX_LENGTH,
  buildPioneerEntryKey,
  isValidCreditKind,
  isValidIsoDate,
} from "../../../../../lib/mobile-pioneers";

export const access = "anyone";

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const dateParam = (request.params.date ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "PUT",
    routePath: `/clm-mobile/v1/pioneer-hours/${dateParam}`,
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  if (!isValidIsoDate(dateParam)) {
    return mobileError(400, "invalid_request", "Valid YYYY-MM-DD date is required.");
  }
  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }
  const minutesRaw = typeof body.minutes === "number" ? Math.floor(body.minutes) : 0;
  const creditRaw = typeof body.creditMinutes === "number" ? Math.floor(body.creditMinutes) : 0;
  if (
    minutesRaw < 0 ||
    minutesRaw > PIONEER_MAX_MINUTES ||
    creditRaw < 0 ||
    creditRaw > PIONEER_MAX_MINUTES
  ) {
    return mobileError(400, "invalid_request", "Minutes must be between 0 and 1440.");
  }
  const creditKindRaw = typeof body.creditKind === "string" ? body.creditKind.trim() : "";
  if (creditKindRaw !== "" && !isValidCreditKind(creditKindRaw)) {
    return mobileError(400, "invalid_request", "Unsupported creditKind.");
  }
  const noteRaw = typeof body.note === "string" ? body.note.trim() : "";
  const note = noteRaw.slice(0, PIONEER_NOTE_MAX_LENGTH);
  const device = auth.device!;
  const entryKey = buildPioneerEntryKey(device.participantUid, dateParam);

  const existingRows = await db.system.pioneer_hour_entries.list({
    where: { entryKey },
    limit: 1,
  });
  const existing = existingRows[0];
  if (existing) {
    await db.system.pioneer_hour_entries.update(existing.id, {
      minutes: minutesRaw,
      creditMinutes: creditRaw,
      creditKind: creditKindRaw !== "" ? creditKindRaw : undefined,
      note: note !== "" ? note : undefined,
      updatedAt: new Date().toISOString(),
    });
  } else {
    await db.system.pioneer_hour_entries.create({
      entryKey,
      participantId: device.participantRowId,
      entryDate: dateParam,
      minutes: minutesRaw,
      creditMinutes: creditRaw,
      creditKind: creditKindRaw !== "" ? creditKindRaw : undefined,
      note: note !== "" ? note : undefined,
      updatedAt: new Date().toISOString(),
    });
  }

  return mobileJson(200, {
    date: dateParam,
    minutes: minutesRaw,
    creditMinutes: creditRaw,
    creditKind: creditKindRaw !== "" ? creditKindRaw : null,
    note,
  });
}

export async function DELETE(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const dateParam = (request.params.date ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "DELETE",
    routePath: `/clm-mobile/v1/pioneer-hours/${dateParam}`,
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  if (!isValidIsoDate(dateParam)) {
    return mobileError(400, "invalid_request", "Valid YYYY-MM-DD date is required.");
  }
  const device = auth.device!;
  const entryKey = buildPioneerEntryKey(device.participantUid, dateParam);
  const existingRows = await db.system.pioneer_hour_entries.list({
    where: { entryKey },
    limit: 1,
  });
  const existing = existingRows[0];
  if (existing) {
    await db.system.pioneer_hour_entries.purge(existing.id);
  }
  return mobileJson(200, { deleted: true, date: dateParam });
}

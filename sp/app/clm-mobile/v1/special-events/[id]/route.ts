import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { isValidIsoDate } from "../../../../../lib/mobile-auth";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";
import {
  formatFullSpecialEvent,
  isValidSpecialEventType,
  parseSpecialEventType,
} from "../../../../../lib/mobile-special-events";

export const access = "anyone";

const LABEL_MAX_CHARS = 190;
const NOTES_MAX_CHARS = 2000;
const CO_NAME_MAX_CHARS = 190;
const TALK_TITLE_MAX_CHARS = 500;
const CLOSING_SONG_MAX = 999;

function readOptionalText(
  payload: Record<string, unknown>,
  key: string,
  maxChars: number,
  fallback: string | null,
): { ok: boolean; value: string | null } {
  if (!Object.hasOwn(payload, key)) {
    return { ok: true, value: fallback };
  }
  const raw = payload[key];
  if (raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, value: fallback };
  }
  const trimmed = raw.trim();
  if (trimmed.length > maxChars) {
    return { ok: false, value: fallback };
  }
  return { ok: true, value: trimmed === "" ? null : trimmed };
}

function readOptionalSong(
  payload: Record<string, unknown>,
  key: string,
  fallback: number | null,
): { ok: boolean; value: number | null } {
  if (!Object.hasOwn(payload, key)) {
    return { ok: true, value: fallback };
  }
  const raw = payload[key];
  if (raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > CLOSING_SONG_MAX) {
    return { ok: false, value: fallback };
  }
  return { ok: true, value: raw };
}

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const eventUid = (request.params.id ?? "").trim();
  if (eventUid === "" || eventUid.length > 64) {
    return mobileError(400, "invalid_request", "Invalid special event ID.");
  }

  const auth = await requireMobileAuth(request, db, {
    method: "PUT",
    routePath: `/clm-mobile/v1/special-events/${eventUid}`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (device.mode !== "admin" || device.participantRoleKind !== "coordinator") {
    return mobileError(
      403,
      "special_events_forbidden",
      "Only a Coordinator administrator device can manage special events.",
    );
  }

  const payload = parseJsonObject(request.body);
  if (!payload) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const rows = await db.system.special_events.list({ where: { eventUid }, limit: 1 });
  const existing = rows[0];
  if (!existing) {
    return mobileError(404, "not_found", "Special event not found.");
  }

  let nextType = existing.eventType;
  if (typeof payload.type === "string") {
    const rawType = payload.type.trim();
    if (!isValidSpecialEventType(rawType)) {
      return mobileError(400, "invalid_request", "Choose a valid special event type.");
    }
    nextType = parseSpecialEventType(rawType);
  }

  const nextLabel =
    typeof payload.label === "string" ? payload.label.trim() : existing.label;
  if (nextLabel === "" || nextLabel.length > LABEL_MAX_CHARS) {
    return mobileError(400, "invalid_request", "Enter an event label (1 to 190 characters).");
  }

  const nextStart =
    typeof payload.startDate === "string" ? payload.startDate.trim() : existing.startDate;
  const nextEnd =
    typeof payload.endDate === "string" ? payload.endDate.trim() : existing.endDate;
  if (!isValidIsoDate(nextStart) || !isValidIsoDate(nextEnd) || nextStart > nextEnd) {
    return mobileError(
      400,
      "invalid_request",
      "startDate and endDate must be valid YYYY-MM-DD dates with startDate <= endDate.",
    );
  }

  const notesOpt = readOptionalText(payload, "notes", NOTES_MAX_CHARS, existing.notes);
  const coNameOpt = readOptionalText(
    payload,
    "circuitOverseerName",
    CO_NAME_MAX_CHARS,
    existing.circuitOverseerName,
  );
  const serviceTalkOpt = readOptionalText(
    payload,
    "serviceTalkTitle",
    TALK_TITLE_MAX_CHARS,
    existing.serviceTalkTitle,
  );
  const closingSongOpt = readOptionalSong(payload, "closingSongNumber", existing.closingSongNumber);
  const publicTalkOpt = readOptionalText(
    payload,
    "publicTalkTitle",
    TALK_TITLE_MAX_CHARS,
    existing.publicTalkTitle,
  );
  const concludingTalkOpt = readOptionalText(
    payload,
    "concludingTalkTitle",
    TALK_TITLE_MAX_CHARS,
    existing.concludingTalkTitle,
  );
  const weekendSongOpt = readOptionalSong(
    payload,
    "weekendClosingSongNumber",
    existing.weekendClosingSongNumber,
  );

  if (
    !notesOpt.ok ||
    !coNameOpt.ok ||
    !serviceTalkOpt.ok ||
    !closingSongOpt.ok ||
    !publicTalkOpt.ok ||
    !concludingTalkOpt.ok ||
    !weekendSongOpt.ok
  ) {
    return mobileError(400, "invalid_request", "One or more special event fields are invalid.");
  }

  const nextCancelsMidweek =
    nextType === "circuit-visit"
      ? false
      : typeof payload.cancelsMidweek === "boolean"
        ? payload.cancelsMidweek
        : existing.cancelsMidweek;
  const nextCancelsWeekend =
    nextType === "circuit-visit"
      ? false
      : typeof payload.cancelsWeekend === "boolean"
        ? payload.cancelsWeekend
        : existing.cancelsWeekend;

  if (nextType === "circuit-visit") {
    const startMs = new Date(`${nextStart}T00:00:00Z`).getTime();
    const endMs = new Date(`${nextEnd}T00:00:00Z`).getTime();
    if (Math.round((endMs - startMs) / (24 * 60 * 60 * 1000)) > 6) {
      return mobileError(
        409,
        "circuit_visit_week_span",
        "A circuit visit must fall within a single meeting week.",
      );
    }
    const overlapping = await db.system.special_events.list({
      where: {
        eventType: "circuit-visit",
        startDate: { lte: nextEnd },
        endDate: { gte: nextStart },
      },
      limit: 5,
    });
    for (let i = 0; i < overlapping.length; i += 1) {
      const other = overlapping[i];
      if (other && other.eventUid !== existing.eventUid) {
        return mobileError(
          409,
          "circuit_visit_week_conflict",
          "Another circuit visit is already scheduled for those dates.",
        );
      }
    }
  }

  const isCoVisit = nextType === "circuit-visit";
  const nowIso = new Date().toISOString();
  const updated = await db.system.special_events.update(existing.id, {
    eventType: nextType,
    label: nextLabel,
    startDate: nextStart,
    endDate: nextEnd,
    notes: notesOpt.value,
    circuitOverseerName: isCoVisit ? coNameOpt.value : null,
    serviceTalkTitle: isCoVisit ? serviceTalkOpt.value : null,
    closingSongNumber: isCoVisit ? closingSongOpt.value : null,
    publicTalkTitle: isCoVisit ? publicTalkOpt.value : null,
    concludingTalkTitle: isCoVisit ? concludingTalkOpt.value : null,
    weekendClosingSongNumber: isCoVisit ? weekendSongOpt.value : null,
    cancelsMidweek: nextCancelsMidweek,
    cancelsWeekend: nextCancelsWeekend,
    updatedAt: nowIso,
  });

  return mobileJson(200, formatFullSpecialEvent(updated));
}

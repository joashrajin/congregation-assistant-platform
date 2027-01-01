import type { Db } from "spacepress/server";
import { formatMobileDateTime } from "./mobile-auth";
import { addDaysIso } from "./mobile-hall-duties";

export type SpecialEventType =
  "assembly" | "convention" | "circuit-visit" | "memorial" | "branch-visit" | "other";

export const DEFAULT_CANCELLING_EVENT_TYPES: SpecialEventType[] = ["assembly", "convention"];
export const SPECIAL_EVENT_OVERVIEW_DAYS = 180;
export const SPECIAL_EVENT_OVERVIEW_MAX = 24;
export const SPECIAL_EVENT_SCHEDULE_MAX = 60;
export const SPECIAL_EVENT_MAX_COUNT = 200;

export const LABEL_MAX_CHARS = 190;
export const NOTES_MAX_CHARS = 2000;
export const CO_NAME_MAX_CHARS = 190;
export const TALK_TITLE_MAX_CHARS = 500;
export const CLOSING_SONG_MAX = 999;
export const CIRCUIT_VISIT_MAX_SPAN_DAYS = 6;

const DAY_MS = 24 * 60 * 60 * 1000;

export function canManageSpecialEvents(mode: string, roleKind: string): boolean {
  return mode === "admin" && roleKind === "coordinator";
}

export interface SpecialEventOptionalFields {
  notes: string | null;
  circuitOverseerName: string | null;
  serviceTalkTitle: string | null;
  closingSongNumber: number | null;
  publicTalkTitle: string | null;
  concludingTalkTitle: string | null;
  weekendClosingSongNumber: number | null;
}

export type ParseSpecialEventOptionalFieldsResult =
  { ok: true; fields: SpecialEventOptionalFields } | { ok: false; fields: null };

export function readOptionalText(
  payload: Record<string, unknown>,
  key: string,
  maxChars: number,
  fallback: string | null = null,
): { ok: boolean; value: string | null } {
  if (!Object.hasOwn(payload, key) || payload[key] === undefined) {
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

export function readOptionalSong(
  payload: Record<string, unknown>,
  key: string,
  fallback: number | null = null,
): { ok: boolean; value: number | null } {
  if (!Object.hasOwn(payload, key) || payload[key] === undefined) {
    return { ok: true, value: fallback };
  }
  const raw = payload[key];
  if (raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw !== "number") {
    return { ok: false, value: fallback };
  }
  if (!Number.isInteger(raw) || raw < 1 || raw > CLOSING_SONG_MAX) {
    return { ok: false, value: fallback };
  }
  return { ok: true, value: raw };
}

export function parseSpecialEventOptionalFields(
  payload: Record<string, unknown>,
  fallbacks?: SpecialEventOptionalFields,
): ParseSpecialEventOptionalFieldsResult {
  const notesOpt = readOptionalText(
    payload,
    "notes",
    NOTES_MAX_CHARS,
    fallbacks ? fallbacks.notes : null,
  );
  const coNameOpt = readOptionalText(
    payload,
    "circuitOverseerName",
    CO_NAME_MAX_CHARS,
    fallbacks ? fallbacks.circuitOverseerName : null,
  );
  const serviceTalkOpt = readOptionalText(
    payload,
    "serviceTalkTitle",
    TALK_TITLE_MAX_CHARS,
    fallbacks ? fallbacks.serviceTalkTitle : null,
  );
  const closingSongOpt = readOptionalSong(
    payload,
    "closingSongNumber",
    fallbacks ? fallbacks.closingSongNumber : null,
  );
  const publicTalkOpt = readOptionalText(
    payload,
    "publicTalkTitle",
    TALK_TITLE_MAX_CHARS,
    fallbacks ? fallbacks.publicTalkTitle : null,
  );
  const concludingTalkOpt = readOptionalText(
    payload,
    "concludingTalkTitle",
    TALK_TITLE_MAX_CHARS,
    fallbacks ? fallbacks.concludingTalkTitle : null,
  );
  const weekendSongOpt = readOptionalSong(
    payload,
    "weekendClosingSongNumber",
    fallbacks ? fallbacks.weekendClosingSongNumber : null,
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
    return { ok: false, fields: null };
  }

  return {
    ok: true,
    fields: {
      notes: notesOpt.value,
      circuitOverseerName: coNameOpt.value,
      serviceTalkTitle: serviceTalkOpt.value,
      closingSongNumber: closingSongOpt.value,
      publicTalkTitle: publicTalkOpt.value,
      concludingTalkTitle: concludingTalkOpt.value,
      weekendClosingSongNumber: weekendSongOpt.value,
    },
  };
}

export function normalizeSpecialEventCancellations(
  eventType: SpecialEventType,
  payload: Record<string, unknown>,
  fallbacks?: { cancelsMidweek: boolean; cancelsWeekend: boolean },
): { cancelsMidweek: boolean; cancelsWeekend: boolean } {
  if (eventType === "circuit-visit") {
    return { cancelsMidweek: false, cancelsWeekend: false };
  }
  const defaultCancel = eventType === "assembly" || eventType === "convention";
  const fallbackMidweek = fallbacks ? fallbacks.cancelsMidweek : defaultCancel;
  const fallbackWeekend = fallbacks ? fallbacks.cancelsWeekend : defaultCancel;
  return {
    cancelsMidweek:
      typeof payload.cancelsMidweek === "boolean" ? payload.cancelsMidweek : fallbackMidweek,
    cancelsWeekend:
      typeof payload.cancelsWeekend === "boolean" ? payload.cancelsWeekend : fallbackWeekend,
  };
}

export function isCircuitVisitSpanValid(startDate: string, endDate: string): boolean {
  const startMs = new Date(`${startDate}T00:00:00Z`).getTime();
  const endMs = new Date(`${endDate}T00:00:00Z`).getTime();
  return Math.round((endMs - startMs) / DAY_MS) <= CIRCUIT_VISIT_MAX_SPAN_DAYS;
}

export type CircuitVisitConflictResult =
  | { ok: true }
  | { ok: false; code: "circuit_visit_week_span" | "circuit_visit_week_conflict"; message: string };

export async function checkCircuitVisitConflict(
  db: Db,
  eventType: SpecialEventType,
  startDate: string,
  endDate: string,
  excludeEventUid?: string,
): Promise<CircuitVisitConflictResult> {
  if (eventType !== "circuit-visit") {
    return { ok: true };
  }
  if (!isCircuitVisitSpanValid(startDate, endDate)) {
    return {
      ok: false,
      code: "circuit_visit_week_span",
      message: "A circuit visit must fall within a single meeting week.",
    };
  }
  const overlapping = await db.system.special_events.list({
    where: {
      eventType: "circuit-visit",
      startDate: { lte: endDate },
      endDate: { gte: startDate },
    },
    limit: excludeEventUid ? 5 : 1,
  });
  for (let i = 0; i < overlapping.length; i += 1) {
    const other = overlapping[i];
    if (other && (!excludeEventUid || other.eventUid !== excludeEventUid)) {
      return {
        ok: false,
        code: "circuit_visit_week_conflict",
        message: "Another circuit visit is already scheduled for those dates.",
      };
    }
  }
  return { ok: true };
}

export interface SpecialEventWritePayload {
  eventType: SpecialEventType;
  label: string;
  startDate: string;
  endDate: string;
  notes: string | null;
  circuitOverseerName: string | null;
  serviceTalkTitle: string | null;
  closingSongNumber: number | null;
  publicTalkTitle: string | null;
  concludingTalkTitle: string | null;
  weekendClosingSongNumber: number | null;
  cancelsMidweek: boolean;
  cancelsWeekend: boolean;
  updatedAt: string;
}

export interface BuildSpecialEventWritePayloadInput {
  eventType: SpecialEventType;
  label: string;
  startDate: string;
  endDate: string;
  optionalFields: SpecialEventOptionalFields;
  cancelsMidweek: boolean;
  cancelsWeekend: boolean;
  updatedAt: string;
}

export function buildSpecialEventWritePayload(
  input: BuildSpecialEventWritePayloadInput,
): SpecialEventWritePayload {
  const isCoVisit = input.eventType === "circuit-visit";
  return {
    eventType: input.eventType,
    label: input.label,
    startDate: input.startDate,
    endDate: input.endDate,
    notes: input.optionalFields.notes,
    circuitOverseerName: isCoVisit ? input.optionalFields.circuitOverseerName : null,
    serviceTalkTitle: isCoVisit ? input.optionalFields.serviceTalkTitle : null,
    closingSongNumber: isCoVisit ? input.optionalFields.closingSongNumber : null,
    publicTalkTitle: isCoVisit ? input.optionalFields.publicTalkTitle : null,
    concludingTalkTitle: isCoVisit ? input.optionalFields.concludingTalkTitle : null,
    weekendClosingSongNumber: isCoVisit ? input.optionalFields.weekendClosingSongNumber : null,
    cancelsMidweek: isCoVisit ? false : input.cancelsMidweek,
    cancelsWeekend: isCoVisit ? false : input.cancelsWeekend,
    updatedAt: input.updatedAt,
  };
}

export interface SpecialEventRowLike {
  eventUid: string;
  eventType: SpecialEventType;
  label: string;
  startDate: string;
  endDate: string;
  notes: string | null;
  circuitOverseerName: string | null;
  serviceTalkTitle: string | null;
  closingSongNumber: number | null;
  publicTalkTitle: string | null;
  concludingTalkTitle: string | null;
  weekendClosingSongNumber: number | null;
  cancelsMidweek: boolean;
  cancelsWeekend: boolean;
  createdAt: string;
  updatedAt: string;
}

export function isValidSpecialEventType(raw: string): boolean {
  return (
    raw === "assembly" ||
    raw === "convention" ||
    raw === "circuit-visit" ||
    raw === "memorial" ||
    raw === "branch-visit" ||
    raw === "other"
  );
}

export function parseSpecialEventType(raw: string): SpecialEventType {
  if (raw === "assembly") return "assembly";
  if (raw === "convention") return "convention";
  if (raw === "circuit-visit") return "circuit-visit";
  if (raw === "memorial") return "memorial";
  if (raw === "branch-visit") return "branch-visit";
  return "other";
}

export function eventTypeLabel(eventType: SpecialEventType): string {
  if (eventType === "assembly") return "Assembly";
  if (eventType === "convention") return "Convention";
  if (eventType === "circuit-visit") return "Circuit Overseer visit";
  if (eventType === "memorial") return "Memorial";
  if (eventType === "branch-visit") return "Special branch visit streaming";
  return "Special event";
}

export interface PublicSpecialEvent {
  id: string;
  type: SpecialEventType;
  label: string;
  startDate: string;
  endDate: string;
  cancelsMidweek: boolean;
  cancelsWeekend: boolean;
}

export function formatPublicSpecialEvent(row: SpecialEventRowLike): PublicSpecialEvent {
  return {
    id: row.eventUid,
    type: row.eventType,
    label: row.label,
    startDate: row.startDate,
    endDate: row.endDate,
    cancelsMidweek: row.eventType === "circuit-visit" ? false : row.cancelsMidweek,
    cancelsWeekend: row.eventType === "circuit-visit" ? false : row.cancelsWeekend,
  };
}

export function formatFullSpecialEvent(row: SpecialEventRowLike) {
  const createdStr =
    row.createdAt.length === 19 ? row.createdAt : formatMobileDateTime(new Date(row.createdAt));
  const updatedStr =
    row.updatedAt !== "" && row.updatedAt !== row.createdAt
      ? row.updatedAt.length === 19
        ? row.updatedAt
        : formatMobileDateTime(new Date(row.updatedAt))
      : null;
  return {
    id: row.eventUid,
    type: row.eventType,
    label: row.label,
    startDate: row.startDate,
    endDate: row.endDate,
    notes: row.notes ?? null,
    circuitOverseerName: row.circuitOverseerName ?? null,
    serviceTalkTitle: row.serviceTalkTitle ?? null,
    closingSongNumber: row.closingSongNumber ?? null,
    publicTalkTitle: row.publicTalkTitle ?? null,
    concludingTalkTitle: row.concludingTalkTitle ?? null,
    weekendClosingSongNumber: row.weekendClosingSongNumber ?? null,
    cancelsMidweek: row.eventType === "circuit-visit" ? false : row.cancelsMidweek,
    cancelsWeekend: row.eventType === "circuit-visit" ? false : row.cancelsWeekend,
    createdAt: createdStr,
    updatedAt: updatedStr,
  };
}

export function filterPublicEventsForRange(
  rows: SpecialEventRowLike[],
  fromDate: string,
  toDate: string,
  maxItems: number,
): PublicSpecialEvent[] {
  const matching: SpecialEventRowLike[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;
    if (row.endDate >= fromDate && row.startDate <= toDate) {
      matching.push(row);
    }
  }
  matching.sort((a: SpecialEventRowLike, b: SpecialEventRowLike): number => {
    if (a.startDate < b.startDate) return -1;
    if (a.startDate > b.startDate) return 1;
    if (a.endDate < b.endDate) return -1;
    if (a.endDate > b.endDate) return 1;
    if (a.eventUid < b.eventUid) return -1;
    if (a.eventUid > b.eventUid) return 1;
    return 0;
  });
  const out: PublicSpecialEvent[] = [];
  for (let i = 0; i < matching.length && i < maxItems; i += 1) {
    const row = matching[i];
    if (row) out.push(formatPublicSpecialEvent(row));
  }
  return out;
}

export function filterOverviewEvents(
  rows: SpecialEventRowLike[],
  todayIso: string,
): PublicSpecialEvent[] {
  const endDate = addDaysIso(todayIso, SPECIAL_EVENT_OVERVIEW_DAYS);
  return filterPublicEventsForRange(rows, todayIso, endDate, SPECIAL_EVENT_OVERVIEW_MAX);
}

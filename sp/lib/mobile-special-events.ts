import { formatMobileDateTime } from "./mobile-auth";
import { addDaysIso } from "./mobile-hall-duties";

export type SpecialEventType =
  "assembly" | "convention" | "circuit-visit" | "memorial" | "branch-visit" | "other";

export const SPECIAL_EVENT_TYPES: SpecialEventType[] = [
  "assembly",
  "convention",
  "circuit-visit",
  "memorial",
  "branch-visit",
  "other",
];

export const DEFAULT_CANCELLING_EVENT_TYPES: SpecialEventType[] = ["assembly", "convention"];
export const SPECIAL_EVENT_OVERVIEW_DAYS = 180;
export const SPECIAL_EVENT_OVERVIEW_MAX = 24;
export const SPECIAL_EVENT_SCHEDULE_MAX = 60;
export const SPECIAL_EVENT_MAX_COUNT = 200;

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

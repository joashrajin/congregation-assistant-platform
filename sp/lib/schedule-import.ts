import { createHash } from "node:crypto";
import { addDaysIso } from "./mobile-hall-duties";

export const MAX_IMPORT_WEEKS = 52;
export const MAX_IMPORT_PARTS_PER_WEEK = 30;
export const MAX_IMPORT_JSON_CHARS = 256000;

export type ScheduleSection = "treasures" | "ministry" | "living" | "weekend";

export interface NormalizedImportPart {
  partUid: string;
  section: ScheduleSection;
  partNumber: number;
  title: string;
  duration: number | null;
  partType: string;
  requiresAssistant: boolean;
}

export interface NormalizedImportWeek {
  weekUid: string;
  weekDate: string;
  meetingDate: string;
  weekendDate: string;
  scheduleMonth: string;
  bibleReading: string | null;
  parts: NormalizedImportPart[];
}

export interface ParsedScheduleImport {
  weeks: NormalizedImportWeek[];
  totalParts: number;
}

export type ParseScheduleResult =
  { ok: true; data: ParsedScheduleImport } | { ok: false; error: string };

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SCHEDULE_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isStrictIsoDate(raw: string): boolean {
  if (!ISO_DATE_RE.test(raw)) return false;
  const ms = Date.parse(`${raw}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === raw;
}

export function buildScheduleWeekUid(meetingDate: string): string {
  const digest = createHash("sha256").update(`clm-week-v1:${meetingDate}`).digest("hex") as string;
  return `wk_${digest.slice(0, 20)}`;
}

export function buildSchedulePartUid(
  weekUid: string,
  section: ScheduleSection,
  partNumber: number,
): string {
  const digest = createHash("sha256")
    .update(`clm-part-v1:${weekUid}:${section}:${String(partNumber)}`)
    .digest("hex") as string;
  return `pt_${digest.slice(0, 20)}`;
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function parseSection(raw: unknown): ScheduleSection | null {
  if (raw === "treasures" || raw === "ministry" || raw === "living" || raw === "weekend") {
    return raw;
  }
  return null;
}

function readOptionalTrimmedString(
  value: unknown,
  maxLen: number,
  label: string,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null || value === "") {
    return { ok: true, value: null };
  }
  if (typeof value !== "string") {
    return { ok: false, error: `${label} must be a string.` };
  }
  const trimmed = value.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (trimmed.length > maxLen) {
    return { ok: false, error: `${label} must be at most ${String(maxLen)} characters.` };
  }
  return { ok: true, value: trimmed };
}

export function parseScheduleImportJson(rawJson: string): ParseScheduleResult {
  const trimmed = rawJson.trim();
  if (trimmed === "") {
    return { ok: false, error: "Paste a schedule JSON payload to preview or import." };
  }
  if (trimmed.length > MAX_IMPORT_JSON_CHARS) {
    return {
      ok: false,
      error: `Schedule JSON exceeds the ${String(MAX_IMPORT_JSON_CHARS)} character limit.`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "Schedule payload is not valid JSON." };
  }

  const parsedObj = asPlainObject(parsed);
  if (!parsedObj) {
    return { ok: false, error: 'Schedule JSON must be an object with a "weeks" array.' };
  }

  const weeksProp = parsedObj.weeks;
  if (!Array.isArray(weeksProp)) {
    return { ok: false, error: 'Schedule JSON must include a "weeks" array.' };
  }
  const rawWeeks = weeksProp as unknown[];
  if (rawWeeks.length === 0) {
    return { ok: false, error: 'Include at least one meeting week in "weeks".' };
  }
  if (rawWeeks.length > MAX_IMPORT_WEEKS) {
    return {
      ok: false,
      error: `Too many weeks (${String(rawWeeks.length)}). Maximum is ${String(MAX_IMPORT_WEEKS)} weeks per import.`,
    };
  }

  const seenMeetingDates: Record<string, boolean> = {};
  const weeks: NormalizedImportWeek[] = [];
  let totalParts = 0;

  for (let i = 0; i < rawWeeks.length; i += 1) {
    const weekCtx = `Week ${String(i + 1)}`;
    const weekObj = asPlainObject(rawWeeks[i]);
    if (!weekObj) {
      return { ok: false, error: `${weekCtx} must be an object.` };
    }

    const weekDateProp = weekObj.weekDate;
    if (typeof weekDateProp !== "string") {
      return { ok: false, error: `${weekCtx}: "weekDate" heading is required.` };
    }
    const weekDate = weekDateProp.trim();
    if (weekDate.length < 2 || weekDate.length > 60) {
      return { ok: false, error: `${weekCtx}: "weekDate" must be 2 to 60 characters.` };
    }

    const meetingDateProp = weekObj.meetingDate;
    if (typeof meetingDateProp !== "string") {
      return { ok: false, error: `${weekCtx}: "meetingDate" (YYYY-MM-DD) is required.` };
    }
    const meetingDate = meetingDateProp.trim();
    if (!isStrictIsoDate(meetingDate)) {
      return {
        ok: false,
        error: `${weekCtx}: "meetingDate" (${meetingDate}) is not a valid ISO date.`,
      };
    }

    const dateKey = `d:${meetingDate}`;
    if (Object.hasOwn(seenMeetingDates, dateKey)) {
      return { ok: false, error: `${weekCtx}: duplicate meetingDate ${meetingDate}.` };
    }
    seenMeetingDates[dateKey] = true;

    const weekendDateProp = weekObj.weekendDate;
    let weekendDate = "";
    if (weekendDateProp === undefined || weekendDateProp === null || weekendDateProp === "") {
      weekendDate = addDaysIso(meetingDate, 3);
    } else if (typeof weekendDateProp === "string") {
      const wd = weekendDateProp.trim();
      if (!isStrictIsoDate(wd)) {
        return { ok: false, error: `${weekCtx}: "weekendDate" (${wd}) is not a valid ISO date.` };
      }
      weekendDate = wd;
    } else {
      return { ok: false, error: `${weekCtx}: "weekendDate" must be a YYYY-MM-DD string.` };
    }

    const scheduleMonthProp = weekObj.scheduleMonth;
    let scheduleMonth = "";
    if (scheduleMonthProp === undefined || scheduleMonthProp === null || scheduleMonthProp === "") {
      scheduleMonth = meetingDate.slice(0, 7);
    } else if (typeof scheduleMonthProp === "string") {
      const sm = scheduleMonthProp.trim();
      if (!SCHEDULE_MONTH_RE.test(sm)) {
        return { ok: false, error: `${weekCtx}: "scheduleMonth" (${sm}) must be YYYY-MM.` };
      }
      scheduleMonth = sm;
    } else {
      return { ok: false, error: `${weekCtx}: "scheduleMonth" must be a YYYY-MM string.` };
    }

    const bibleReadingRes = readOptionalTrimmedString(
      weekObj.bibleReading,
      120,
      `${weekCtx}: "bibleReading"`,
    );
    if (!bibleReadingRes.ok) {
      return { ok: false, error: bibleReadingRes.error ?? `${weekCtx}: invalid "bibleReading".` };
    }
    const bibleReading = bibleReadingRes.value ?? null;

    const partsProp = weekObj.parts;
    if (!Array.isArray(partsProp)) {
      return { ok: false, error: `${weekCtx}: "parts" array is required.` };
    }
    const rawParts = partsProp as unknown[];
    if (rawParts.length > MAX_IMPORT_PARTS_PER_WEEK) {
      return {
        ok: false,
        error: `${weekCtx}: too many parts (${String(rawParts.length)}). Maximum is ${String(MAX_IMPORT_PARTS_PER_WEEK)} parts per week.`,
      };
    }

    const weekUid = buildScheduleWeekUid(meetingDate);
    const seenPartKeys: Record<string, boolean> = {};
    const parts: NormalizedImportPart[] = [];

    for (let j = 0; j < rawParts.length; j += 1) {
      const partCtx = `${weekCtx}, part ${String(j + 1)}`;
      const partObj = asPlainObject(rawParts[j]);
      if (!partObj) {
        return { ok: false, error: `${partCtx} must be an object.` };
      }

      const section = parseSection(partObj.section);
      if (!section) {
        return {
          ok: false,
          error: `${partCtx}: "section" must be treasures, ministry, living, or weekend.`,
        };
      }

      const partNumberProp = partObj.partNumber;
      if (typeof partNumberProp !== "number") {
        return {
          ok: false,
          error: `${partCtx}: "partNumber" must be an integer between 0 and 999.`,
        };
      }
      const partNumber = partNumberProp as number;
      if (!Number.isInteger(partNumber) || partNumber < 0 || partNumber > 999) {
        return {
          ok: false,
          error: `${partCtx}: "partNumber" must be an integer between 0 and 999.`,
        };
      }

      const partKey = `p:${section}:${String(partNumber)}`;
      if (Object.hasOwn(seenPartKeys, partKey)) {
        return {
          ok: false,
          error: `${partCtx}: duplicate partNumber ${String(partNumber)} in section ${section}.`,
        };
      }
      seenPartKeys[partKey] = true;

      const titleProp = partObj.title;
      if (typeof titleProp !== "string") {
        return { ok: false, error: `${partCtx}: "title" is required.` };
      }
      const title = titleProp.trim();
      if (title.length < 1 || title.length > 160) {
        return { ok: false, error: `${partCtx}: "title" must be 1 to 160 characters.` };
      }

      const durationProp = partObj.duration;
      let duration: number | null = null;
      if (durationProp !== undefined && durationProp !== null) {
        if (typeof durationProp !== "number") {
          return {
            ok: false,
            error: `${partCtx}: "duration" must be an integer between 1 and 180 minutes.`,
          };
        }
        const durationNum = durationProp as number;
        if (!Number.isInteger(durationNum) || durationNum < 1 || durationNum > 180) {
          return {
            ok: false,
            error: `${partCtx}: "duration" must be an integer between 1 and 180 minutes.`,
          };
        }
        duration = durationNum;
      }

      const partTypeRes = readOptionalTrimmedString(partObj.partType, 60, `${partCtx}: "partType"`);
      if (!partTypeRes.ok) {
        return { ok: false, error: partTypeRes.error ?? `${partCtx}: invalid "partType".` };
      }
      const partType = partTypeRes.value ?? "standard";

      const reqAssistantProp = partObj.requiresAssistant;
      if (reqAssistantProp !== undefined && typeof reqAssistantProp !== "boolean") {
        return { ok: false, error: `${partCtx}: "requiresAssistant" must be a boolean.` };
      }
      const requiresAssistant = reqAssistantProp === true;

      parts.push({
        partUid: buildSchedulePartUid(weekUid, section, partNumber),
        section,
        partNumber,
        title,
        duration,
        partType,
        requiresAssistant,
      });
    }

    totalParts += parts.length;
    weeks.push({
      weekUid,
      weekDate,
      meetingDate,
      weekendDate,
      scheduleMonth,
      bibleReading,
      parts,
    });
  }

  return {
    ok: true,
    data: { weeks, totalParts },
  };
}

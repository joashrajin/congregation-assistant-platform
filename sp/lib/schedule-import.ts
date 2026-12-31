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
  | { ok: true; data: ParsedScheduleImport }
  | { ok: false; error: string };

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SCHEDULE_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isStrictIsoDate(raw: string): boolean {
  if (!ISO_DATE_RE.test(raw)) return false;
  const ms = Date.parse(`${raw}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === raw;
}

export function buildScheduleWeekUid(meetingDate: string): string {
  const digest = createHash("sha256")
    .update(`clm-week-v1:${meetingDate}`)
    .digest("hex") as string;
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSection(raw: unknown): ScheduleSection | null {
  if (raw === "treasures" || raw === "ministry" || raw === "living" || raw === "weekend") {
    return raw;
  }
  return null;
}

function readOptionalTrimmedString(value: unknown, maxLen: number, label: string): { ok: true; value: string | null } | { ok: false; error: string } {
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

  if (!isPlainObject(parsed)) {
    return { ok: false, error: "Schedule JSON must be an object with a \"weeks\" array." };
  }

  const weeksProp = parsed.weeks;
  if (!Array.isArray(weeksProp)) {
    return { ok: false, error: "Schedule JSON must include a \"weeks\" array." };
  }
  const rawWeeks = weeksProp as unknown[];
  if (rawWeeks.length === 0) {
    return { ok: false, error: "Include at least one meeting week in \"weeks\"." };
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
    const rawWeek = rawWeeks[i];
    const weekCtx = `Week ${String(i + 1)}`;
    if (!isPlainObject(rawWeek)) {
      return { ok: false, error: `${weekCtx} must be an object.` };
    }

    if (typeof rawWeek.weekDate !== "string") {
      return { ok: false, error: `${weekCtx}: "weekDate" heading is required.` };
    }
    const weekDate = rawWeek.weekDate.trim();
    if (weekDate.length < 2 || weekDate.length > 60) {
      return { ok: false, error: `${weekCtx}: "weekDate" must be 2 to 60 characters.` };
    }

    if (typeof rawWeek.meetingDate !== "string") {
      return { ok: false, error: `${weekCtx}: "meetingDate" (YYYY-MM-DD) is required.` };
    }
    const meetingDate = rawWeek.meetingDate.trim();
    if (!isStrictIsoDate(meetingDate)) {
      return { ok: false, error: `${weekCtx}: "meetingDate" (${meetingDate}) is not a valid ISO date.` };
    }

    const dateKey = `d:${meetingDate}`;
    if (Object.hasOwn(seenMeetingDates, dateKey)) {
      return { ok: false, error: `${weekCtx}: duplicate meetingDate ${meetingDate}.` };
    }
    seenMeetingDates[dateKey] = true;

    let weekendDate: string;
    if (rawWeek.weekendDate === undefined || rawWeek.weekendDate === null || rawWeek.weekendDate === "") {
      weekendDate = addDaysIso(meetingDate, 3);
    } else if (typeof rawWeek.weekendDate === "string") {
      const wd = rawWeek.weekendDate.trim();
      if (!isStrictIsoDate(wd)) {
        return { ok: false, error: `${weekCtx}: "weekendDate" (${wd}) is not a valid ISO date.` };
      }
      weekendDate = wd;
    } else {
      return { ok: false, error: `${weekCtx}: "weekendDate" must be a YYYY-MM-DD string.` };
    }

    let scheduleMonth: string;
    if (rawWeek.scheduleMonth === undefined || rawWeek.scheduleMonth === null || rawWeek.scheduleMonth === "") {
      scheduleMonth = meetingDate.slice(0, 7);
    } else if (typeof rawWeek.scheduleMonth === "string") {
      const sm = rawWeek.scheduleMonth.trim();
      if (!SCHEDULE_MONTH_RE.test(sm)) {
        return { ok: false, error: `${weekCtx}: "scheduleMonth" (${sm}) must be YYYY-MM.` };
      }
      scheduleMonth = sm;
    } else {
      return { ok: false, error: `${weekCtx}: "scheduleMonth" must be a YYYY-MM string.` };
    }

    const bibleReadingRes = readOptionalTrimmedString(rawWeek.bibleReading, 120, `${weekCtx}: "bibleReading"`);
    if (!bibleReadingRes.ok) {
      return bibleReadingRes;
    }

    const rawParts = rawWeek.parts;
    if (!Array.isArray(rawParts)) {
      return { ok: false, error: `${weekCtx}: "parts" array is required.` };
    }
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
      const rawPart = rawParts[j];
      const partCtx = `${weekCtx}, part ${String(j + 1)}`;
      if (!isPlainObject(rawPart)) {
        return { ok: false, error: `${partCtx} must be an object.` };
      }

      const section = parseSection(rawPart.section);
      if (!section) {
        return {
          ok: false,
          error: `${partCtx}: "section" must be treasures, ministry, living, or weekend.`,
        };
      }

      const partNumber = rawPart.partNumber;
      if (
        typeof partNumber !== "number" ||
        !Number.isInteger(partNumber) ||
        partNumber < 0 ||
        partNumber > 999
      ) {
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

      if (typeof rawPart.title !== "string") {
        return { ok: false, error: `${partCtx}: "title" is required.` };
      }
      const title = rawPart.title.trim();
      if (title.length < 1 || title.length > 160) {
        return { ok: false, error: `${partCtx}: "title" must be 1 to 160 characters.` };
      }

      let duration: number | null = null;
      if (rawPart.duration !== undefined && rawPart.duration !== null) {
        if (
          typeof rawPart.duration !== "number" ||
          !Number.isInteger(rawPart.duration) ||
          rawPart.duration < 1 ||
          rawPart.duration > 180
        ) {
          return {
            ok: false,
            error: `${partCtx}: "duration" must be an integer between 1 and 180 minutes.`,
          };
        }
        duration = rawPart.duration;
      }

      const partTypeRes = readOptionalTrimmedString(rawPart.partType, 60, `${partCtx}: "partType"`);
      if (!partTypeRes.ok) {
        return partTypeRes;
      }
      const partType = partTypeRes.value ?? "standard";

      if (rawPart.requiresAssistant !== undefined && typeof rawPart.requiresAssistant !== "boolean") {
        return { ok: false, error: `${partCtx}: "requiresAssistant" must be a boolean.` };
      }
      const requiresAssistant = rawPart.requiresAssistant === true;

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
      bibleReading: bibleReadingRes.value,
      parts,
    });
  }

  return {
    ok: true,
    data: { weeks, totalParts },
  };
}

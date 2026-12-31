import { randomBytes } from "node:crypto";
import { mutation } from "spacepress";
import { HttpError } from "spacepress/server";
import {
  parseScheduleImportJson,
  type NormalizedImportWeek,
} from "./lib/schedule-import";

const UID_CHUNK_SIZE = 25;

function chunkList(items: readonly string[]): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < items.length; i += UID_CHUNK_SIZE) {
    chunks.push(items.slice(i, i + UID_CHUNK_SIZE));
  }
  return chunks;
}

export interface PreviewScheduleImportInput {
  scheduleJson: string;
}

export interface ApplyScheduleImportInput {
  scheduleJson: string;
  confirmImport?: string;
}

export interface ScheduleImportPreviewWeek {
  weekUid: string;
  weekDate: string;
  meetingDate: string;
  weekendDate: string;
  scheduleMonth: string;
  bibleReading: string | null;
  partCount: number;
  action: "create" | "update";
}

function uidKey(uid: string): string {
  return `u:${uid}`;
}

function parseOrThrow(rawJson: string): { weeks: NormalizedImportWeek[]; totalParts: number } {
  const res = parseScheduleImportJson(rawJson);
  if (res.ok) {
    const data = res.data;
    if (!data) {
      throw new HttpError(422, "invalid_input", "Invalid schedule import JSON.", "/scheduleJson");
    }
    return data;
  }
  const errMsg = typeof res.error === "string" ? res.error : "Invalid schedule import JSON.";
  throw new HttpError(422, "invalid_input", errMsg, "/scheduleJson");
}

export interface PreviewScheduleImportResult {
  weekCount: number;
  partCount: number;
  weeksToCreate: number;
  weeksToUpdate: number;
  partsToCreate: number;
  partsToUpdate: number;
  weeks: ScheduleImportPreviewWeek[];
}

export const previewScheduleImport = mutation(
  { access: "admin", rateLimit: "30/min" },
  async ({ db, user }, input: PreviewScheduleImportInput): Promise<PreviewScheduleImportResult> => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const parsed = parseOrThrow(input.scheduleJson);

    const weekUids: string[] = [];
    const partUids: string[] = [];
    for (let i = 0; i < parsed.weeks.length; i += 1) {
      const week = parsed.weeks[i];
      if (!week) continue;
      weekUids.push(week.weekUid);
      for (let j = 0; j < week.parts.length; j += 1) {
        const part = week.parts[j];
        if (part) partUids.push(part.partUid);
      }
    }

    const existingWeekUids: Record<string, true> = {};
    const weekChunks = chunkList(weekUids);
    for (let i = 0; i < weekChunks.length; i += 1) {
      const chunk = weekChunks[i];
      if (!chunk || chunk.length === 0) continue;
      const rows = await db.system.meeting_weeks.list({
        where: { weekUid: { in: chunk } },
        limit: chunk.length,
        columns: { id: true, weekUid: true },
      });
      for (let j = 0; j < rows.length; j += 1) {
        const row = rows[j];
        if (row) existingWeekUids[uidKey(row.weekUid)] = true;
      }
    }

    const existingPartUids: Record<string, true> = {};
    const partChunks = chunkList(partUids);
    for (let i = 0; i < partChunks.length; i += 1) {
      const chunk = partChunks[i];
      if (!chunk || chunk.length === 0) continue;
      const rows = await db.system.meeting_parts.list({
        where: { partUid: { in: chunk } },
        limit: chunk.length,
        columns: { id: true, partUid: true },
      });
      for (let j = 0; j < rows.length; j += 1) {
        const row = rows[j];
        if (row) existingPartUids[uidKey(row.partUid)] = true;
      }
    }

    let weeksToCreate = 0;
    let weeksToUpdate = 0;
    let partsToCreate = 0;
    let partsToUpdate = 0;
    const previewWeeks: ScheduleImportPreviewWeek[] = [];

    for (let i = 0; i < parsed.weeks.length; i += 1) {
      const week = parsed.weeks[i];
      if (!week) continue;
      const weekExists = Object.hasOwn(existingWeekUids, uidKey(week.weekUid));
      if (weekExists) {
        weeksToUpdate += 1;
      } else {
        weeksToCreate += 1;
      }
      for (let j = 0; j < week.parts.length; j += 1) {
        const part = week.parts[j];
        if (!part) continue;
        if (Object.hasOwn(existingPartUids, uidKey(part.partUid))) {
          partsToUpdate += 1;
        } else {
          partsToCreate += 1;
        }
      }
      previewWeeks.push({
        weekUid: week.weekUid,
        weekDate: week.weekDate,
        meetingDate: week.meetingDate,
        weekendDate: week.weekendDate,
        scheduleMonth: week.scheduleMonth,
        bibleReading: week.bibleReading,
        partCount: week.parts.length,
        action: weekExists ? "update" : "create",
      });
    }

    return {
      weekCount: parsed.weeks.length,
      partCount: parsed.totalParts,
      weeksToCreate,
      weeksToUpdate,
      partsToCreate,
      partsToUpdate,
      weeks: previewWeeks,
    };
  },
);

export interface ApplyScheduleImportResult {
  totalWeeks: number;
  totalParts: number;
  weeksCreated: number;
  weeksUpdated: number;
  partsCreated: number;
  partsUpdated: number;
}

export const applyScheduleImport = mutation(
  { access: "admin", rateLimit: "10/min" },
  async ({ db, user }, input: ApplyScheduleImportInput): Promise<ApplyScheduleImportResult> => {
    if (!user) throw new HttpError(401, "unauthorized", "Sign in as an administrator.");
    const confirmRaw = (input.confirmImport ?? "").trim().toLowerCase();
    const confirmed = confirmRaw === "on" || confirmRaw === "true" || confirmRaw === "1";
    if (!confirmed) {
      throw new HttpError(
        422,
        "invalid_input",
        "Confirm that you reviewed the dry-run preview before importing.",
        "/confirmImport",
      );
    }

    const parsed = parseOrThrow(input.scheduleJson);
    const nowIso = new Date().toISOString();

    const weekUids: string[] = [];
    const partUids: string[] = [];
    for (let i = 0; i < parsed.weeks.length; i += 1) {
      const week = parsed.weeks[i];
      if (!week) continue;
      weekUids.push(week.weekUid);
      for (let j = 0; j < week.parts.length; j += 1) {
        const part = week.parts[j];
        if (part) partUids.push(part.partUid);
      }
    }

    const existingWeekIdByUid: Record<string, number> = {};
    const weekChunks = chunkList(weekUids);
    for (let i = 0; i < weekChunks.length; i += 1) {
      const chunk = weekChunks[i];
      if (!chunk || chunk.length === 0) continue;
      const rows = await db.system.meeting_weeks.list({
        where: { weekUid: { in: chunk } },
        limit: chunk.length,
        columns: { id: true, weekUid: true },
      });
      for (let j = 0; j < rows.length; j += 1) {
        const row = rows[j];
        if (row) existingWeekIdByUid[uidKey(row.weekUid)] = row.id;
      }
    }

    const existingPartIdByUid: Record<string, number> = {};
    const partChunks = chunkList(partUids);
    for (let i = 0; i < partChunks.length; i += 1) {
      const chunk = partChunks[i];
      if (!chunk || chunk.length === 0) continue;
      const rows = await db.system.meeting_parts.list({
        where: { partUid: { in: chunk } },
        limit: chunk.length,
        columns: { id: true, partUid: true },
      });
      for (let j = 0; j < rows.length; j += 1) {
        const row = rows[j];
        if (row) existingPartIdByUid[uidKey(row.partUid)] = row.id;
      }
    }

    let weeksCreated = 0;
    let weeksUpdated = 0;
    let partsCreated = 0;
    let partsUpdated = 0;

    for (let i = 0; i < parsed.weeks.length; i += 1) {
      const week = parsed.weeks[i];
      if (!week) continue;
      const wKey = uidKey(week.weekUid);
      const rowVersion = randomBytes(12).toString("hex") as string;
      let weekId = 0;

      if (Object.hasOwn(existingWeekIdByUid, wKey)) {
        const existingId = existingWeekIdByUid[wKey];
        if (existingId === undefined) continue;
        await db.system.meeting_weeks.update(existingId, {
          weekDate: week.weekDate,
          bibleReading: week.bibleReading,
          meetingDate: week.meetingDate,
          weekendDate: week.weekendDate,
          scheduleMonth: week.scheduleMonth,
          rowVersion,
        });
        weekId = existingId;
        weeksUpdated += 1;
      } else {
        const createdWeek = await db.system.meeting_weeks.create({
          weekUid: week.weekUid,
          weekDate: week.weekDate,
          bibleReading: week.bibleReading,
          meetingDate: week.meetingDate,
          weekendDate: week.weekendDate,
          scheduleMonth: week.scheduleMonth,
          cancelled: false,
          circuitVisit: false,
          rescheduled: false,
          archived: false,
          rowVersion,
          createdAt: nowIso,
        });
        weekId = createdWeek.id;
        existingWeekIdByUid[wKey] = weekId;
        weeksCreated += 1;
      }

      for (let j = 0; j < week.parts.length; j += 1) {
        const part = week.parts[j];
        if (!part) continue;
        const pKey = uidKey(part.partUid);
        if (Object.hasOwn(existingPartIdByUid, pKey)) {
          const existingPartId = existingPartIdByUid[pKey];
          if (existingPartId === undefined) continue;
          // Preserve existing participant assignments during idempotent re-imports.
          await db.system.meeting_parts.update(existingPartId, {
            weekId,
            section: part.section,
            partNumber: part.partNumber,
            title: part.title,
            duration: part.duration,
            partType: part.partType,
            requiresAssistant: part.requiresAssistant,
          });
          partsUpdated += 1;
        } else {
          const createdPart = await db.system.meeting_parts.create({
            partUid: part.partUid,
            weekId,
            section: part.section,
            partNumber: part.partNumber,
            title: part.title,
            duration: part.duration,
            partType: part.partType,
            requiresAssistant: part.requiresAssistant,
            assignedParticipantId: null,
            assistantParticipantId: null,
            createdAt: nowIso,
          });
          existingPartIdByUid[pKey] = createdPart.id;
          partsCreated += 1;
        }
      }
    }

    await db.system.audit_events.create({
      action: "schedule.bulk_imported",
      targetType: "meeting_weeks",
      actorUserId: user.id,
      outcome: "ok",
      summary: `Bulk schedule import: ${String(weeksCreated)} created/${String(weeksUpdated)} updated weeks; ${String(partsCreated)} created/${String(partsUpdated)} updated parts.`,
      createdAt: nowIso,
    });

    return {
      totalWeeks: parsed.weeks.length,
      totalParts: parsed.totalParts,
      weeksCreated,
      weeksUpdated,
      partsCreated,
      partsUpdated,
    };
  },
);

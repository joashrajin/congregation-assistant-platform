import { randomBytes } from "node:crypto";
import { mutation } from "spacepress";
import { HttpError } from "spacepress/server";
import {
  parseScheduleImportJson,
  type NormalizedImportWeek,
} from "./lib/schedule-import";

export const UID_CHUNK_SIZE = 250;
export const WRITE_CHUNK_SIZE = 25;

function chunkList(items: readonly string[]): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < items.length; i += UID_CHUNK_SIZE) {
    chunks.push(items.slice(i, i + UID_CHUNK_SIZE));
  }
  return chunks;
}

interface ExistingScheduleIds {
  weekIdByUid: Record<string, number>;
  partIdByUid: Record<string, number>;
}

interface ScheduleUpsertRef {
  kind: "week" | "none";
  uidKey: string;
  rowId: number;
}

async function runInBoundedChunks(
  tasks: (() => Promise<ScheduleUpsertRef>)[],
  chunkSize: number,
): Promise<ScheduleUpsertRef[]> {
  const results: ScheduleUpsertRef[] = [];
  const step = chunkSize > 0 ? chunkSize : 1;
  for (let i = 0; i < tasks.length; i += step) {
    const end = i + step < tasks.length ? i + step : tasks.length;
    const batch: Promise<ScheduleUpsertRef>[] = [];
    for (let j = i; j < end; j += 1) {
      const task = tasks[j];
      if (task) {
        batch.push(task());
      }
    }
    const chunkResults = await Promise.all(batch);
    for (let k = 0; k < chunkResults.length; k += 1) {
      const item = chunkResults[k];
      if (item) {
        results.push(item);
      }
    }
  }
  return results;
}

interface WeekUidRow {
  id: number;
  weekUid: string;
}

interface PartUidRow {
  id: number;
  partUid: string;
}

function indexExistingScheduleIds(
  weekRowSets: readonly (readonly WeekUidRow[])[],
  partRowSets: readonly (readonly PartUidRow[])[],
): ExistingScheduleIds {
  const weekIdByUid: Record<string, number> = {};
  for (let c = 0; c < weekRowSets.length; c += 1) {
    const rows = weekRowSets[c];
    if (!rows) continue;
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row) weekIdByUid[uidKey(row.weekUid)] = row.id;
    }
  }

  const partIdByUid: Record<string, number> = {};
  for (let c = 0; c < partRowSets.length; c += 1) {
    const rows = partRowSets[c];
    if (!rows) continue;
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row) partIdByUid[uidKey(row.partUid)] = row.id;
    }
  }

  return { weekIdByUid, partIdByUid };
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

    const weekChunks = chunkList(weekUids);
    const partChunks = chunkList(partUids);
    const weekQueries = weekChunks.map((chunk) =>
      db.system.meeting_weeks.list({
        where: { weekUid: { in: chunk } },
        limit: chunk.length,
        columns: { id: true, weekUid: true },
      }),
    );
    const partQueries = partChunks.map((chunk) =>
      db.system.meeting_parts.list({
        where: { partUid: { in: chunk } },
        limit: chunk.length,
        columns: { id: true, partUid: true },
      }),
    );
    const [weekRowSets, partRowSets] = await Promise.all([
      Promise.all(weekQueries),
      Promise.all(partQueries),
    ]);
    const existing = indexExistingScheduleIds(weekRowSets, partRowSets);
    const existingWeekIdByUid = existing.weekIdByUid;
    const existingPartIdByUid = existing.partIdByUid;

    let weeksToCreate = 0;
    let weeksToUpdate = 0;
    let partsToCreate = 0;
    let partsToUpdate = 0;
    const previewWeeks: ScheduleImportPreviewWeek[] = [];

    for (let i = 0; i < parsed.weeks.length; i += 1) {
      const week = parsed.weeks[i];
      if (!week) continue;
      const weekExists = Object.hasOwn(existingWeekIdByUid, uidKey(week.weekUid));
      if (weekExists) {
        weeksToUpdate += 1;
      } else {
        weeksToCreate += 1;
      }
      for (let j = 0; j < week.parts.length; j += 1) {
        const part = week.parts[j];
        if (!part) continue;
        if (Object.hasOwn(existingPartIdByUid, uidKey(part.partUid))) {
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

    const weekChunks = chunkList(weekUids);
    const partChunks = chunkList(partUids);
    const weekQueries = weekChunks.map((chunk) =>
      db.system.meeting_weeks.list({
        where: { weekUid: { in: chunk } },
        limit: chunk.length,
        columns: { id: true, weekUid: true },
      }),
    );
    const partQueries = partChunks.map((chunk) =>
      db.system.meeting_parts.list({
        where: { partUid: { in: chunk } },
        limit: chunk.length,
        columns: { id: true, partUid: true },
      }),
    );
    const [weekRowSets, partRowSets] = await Promise.all([
      Promise.all(weekQueries),
      Promise.all(partQueries),
    ]);
    const existing = indexExistingScheduleIds(weekRowSets, partRowSets);
    const existingWeekIdByUid = existing.weekIdByUid;
    const existingPartIdByUid = existing.partIdByUid;

    let weeksCreated = 0;
    let weeksUpdated = 0;
    let partsCreated = 0;
    let partsUpdated = 0;

    // Phase 1: upsert all meeting_weeks in bounded parallel waves so every weekId is known before Phase 2.
    const phase1Tasks: (() => Promise<ScheduleUpsertRef>)[] = [];
    for (let i = 0; i < parsed.weeks.length; i += 1) {
      const week = parsed.weeks[i];
      if (!week) continue;
      const wKey = uidKey(week.weekUid);
      const rowVersion = randomBytes(12).toString("hex") as string;

      if (Object.hasOwn(existingWeekIdByUid, wKey)) {
        const existingId = existingWeekIdByUid[wKey];
        if (existingId === undefined) continue;
        weeksUpdated += 1;
        phase1Tasks.push(async () => {
          await db.system.meeting_weeks.update(existingId, {
            weekDate: week.weekDate,
            bibleReading: week.bibleReading,
            meetingDate: week.meetingDate,
            weekendDate: week.weekendDate,
            scheduleMonth: week.scheduleMonth,
            rowVersion,
          });
          return { kind: "none", uidKey: "", rowId: 0 };
        });
      } else {
        weeksCreated += 1;
        phase1Tasks.push(async () => {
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
          return { kind: "week", uidKey: wKey, rowId: createdWeek.id };
        });
      }
    }

    const phase1Results = await runInBoundedChunks(phase1Tasks, WRITE_CHUNK_SIZE);
    for (let i = 0; i < phase1Results.length; i += 1) {
      const ref = phase1Results[i];
      if (ref && ref.kind === "week") {
        existingWeekIdByUid[ref.uidKey] = ref.rowId;
      }
    }

    // Phase 2: upsert all meeting_parts in bounded parallel waves using resolved weekIds.
    const phase2Tasks: (() => Promise<ScheduleUpsertRef>)[] = [];
    for (let i = 0; i < parsed.weeks.length; i += 1) {
      const week = parsed.weeks[i];
      if (!week || week.parts.length === 0) continue;
      const weekId = existingWeekIdByUid[uidKey(week.weekUid)];
      if (weekId === undefined) continue;

      for (let j = 0; j < week.parts.length; j += 1) {
        const part = week.parts[j];
        if (!part) continue;
        const pKey = uidKey(part.partUid);
        if (Object.hasOwn(existingPartIdByUid, pKey)) {
          const existingPartId = existingPartIdByUid[pKey];
          if (existingPartId === undefined) continue;
          partsUpdated += 1;
          // Preserve existing participant assignments during idempotent re-imports.
          phase2Tasks.push(async () => {
            await db.system.meeting_parts.update(existingPartId, {
              weekId,
              section: part.section,
              partNumber: part.partNumber,
              title: part.title,
              duration: part.duration,
              partType: part.partType,
              requiresAssistant: part.requiresAssistant,
            });
            return { kind: "none", uidKey: "", rowId: 0 };
          });
        } else {
          partsCreated += 1;
          phase2Tasks.push(async () => {
            await db.system.meeting_parts.create({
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
            return { kind: "none", uidKey: "", rowId: 0 };
          });
        }
      }
    }

    if (phase2Tasks.length > 0) {
      await runInBoundedChunks(phase2Tasks, WRITE_CHUNK_SIZE);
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

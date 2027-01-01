import type { SystemDb } from "spacepress/server";
import {
  MIGRATION_UPSERT_CHUNK_SIZE,
  chunkUids,
  hasMigrationUid,
  migrationUidKey,
  runMigrationWriteChunks,
  type MigrationAttendanceRecord,
  type MigrationExtendedModules,
  type MigrationFieldServiceArrangement,
  type MigrationFieldServiceReport,
  type MigrationGroupVisit,
  type MigrationNotice,
  type MigrationPublicTalk,
  type MigrationSpecialEvent,
  type MigrationTerritory,
} from "./migration-bundle";

export interface MigrationExtendedExportRows {
  reportRows: ReadonlyArray<Record<string, unknown>>;
  attendanceRows: ReadonlyArray<Record<string, unknown>>;
  noticeRows: ReadonlyArray<Record<string, unknown>>;
  eventRows: ReadonlyArray<Record<string, unknown>>;
  talkRows: ReadonlyArray<Record<string, unknown>>;
  territoryRows: ReadonlyArray<Record<string, unknown>>;
  fsmRows: ReadonlyArray<Record<string, unknown>>;
  visitRows: ReadonlyArray<Record<string, unknown>>;
}

export interface ExtendedModuleApplyCounts {
  fieldServiceReports: { created: number; updated: number; skipped: number };
  meetingAttendance: { created: number; updated: number; skipped: number };
  notices: { created: number; updated: number; skipped: number };
  specialEvents: { created: number; updated: number; skipped: number };
  publicTalks: { created: number; updated: number; skipped: number };
  territories: { created: number; updated: number; skipped: number };
  fieldServiceArrangements: { created: number; updated: number; skipped: number };
  groupVisits: { created: number; updated: number; skipped: number };
}

function asNullableString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function asStringDefault(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  return null;
}

function asIntDefault(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  return fallback;
}

function asBoolDefault(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function lookupUidById(
  participantUidById: Record<string, string>,
  rawId: unknown,
): string | null {
  if (rawId === null || rawId === undefined) return null;
  const key = String(rawId);
  if (!Object.hasOwn(participantUidById, key)) return null;
  return participantUidById[key] ?? null;
}

function lookupIdByUid(
  participantIdByUid: Record<string, number>,
  uid: string | null,
): number | null {
  if (!uid) return null;
  if (Object.hasOwn(participantIdByUid, uid)) {
    const direct = participantIdByUid[uid];
    if (typeof direct === "number") return direct;
  }
  const prefixed = migrationUidKey(uid);
  if (Object.hasOwn(participantIdByUid, prefixed)) {
    const mapped = participantIdByUid[prefixed];
    if (typeof mapped === "number") return mapped;
  }
  return null;
}

/**
 * Pure serializer converting already-fetched rows from the 8 non-encrypted
 * extended tables into `MigrationExtendedModules`.
 *
 * Security invariant: never serializes `shepherding_calls`, `emergency_families`,
 * `push_subscriptions`, revoked devices, raw tokens, or nonces.
 */
export function serializeExtendedModulesFromRows(
  rows: MigrationExtendedExportRows,
  participantUidById: Record<string, string>,
): MigrationExtendedModules {
  const fieldServiceReports: MigrationFieldServiceReport[] = [];
  for (let i = 0; i < rows.reportRows.length; i += 1) {
    const r = rows.reportRows[i];
    if (!r) continue;
    const reportKey = asNullableString(r.reportKey);
    const participantUid =
      lookupUidById(participantUidById, r.participantId) ??
      asNullableString(r.participantUid);
    const month = asNullableInt(r.month);
    const year = asNullableInt(r.year);
    if (!reportKey || !participantUid || month === null || year === null) continue;
    const submittedRaw = r.submittedBy;
    const submittedBy: "self" | "leader" | "congregation" =
      submittedRaw === "leader" || submittedRaw === "congregation" ? submittedRaw : "self";
    fieldServiceReports.push({
      reportKey,
      participantUid,
      month,
      year,
      sharedInMinistry: asBoolDefault(r.sharedInMinistry, false),
      bibleStudies: asIntDefault(r.bibleStudies, 0),
      auxiliaryPioneer: asBoolDefault(r.auxiliaryPioneer, false),
      hoursTenths: asNullableInt(r.hoursTenths),
      creditHoursTenths: asNullableInt(r.creditHoursTenths),
      remarks: asNullableString(r.remarks),
      submittedBy,
      submittedByParticipantUid: lookupUidById(participantUidById, r.submittedByParticipantId),
      locked: asBoolDefault(r.locked, false),
    });
  }

  const meetingAttendance: MigrationAttendanceRecord[] = [];
  for (let i = 0; i < rows.attendanceRows.length; i += 1) {
    const a = rows.attendanceRows[i];
    if (!a) continue;
    const recordKey = asNullableString(a.recordKey);
    const weekStart = asNullableString(a.weekStart);
    const meetingDate = asNullableString(a.meetingDate);
    const kindRaw = a.kind;
    if (!recordKey || !weekStart || !meetingDate) continue;
    if (kindRaw !== "midweek" && kindRaw !== "weekend") continue;
    meetingAttendance.push({
      recordKey,
      weekStart,
      kind: kindRaw,
      meetingDate,
      attendance: asNullableInt(a.attendance),
      inPersonAttendance: asNullableInt(a.inPersonAttendance),
      onlineAttendance: asNullableInt(a.onlineAttendance),
      skipped: asBoolDefault(a.skipped, false),
      skipReason: asNullableString(a.skipReason),
      circuitVisit: asBoolDefault(a.circuitVisit, false),
    });
  }

  const notices: MigrationNotice[] = [];
  for (let i = 0; i < rows.noticeRows.length; i += 1) {
    const n = rows.noticeRows[i];
    if (!n) continue;
    const noticeUid = asNullableString(n.noticeUid);
    const revision = asNullableString(n.revision);
    if (!noticeUid || !revision) continue;
    const catRaw = n.category;
    const category: MigrationNotice["category"] =
      catRaw === "letters" ||
      catRaw === "accounts" ||
      catRaw === "schedules" ||
      catRaw === "field_service"
        ? catRaw
        : "general";
    const audRaw = n.audienceType;
    const audienceType: MigrationNotice["audienceType"] =
      audRaw === "elders" ||
      audRaw === "ministerial_servants" ||
      audRaw === "pioneers" ||
      audRaw === "group"
        ? audRaw
        : "all";
    notices.push({
      noticeUid,
      title: asStringDefault(n.title, ""),
      body: asStringDefault(n.body, ""),
      category,
      isPinned: asBoolDefault(n.isPinned, false),
      isStanding: asBoolDefault(n.isStanding, false),
      audienceType,
      audienceGroupLabel: asNullableString(n.audienceGroupLabel),
      authorParticipantUid: lookupUidById(participantUidById, n.authorParticipantId),
      authorName: asNullableString(n.authorName) ?? "Congregation",
      expiresAt: asNullableString(n.expiresAt) ?? "9999-12-31 23:59:59",
      turnedOffAt: asNullableString(n.turnedOffAt),
      revision,
    });
  }

  const specialEvents: MigrationSpecialEvent[] = [];
  for (let i = 0; i < rows.eventRows.length; i += 1) {
    const e = rows.eventRows[i];
    if (!e) continue;
    const eventUid = asNullableString(e.eventUid);
    const label = asNullableString(e.label);
    const startDate = asNullableString(e.startDate);
    const endDate = asNullableString(e.endDate);
    if (!eventUid || !label || !startDate || !endDate) continue;
    const typeRaw = e.eventType;
    const eventType: MigrationSpecialEvent["eventType"] =
      typeRaw === "assembly" ||
      typeRaw === "convention" ||
      typeRaw === "circuit-visit" ||
      typeRaw === "memorial" ||
      typeRaw === "branch-visit"
        ? typeRaw
        : "other";
    specialEvents.push({
      eventUid,
      eventType,
      label,
      startDate,
      endDate,
      notes: asNullableString(e.notes),
      circuitOverseerName: asNullableString(e.circuitOverseerName),
      serviceTalkTitle: asNullableString(e.serviceTalkTitle),
      closingSongNumber: asNullableInt(e.closingSongNumber),
      publicTalkTitle: asNullableString(e.publicTalkTitle),
      concludingTalkTitle: asNullableString(e.concludingTalkTitle),
      weekendClosingSongNumber: asNullableInt(e.weekendClosingSongNumber),
      cancelsMidweek: asBoolDefault(e.cancelsMidweek, false),
      cancelsWeekend: asBoolDefault(e.cancelsWeekend, false),
    });
  }

  const publicTalks: MigrationPublicTalk[] = [];
  for (let i = 0; i < rows.talkRows.length; i += 1) {
    const t = rows.talkRows[i];
    if (!t) continue;
    const talkUid = asNullableString(t.talkUid);
    const talkDate = asNullableString(t.talkDate);
    if (!talkUid || !talkDate) continue;
    publicTalks.push({
      talkUid,
      talkDate,
      outlineNumber: asNullableInt(t.outlineNumber),
      title: asStringDefault(t.title, ""),
      songNumber: asNullableInt(t.songNumber),
      speakerName: asStringDefault(t.speakerName, ""),
      speakerCongregation: asStringDefault(t.speakerCongregation, ""),
      chairmanParticipantUid: lookupUidById(participantUidById, t.chairmanParticipantId),
      chairmanName: asNullableString(t.chairmanName),
      watchtowerReaderParticipantUid: lookupUidById(
        participantUidById,
        t.watchtowerReaderParticipantId,
      ),
      watchtowerReaderName: asNullableString(t.watchtowerReaderName),
      hospitalityGroup: asNullableString(t.hospitalityGroup),
      hospitalityHostName: asNullableString(t.hospitalityHostName),
      hospitalityHostParticipantUid: lookupUidById(
        participantUidById,
        t.hospitalityHostParticipantId,
      ),
      notes: asNullableString(t.notes),
      isDraft: asBoolDefault(t.isDraft, false),
    });
  }

  const territories: MigrationTerritory[] = [];
  for (let i = 0; i < rows.territoryRows.length; i += 1) {
    const tr = rows.territoryRows[i];
    if (!tr) continue;
    const territoryUid = asNullableString(tr.territoryUid);
    const code = asNullableString(tr.code);
    const label = asNullableString(tr.label);
    if (!territoryUid || !code || !label) continue;
    territories.push({
      territoryUid,
      code,
      label,
      category: asNullableString(tr.category) ?? "general",
      assigneeParticipantUid: lookupUidById(participantUidById, tr.assigneeParticipantId),
      assigneeName: asNullableString(tr.assigneeName),
      checkedOutDate: asNullableString(tr.checkedOutDate),
      dueDate: asNullableString(tr.dueDate),
      lastWorkedDate: asNullableString(tr.lastWorkedDate),
      notes: asNullableString(tr.notes),
    });
  }

  const fieldServiceArrangements: MigrationFieldServiceArrangement[] = [];
  for (let i = 0; i < rows.fsmRows.length; i += 1) {
    const f = rows.fsmRows[i];
    if (!f) continue;
    const arrangementUid = asNullableString(f.arrangementUid);
    const startTime = asNullableString(f.startTime);
    const locationLabel = asNullableString(f.locationLabel);
    if (!arrangementUid || !startTime || !locationLabel) continue;
    const mtRaw = f.meetingType;
    const meetingType: MigrationFieldServiceArrangement["meetingType"] =
      mtRaw === "weekend" || mtRaw === "special" ? mtRaw : "midweek";
    fieldServiceArrangements.push({
      arrangementUid,
      groupLabel: asNullableString(f.groupLabel) ?? "Congregation",
      weekday: asIntDefault(f.weekday, 6),
      startTime,
      locationLabel,
      locationNotes: asNullableString(f.locationNotes),
      zoomUrl: asNullableString(f.zoomUrl),
      meetingType,
      active: asBoolDefault(f.active, true),
    });
  }

  const groupVisits: MigrationGroupVisit[] = [];
  for (let i = 0; i < rows.visitRows.length; i += 1) {
    const g = rows.visitRows[i];
    if (!g) continue;
    const visitUid = asNullableString(g.visitUid);
    const groupLabel = asNullableString(g.groupLabel);
    const visitDate = asNullableString(g.visitDate);
    if (!visitUid || !groupLabel || !visitDate) continue;
    const stRaw = g.status;
    const status: MigrationGroupVisit["status"] =
      stRaw === "completed" || stRaw === "cancelled" ? stRaw : "scheduled";
    groupVisits.push({
      visitUid,
      groupLabel,
      visitDate,
      endDate: asNullableString(g.endDate),
      overseerParticipantUid: lookupUidById(participantUidById, g.overseerParticipantId),
      overseerName: asNullableString(g.overseerName),
      status,
      notes: asNullableString(g.notes),
    });
  }

  return {
    fieldServiceReports,
    meetingAttendance,
    notices,
    specialEvents,
    publicTalks,
    territories,
    fieldServiceArrangements,
    groupVisits,
  };
}

/**
 * Fetches and exports the 8 non-encrypted extended modules in 4-item Promise.all batches.
 * Encrypted tables (`shepherding_calls`, `emergency_families`), `push_subscriptions`,
 * revoked devices, raw tokens, and nonces are never queried or returned.
 */
export async function exportMigrationExtendedModules(
  db: SystemDb,
  participantUidById: Record<string, string>,
): Promise<MigrationExtendedModules> {
  const [reportRows, attendanceRows, noticeRows, eventRows] = await Promise.all([
    db.service_reports.list({ limit: 5000 }),
    db.attendance_records.list({ limit: 2000 }),
    db.notices.list({ limit: 500 }),
    db.special_events.list({ limit: 500 }),
  ]);

  const [talkRows, territoryRows, fsmRows, visitRows] = await Promise.all([
    db.public_talks.list({ limit: 500 }),
    db.territories.list({ limit: 500 }),
    db.field_service_arrangements.list({ limit: 200 }),
    db.group_visits.list({ limit: 200 }),
  ]);

  return serializeExtendedModulesFromRows(
    {
      reportRows: reportRows as ReadonlyArray<Record<string, unknown>>,
      attendanceRows: attendanceRows as ReadonlyArray<Record<string, unknown>>,
      noticeRows: noticeRows as ReadonlyArray<Record<string, unknown>>,
      eventRows: eventRows as ReadonlyArray<Record<string, unknown>>,
      talkRows: talkRows as ReadonlyArray<Record<string, unknown>>,
      territoryRows: territoryRows as ReadonlyArray<Record<string, unknown>>,
      fsmRows: fsmRows as ReadonlyArray<Record<string, unknown>>,
      visitRows: visitRows as ReadonlyArray<Record<string, unknown>>,
    },
    participantUidById,
  );
}

export function hasAnyExtendedRows(ext: MigrationExtendedModules): boolean {
  return (
    ext.fieldServiceReports.length > 0 ||
    ext.meetingAttendance.length > 0 ||
    ext.notices.length > 0 ||
    ext.specialEvents.length > 0 ||
    ext.publicTalks.length > 0 ||
    ext.territories.length > 0 ||
    ext.fieldServiceArrangements.length > 0 ||
    ext.groupVisits.length > 0
  );
}

/**
 * Idempotently upserts the 8 non-encrypted extended modules by natural key / UID,
 * resolving `participantUid` references via `participantIdByUid`.
 */
export async function applyMigrationExtendedModules(
  db: SystemDb,
  extended: MigrationExtendedModules,
  participantIdByUid: Record<string, number>,
  nowIso?: string,
): Promise<ExtendedModuleApplyCounts> {
  const updatedAt = nowIso ?? new Date().toISOString();
  const counts: ExtendedModuleApplyCounts = {
    fieldServiceReports: { created: 0, updated: 0, skipped: 0 },
    meetingAttendance: { created: 0, updated: 0, skipped: 0 },
    notices: { created: 0, updated: 0, skipped: 0 },
    specialEvents: { created: 0, updated: 0, skipped: 0 },
    publicTalks: { created: 0, updated: 0, skipped: 0 },
    territories: { created: 0, updated: 0, skipped: 0 },
    fieldServiceArrangements: { created: 0, updated: 0, skipped: 0 },
    groupVisits: { created: 0, updated: 0, skipped: 0 },
  };

  if (!hasAnyExtendedRows(extended)) {
    return counts;
  }

  // Step 1: Deduplicate incoming rows by natural key per table before querying or writing
  // so duplicate keys in a bundle never trigger redundant lookups or concurrent conflicting writes.
  const uniqueReports: MigrationFieldServiceReport[] = [];
  const reportKeys: string[] = [];
  const seenReports: Record<string, true> = {};
  for (let i = 0; i < extended.fieldServiceReports.length; i += 1) {
    const r = extended.fieldServiceReports[i];
    if (!r) continue;
    if (hasMigrationUid(seenReports, r.reportKey)) continue;
    seenReports[migrationUidKey(r.reportKey)] = true;
    uniqueReports.push(r);
    reportKeys.push(r.reportKey);
  }

  const uniqueAttendance: MigrationAttendanceRecord[] = [];
  const attendanceKeys: string[] = [];
  const seenAttendance: Record<string, true> = {};
  for (let i = 0; i < extended.meetingAttendance.length; i += 1) {
    const a = extended.meetingAttendance[i];
    if (!a) continue;
    if (hasMigrationUid(seenAttendance, a.recordKey)) continue;
    seenAttendance[migrationUidKey(a.recordKey)] = true;
    uniqueAttendance.push(a);
    attendanceKeys.push(a.recordKey);
  }

  const uniqueNotices: MigrationNotice[] = [];
  const noticeKeys: string[] = [];
  const seenNotices: Record<string, true> = {};
  for (let i = 0; i < extended.notices.length; i += 1) {
    const n = extended.notices[i];
    if (!n) continue;
    if (hasMigrationUid(seenNotices, n.noticeUid)) continue;
    seenNotices[migrationUidKey(n.noticeUid)] = true;
    uniqueNotices.push(n);
    noticeKeys.push(n.noticeUid);
  }

  const uniqueEvents: MigrationSpecialEvent[] = [];
  const eventKeys: string[] = [];
  const seenEvents: Record<string, true> = {};
  for (let i = 0; i < extended.specialEvents.length; i += 1) {
    const e = extended.specialEvents[i];
    if (!e) continue;
    if (hasMigrationUid(seenEvents, e.eventUid)) continue;
    seenEvents[migrationUidKey(e.eventUid)] = true;
    uniqueEvents.push(e);
    eventKeys.push(e.eventUid);
  }

  const uniqueTalks: MigrationPublicTalk[] = [];
  const talkKeys: string[] = [];
  const seenTalks: Record<string, true> = {};
  for (let i = 0; i < extended.publicTalks.length; i += 1) {
    const t = extended.publicTalks[i];
    if (!t) continue;
    if (hasMigrationUid(seenTalks, t.talkUid)) continue;
    seenTalks[migrationUidKey(t.talkUid)] = true;
    uniqueTalks.push(t);
    talkKeys.push(t.talkUid);
  }

  const uniqueTerritories: MigrationTerritory[] = [];
  const territoryKeys: string[] = [];
  const seenTerritories: Record<string, true> = {};
  for (let i = 0; i < extended.territories.length; i += 1) {
    const tr = extended.territories[i];
    if (!tr) continue;
    if (hasMigrationUid(seenTerritories, tr.territoryUid)) continue;
    seenTerritories[migrationUidKey(tr.territoryUid)] = true;
    uniqueTerritories.push(tr);
    territoryKeys.push(tr.territoryUid);
  }

  const uniqueArrangements: MigrationFieldServiceArrangement[] = [];
  const arrangementKeys: string[] = [];
  const seenArrangements: Record<string, true> = {};
  for (let i = 0; i < extended.fieldServiceArrangements.length; i += 1) {
    const f = extended.fieldServiceArrangements[i];
    if (!f) continue;
    if (hasMigrationUid(seenArrangements, f.arrangementUid)) continue;
    seenArrangements[migrationUidKey(f.arrangementUid)] = true;
    uniqueArrangements.push(f);
    arrangementKeys.push(f.arrangementUid);
  }

  const uniqueVisits: MigrationGroupVisit[] = [];
  const visitKeys: string[] = [];
  const seenVisits: Record<string, true> = {};
  for (let i = 0; i < extended.groupVisits.length; i += 1) {
    const g = extended.groupVisits[i];
    if (!g) continue;
    if (hasMigrationUid(seenVisits, g.visitUid)) continue;
    seenVisits[migrationUidKey(g.visitUid)] = true;
    uniqueVisits.push(g);
    visitKeys.push(g.visitUid);
  }

  // Step 2: Execute all non-empty projected lookup chunks across all 8 tables concurrently
  // using a single homogeneous Promise<void>[] array (avoids 8-tuple Promise.all compiler blowup).
  const existingReports: Record<string, number> = {};
  const existingAttendance: Record<string, number> = {};
  const existingNotices: Record<string, number> = {};
  const existingEvents: Record<string, number> = {};
  const existingTalks: Record<string, number> = {};
  const existingTerritories: Record<string, number> = {};
  const existingArrangements: Record<string, number> = {};
  const existingVisits: Record<string, number> = {};

  const lookupPromises: Promise<void>[] = [];

  const reportChunks = chunkUids(reportKeys);
  for (let c = 0; c < reportChunks.length; c += 1) {
    const chunk = reportChunks[c];
    if (!chunk) continue;
    lookupPromises.push(
      (async () => {
        const found = await db.service_reports.list({
          where: { reportKey: { in: chunk } },
          limit: chunk.length,
          columns: { id: true, reportKey: true },
        });
        for (let j = 0; j < found.length; j += 1) {
          const row = found[j];
          if (row) {
            const key = migrationUidKey(row.reportKey);
            if (!Object.hasOwn(existingReports, key)) {
              existingReports[key] = row.id;
            }
          }
        }
      })(),
    );
  }

  const attendanceChunks = chunkUids(attendanceKeys);
  for (let c = 0; c < attendanceChunks.length; c += 1) {
    const chunk = attendanceChunks[c];
    if (!chunk) continue;
    lookupPromises.push(
      (async () => {
        const found = await db.attendance_records.list({
          where: { recordKey: { in: chunk } },
          limit: chunk.length,
          columns: { id: true, recordKey: true },
        });
        for (let j = 0; j < found.length; j += 1) {
          const row = found[j];
          if (row) {
            const key = migrationUidKey(row.recordKey);
            if (!Object.hasOwn(existingAttendance, key)) {
              existingAttendance[key] = row.id;
            }
          }
        }
      })(),
    );
  }

  const noticeChunks = chunkUids(noticeKeys);
  for (let c = 0; c < noticeChunks.length; c += 1) {
    const chunk = noticeChunks[c];
    if (!chunk) continue;
    lookupPromises.push(
      (async () => {
        const found = await db.notices.list({
          where: { noticeUid: { in: chunk } },
          limit: chunk.length,
          columns: { id: true, noticeUid: true },
        });
        for (let j = 0; j < found.length; j += 1) {
          const row = found[j];
          if (row) {
            const key = migrationUidKey(row.noticeUid);
            if (!Object.hasOwn(existingNotices, key)) {
              existingNotices[key] = row.id;
            }
          }
        }
      })(),
    );
  }

  const eventChunks = chunkUids(eventKeys);
  for (let c = 0; c < eventChunks.length; c += 1) {
    const chunk = eventChunks[c];
    if (!chunk) continue;
    lookupPromises.push(
      (async () => {
        const found = await db.special_events.list({
          where: { eventUid: { in: chunk } },
          limit: chunk.length,
          columns: { id: true, eventUid: true },
        });
        for (let j = 0; j < found.length; j += 1) {
          const row = found[j];
          if (row) {
            const key = migrationUidKey(row.eventUid);
            if (!Object.hasOwn(existingEvents, key)) {
              existingEvents[key] = row.id;
            }
          }
        }
      })(),
    );
  }

  const talkChunks = chunkUids(talkKeys);
  for (let c = 0; c < talkChunks.length; c += 1) {
    const chunk = talkChunks[c];
    if (!chunk) continue;
    lookupPromises.push(
      (async () => {
        const found = await db.public_talks.list({
          where: { talkUid: { in: chunk } },
          limit: chunk.length,
          columns: { id: true, talkUid: true },
        });
        for (let j = 0; j < found.length; j += 1) {
          const row = found[j];
          if (row) {
            const key = migrationUidKey(row.talkUid);
            if (!Object.hasOwn(existingTalks, key)) {
              existingTalks[key] = row.id;
            }
          }
        }
      })(),
    );
  }

  const territoryChunks = chunkUids(territoryKeys);
  for (let c = 0; c < territoryChunks.length; c += 1) {
    const chunk = territoryChunks[c];
    if (!chunk) continue;
    lookupPromises.push(
      (async () => {
        const found = await db.territories.list({
          where: { territoryUid: { in: chunk } },
          limit: chunk.length,
          columns: { id: true, territoryUid: true },
        });
        for (let j = 0; j < found.length; j += 1) {
          const row = found[j];
          if (row) {
            const key = migrationUidKey(row.territoryUid);
            if (!Object.hasOwn(existingTerritories, key)) {
              existingTerritories[key] = row.id;
            }
          }
        }
      })(),
    );
  }

  const arrangementChunks = chunkUids(arrangementKeys);
  for (let c = 0; c < arrangementChunks.length; c += 1) {
    const chunk = arrangementChunks[c];
    if (!chunk) continue;
    lookupPromises.push(
      (async () => {
        const found = await db.field_service_arrangements.list({
          where: { arrangementUid: { in: chunk } },
          limit: chunk.length,
          columns: { id: true, arrangementUid: true },
        });
        for (let j = 0; j < found.length; j += 1) {
          const row = found[j];
          if (row) {
            const key = migrationUidKey(row.arrangementUid);
            if (!Object.hasOwn(existingArrangements, key)) {
              existingArrangements[key] = row.id;
            }
          }
        }
      })(),
    );
  }

  const visitChunks = chunkUids(visitKeys);
  for (let c = 0; c < visitChunks.length; c += 1) {
    const chunk = visitChunks[c];
    if (!chunk) continue;
    lookupPromises.push(
      (async () => {
        const found = await db.group_visits.list({
          where: { visitUid: { in: chunk } },
          limit: chunk.length,
          columns: { id: true, visitUid: true },
        });
        for (let j = 0; j < found.length; j += 1) {
          const row = found[j];
          if (row) {
            const key = migrationUidKey(row.visitUid);
            if (!Object.hasOwn(existingVisits, key)) {
              existingVisits[key] = row.id;
            }
          }
        }
      })(),
    );
  }

  if (lookupPromises.length > 0) {
    await Promise.all(lookupPromises);
  }

  // Step 3: Resolve participant mappings and queue write tasks across all 8 tables.
  const writeTasks: (() => Promise<void>)[] = [];

  // 1. fieldServiceReports -> service_reports
  for (let i = 0; i < uniqueReports.length; i += 1) {
    const r = uniqueReports[i];
    if (!r) continue;
    const participantId = lookupIdByUid(participantIdByUid, r.participantUid);
    if (participantId === null) {
      counts.fieldServiceReports.skipped += 1;
      continue;
    }
    const submittedByParticipantId = lookupIdByUid(
      participantIdByUid,
      r.submittedByParticipantUid,
    );
    const mapKey = migrationUidKey(r.reportKey);
    const existingId = Object.hasOwn(existingReports, mapKey) ? existingReports[mapKey] : undefined;
    if (typeof existingId === "number") {
      const targetId = existingId;
      writeTasks.push(async () => {
        await db.service_reports.update(targetId, {
          reportKey: r.reportKey,
          participantId,
          participantUid: r.participantUid,
          month: r.month,
          year: r.year,
          sharedInMinistry: r.sharedInMinistry,
          bibleStudies: r.bibleStudies,
          auxiliaryPioneer: r.auxiliaryPioneer,
          hoursTenths: r.hoursTenths ?? undefined,
          creditHoursTenths: r.creditHoursTenths ?? undefined,
          remarks: r.remarks ?? undefined,
          submittedBy: r.submittedBy,
          submittedByParticipantId: submittedByParticipantId ?? undefined,
          locked: r.locked,
          updatedAt,
        });
        counts.fieldServiceReports.updated += 1;
      });
    } else {
      writeTasks.push(async () => {
        await db.service_reports.create({
          reportKey: r.reportKey,
          participantId,
          participantUid: r.participantUid,
          month: r.month,
          year: r.year,
          sharedInMinistry: r.sharedInMinistry,
          bibleStudies: r.bibleStudies,
          auxiliaryPioneer: r.auxiliaryPioneer,
          hoursTenths: r.hoursTenths ?? undefined,
          creditHoursTenths: r.creditHoursTenths ?? undefined,
          remarks: r.remarks ?? undefined,
          submittedBy: r.submittedBy,
          submittedByParticipantId: submittedByParticipantId ?? undefined,
          locked: r.locked,
          updatedAt,
        });
        counts.fieldServiceReports.created += 1;
      });
    }
  }

  // 2. meetingAttendance -> attendance_records
  for (let i = 0; i < uniqueAttendance.length; i += 1) {
    const a = uniqueAttendance[i];
    if (!a) continue;
    const mapKey = migrationUidKey(a.recordKey);
    const existingId = Object.hasOwn(existingAttendance, mapKey)
      ? existingAttendance[mapKey]
      : undefined;
    if (typeof existingId === "number") {
      const targetId = existingId;
      writeTasks.push(async () => {
        await db.attendance_records.update(targetId, {
          recordKey: a.recordKey,
          weekStart: a.weekStart,
          kind: a.kind,
          meetingDate: a.meetingDate,
          attendance: a.attendance ?? undefined,
          inPersonAttendance: a.inPersonAttendance ?? undefined,
          onlineAttendance: a.onlineAttendance ?? undefined,
          skipped: a.skipped,
          skipReason: a.skipReason ?? undefined,
          circuitVisit: a.circuitVisit,
          updatedAt,
        });
        counts.meetingAttendance.updated += 1;
      });
    } else {
      writeTasks.push(async () => {
        await db.attendance_records.create({
          recordKey: a.recordKey,
          weekStart: a.weekStart,
          kind: a.kind,
          meetingDate: a.meetingDate,
          attendance: a.attendance ?? undefined,
          inPersonAttendance: a.inPersonAttendance ?? undefined,
          onlineAttendance: a.onlineAttendance ?? undefined,
          skipped: a.skipped,
          skipReason: a.skipReason ?? undefined,
          circuitVisit: a.circuitVisit,
          updatedAt,
        });
        counts.meetingAttendance.created += 1;
      });
    }
  }

  // 3. notices -> notices
  for (let i = 0; i < uniqueNotices.length; i += 1) {
    const n = uniqueNotices[i];
    if (!n) continue;
    const authorParticipantId = lookupIdByUid(participantIdByUid, n.authorParticipantUid);
    const mapKey = migrationUidKey(n.noticeUid);
    const existingId = Object.hasOwn(existingNotices, mapKey) ? existingNotices[mapKey] : undefined;
    if (typeof existingId === "number") {
      const targetId = existingId;
      writeTasks.push(async () => {
        await db.notices.update(targetId, {
          noticeUid: n.noticeUid,
          title: n.title,
          body: n.body,
          category: n.category,
          isPinned: n.isPinned,
          isStanding: n.isStanding,
          audienceType: n.audienceType,
          audienceGroupLabel: n.audienceGroupLabel ?? undefined,
          authorParticipantId: authorParticipantId ?? undefined,
          authorName: n.authorName,
          expiresAt: n.expiresAt,
          turnedOffAt: n.turnedOffAt ?? undefined,
          revision: n.revision,
          updatedAt,
        });
        counts.notices.updated += 1;
      });
    } else {
      writeTasks.push(async () => {
        await db.notices.create({
          noticeUid: n.noticeUid,
          title: n.title,
          body: n.body,
          category: n.category,
          isPinned: n.isPinned,
          isStanding: n.isStanding,
          audienceType: n.audienceType,
          audienceGroupLabel: n.audienceGroupLabel ?? undefined,
          authorParticipantId: authorParticipantId ?? undefined,
          authorName: n.authorName,
          expiresAt: n.expiresAt,
          turnedOffAt: n.turnedOffAt ?? undefined,
          revision: n.revision,
          updatedAt,
        });
        counts.notices.created += 1;
      });
    }
  }

  // 4. specialEvents -> special_events
  for (let i = 0; i < uniqueEvents.length; i += 1) {
    const e = uniqueEvents[i];
    if (!e) continue;
    const mapKey = migrationUidKey(e.eventUid);
    const existingId = Object.hasOwn(existingEvents, mapKey) ? existingEvents[mapKey] : undefined;
    if (typeof existingId === "number") {
      const targetId = existingId;
      writeTasks.push(async () => {
        await db.special_events.update(targetId, {
          eventUid: e.eventUid,
          eventType: e.eventType,
          label: e.label,
          startDate: e.startDate,
          endDate: e.endDate,
          notes: e.notes ?? undefined,
          circuitOverseerName: e.circuitOverseerName ?? undefined,
          serviceTalkTitle: e.serviceTalkTitle ?? undefined,
          publicTalkTitle: e.publicTalkTitle ?? undefined,
          concludingTalkTitle: e.concludingTalkTitle ?? undefined,
          closingSongNumber: e.closingSongNumber ?? undefined,
          weekendClosingSongNumber: e.weekendClosingSongNumber ?? undefined,
          cancelsMidweek: e.cancelsMidweek,
          cancelsWeekend: e.cancelsWeekend,
          updatedAt,
        });
        counts.specialEvents.updated += 1;
      });
    } else {
      writeTasks.push(async () => {
        await db.special_events.create({
          eventUid: e.eventUid,
          eventType: e.eventType,
          label: e.label,
          startDate: e.startDate,
          endDate: e.endDate,
          notes: e.notes ?? undefined,
          circuitOverseerName: e.circuitOverseerName ?? undefined,
          serviceTalkTitle: e.serviceTalkTitle ?? undefined,
          publicTalkTitle: e.publicTalkTitle ?? undefined,
          concludingTalkTitle: e.concludingTalkTitle ?? undefined,
          closingSongNumber: e.closingSongNumber ?? undefined,
          weekendClosingSongNumber: e.weekendClosingSongNumber ?? undefined,
          cancelsMidweek: e.cancelsMidweek,
          cancelsWeekend: e.cancelsWeekend,
          updatedAt,
        });
        counts.specialEvents.created += 1;
      });
    }
  }

  // 5. publicTalks -> public_talks
  for (let i = 0; i < uniqueTalks.length; i += 1) {
    const t = uniqueTalks[i];
    if (!t) continue;
    const chairmanId = lookupIdByUid(participantIdByUid, t.chairmanParticipantUid);
    const wtReaderId = lookupIdByUid(participantIdByUid, t.watchtowerReaderParticipantUid);
    const hostId = lookupIdByUid(participantIdByUid, t.hospitalityHostParticipantUid);
    const mapKey = migrationUidKey(t.talkUid);
    const existingId = Object.hasOwn(existingTalks, mapKey) ? existingTalks[mapKey] : undefined;
    if (typeof existingId === "number") {
      const targetId = existingId;
      writeTasks.push(async () => {
        await db.public_talks.update(targetId, {
          talkUid: t.talkUid,
          talkDate: t.talkDate,
          outlineNumber: t.outlineNumber ?? undefined,
          title: t.title,
          speakerName: t.speakerName,
          speakerCongregation: t.speakerCongregation,
          songNumber: t.songNumber ?? undefined,
          chairmanParticipantId: chairmanId ?? undefined,
          chairmanName: t.chairmanName ?? undefined,
          watchtowerReaderParticipantId: wtReaderId ?? undefined,
          watchtowerReaderName: t.watchtowerReaderName ?? undefined,
          hospitalityGroup: t.hospitalityGroup ?? undefined,
          hospitalityHostParticipantId: hostId ?? undefined,
          hospitalityHostName: t.hospitalityHostName ?? undefined,
          notes: t.notes ?? undefined,
          isDraft: t.isDraft,
          updatedAt,
        });
        counts.publicTalks.updated += 1;
      });
    } else {
      writeTasks.push(async () => {
        await db.public_talks.create({
          talkUid: t.talkUid,
          talkDate: t.talkDate,
          outlineNumber: t.outlineNumber ?? undefined,
          title: t.title,
          speakerName: t.speakerName,
          speakerCongregation: t.speakerCongregation,
          songNumber: t.songNumber ?? undefined,
          chairmanParticipantId: chairmanId ?? undefined,
          chairmanName: t.chairmanName ?? undefined,
          watchtowerReaderParticipantId: wtReaderId ?? undefined,
          watchtowerReaderName: t.watchtowerReaderName ?? undefined,
          hospitalityGroup: t.hospitalityGroup ?? undefined,
          hospitalityHostParticipantId: hostId ?? undefined,
          hospitalityHostName: t.hospitalityHostName ?? undefined,
          notes: t.notes ?? undefined,
          isDraft: t.isDraft,
          updatedAt,
        });
        counts.publicTalks.created += 1;
      });
    }
  }

  // 6. territories -> territories
  for (let i = 0; i < uniqueTerritories.length; i += 1) {
    const tr = uniqueTerritories[i];
    if (!tr) continue;
    const assigneeId = lookupIdByUid(participantIdByUid, tr.assigneeParticipantUid);
    const mapKey = migrationUidKey(tr.territoryUid);
    const existingId = Object.hasOwn(existingTerritories, mapKey)
      ? existingTerritories[mapKey]
      : undefined;
    if (typeof existingId === "number") {
      const targetId = existingId;
      writeTasks.push(async () => {
        await db.territories.update(targetId, {
          territoryUid: tr.territoryUid,
          code: tr.code,
          label: tr.label,
          category: tr.category,
          assigneeParticipantId: assigneeId ?? undefined,
          assigneeName: tr.assigneeName ?? undefined,
          checkedOutDate: tr.checkedOutDate ?? undefined,
          dueDate: tr.dueDate ?? undefined,
          lastWorkedDate: tr.lastWorkedDate ?? undefined,
          notes: tr.notes ?? undefined,
          updatedAt,
        });
        counts.territories.updated += 1;
      });
    } else {
      writeTasks.push(async () => {
        await db.territories.create({
          territoryUid: tr.territoryUid,
          code: tr.code,
          label: tr.label,
          category: tr.category,
          assigneeParticipantId: assigneeId ?? undefined,
          assigneeName: tr.assigneeName ?? undefined,
          checkedOutDate: tr.checkedOutDate ?? undefined,
          dueDate: tr.dueDate ?? undefined,
          lastWorkedDate: tr.lastWorkedDate ?? undefined,
          notes: tr.notes ?? undefined,
          updatedAt,
        });
        counts.territories.created += 1;
      });
    }
  }

  // 7. fieldServiceArrangements -> field_service_arrangements
  for (let i = 0; i < uniqueArrangements.length; i += 1) {
    const f = uniqueArrangements[i];
    if (!f) continue;
    const mapKey = migrationUidKey(f.arrangementUid);
    const existingId = Object.hasOwn(existingArrangements, mapKey)
      ? existingArrangements[mapKey]
      : undefined;
    if (typeof existingId === "number") {
      const targetId = existingId;
      writeTasks.push(async () => {
        await db.field_service_arrangements.update(targetId, {
          arrangementUid: f.arrangementUid,
          groupLabel: f.groupLabel,
          weekday: f.weekday,
          startTime: f.startTime,
          locationLabel: f.locationLabel,
          locationNotes: f.locationNotes ?? undefined,
          zoomUrl: f.zoomUrl ?? undefined,
          meetingType: f.meetingType,
          active: f.active,
          updatedAt,
        });
        counts.fieldServiceArrangements.updated += 1;
      });
    } else {
      writeTasks.push(async () => {
        await db.field_service_arrangements.create({
          arrangementUid: f.arrangementUid,
          groupLabel: f.groupLabel,
          weekday: f.weekday,
          startTime: f.startTime,
          locationLabel: f.locationLabel,
          locationNotes: f.locationNotes ?? undefined,
          zoomUrl: f.zoomUrl ?? undefined,
          meetingType: f.meetingType,
          active: f.active,
          updatedAt,
        });
        counts.fieldServiceArrangements.created += 1;
      });
    }
  }

  // 8. groupVisits -> group_visits
  for (let i = 0; i < uniqueVisits.length; i += 1) {
    const g = uniqueVisits[i];
    if (!g) continue;
    const overseerId = lookupIdByUid(participantIdByUid, g.overseerParticipantUid);
    const mapKey = migrationUidKey(g.visitUid);
    const existingId = Object.hasOwn(existingVisits, mapKey) ? existingVisits[mapKey] : undefined;
    if (typeof existingId === "number") {
      const targetId = existingId;
      writeTasks.push(async () => {
        await db.group_visits.update(targetId, {
          visitUid: g.visitUid,
          groupLabel: g.groupLabel,
          visitDate: g.visitDate,
          endDate: g.endDate ?? undefined,
          overseerParticipantId: overseerId ?? undefined,
          overseerName: g.overseerName ?? undefined,
          status: g.status,
          notes: g.notes ?? undefined,
          updatedAt,
        });
        counts.groupVisits.updated += 1;
      });
    } else {
      writeTasks.push(async () => {
        await db.group_visits.create({
          visitUid: g.visitUid,
          groupLabel: g.groupLabel,
          visitDate: g.visitDate,
          endDate: g.endDate ?? undefined,
          overseerParticipantId: overseerId ?? undefined,
          overseerName: g.overseerName ?? undefined,
          status: g.status,
          notes: g.notes ?? undefined,
          updatedAt,
        });
        counts.groupVisits.created += 1;
      });
    }
  }

  // Step 4: Execute all write tasks in bounded parallel waves of MIGRATION_UPSERT_CHUNK_SIZE (25).
  await runMigrationWriteChunks(writeTasks, MIGRATION_UPSERT_CHUNK_SIZE);

  return counts;
}

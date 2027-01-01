import type { SystemDb } from "spacepress/server";
import {
  chunkUids,
  hasMigrationUid,
  migrationUidKey,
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

interface ExtendedModuleCounts {
  created: number;
  updated: number;
  skipped: number;
}

type IndexedRowWriter = (index: number) => Promise<boolean>;

interface UpsertExtendedRecordsOptions {
  keys: string[];
  fetchChunk: (
    chunk: string[],
  ) => Promise<Array<{ key: string; updateAt: IndexedRowWriter }>>;
  createAt: IndexedRowWriter;
}

async function upsertExtendedRecords(
  opts: UpsertExtendedRecordsOptions,
): Promise<ExtendedModuleCounts> {
  const counts: ExtendedModuleCounts = { created: 0, updated: 0, skipped: 0 };
  if (opts.keys.length === 0) return counts;

  const existing: Record<string, IndexedRowWriter> = {};
  const chunks = chunkUids(opts.keys);
  for (let c = 0; c < chunks.length; c += 1) {
    const chunk = chunks[c];
    if (!chunk) continue;
    const found = await opts.fetchChunk(chunk);
    for (let j = 0; j < found.length; j += 1) {
      const row = found[j];
      if (row) existing[migrationUidKey(row.key)] = row.updateAt;
    }
  }

  const seen: Record<string, true> = {};
  for (let i = 0; i < opts.keys.length; i += 1) {
    const key = opts.keys[i];
    if (key === undefined) continue;
    if (hasMigrationUid(seen, key)) continue;
    const mapKey = migrationUidKey(key);
    seen[mapKey] = true;

    const updater = Object.hasOwn(existing, mapKey) ? existing[mapKey] : undefined;
    if (updater !== undefined) {
      const wrote = await updater(i);
      if (wrote) {
        counts.updated += 1;
      } else {
        counts.skipped += 1;
      }
    } else {
      const wrote = await opts.createAt(i);
      if (wrote) {
        counts.created += 1;
      } else {
        counts.skipped += 1;
      }
    }
  }

  return counts;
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

  // 1. fieldServiceReports -> service_reports
  const buildReportPayload = (r: MigrationFieldServiceReport) => {
    const participantId = lookupIdByUid(participantIdByUid, r.participantUid);
    if (participantId === null) return null;
    const submittedByParticipantId = lookupIdByUid(
      participantIdByUid,
      r.submittedByParticipantUid,
    );
    return {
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
    };
  };
  const fieldServiceReports = await upsertExtendedRecords({
    keys: extended.fieldServiceReports.map((r) => r.reportKey),
    fetchChunk: async (chunk: string[]) => {
      const found = await db.service_reports.list({
        where: { reportKey: { in: chunk } },
        limit: chunk.length,
      });
      return found.map((row) => ({
        key: row.reportKey,
        updateAt: async (index: number) => {
          const item = extended.fieldServiceReports[index];
          if (!item) return false;
          const payload = buildReportPayload(item);
          if (payload === null) return false;
          await db.service_reports.update(row.id, payload);
          return true;
        },
      }));
    },
    createAt: async (index: number) => {
      const item = extended.fieldServiceReports[index];
      if (!item) return false;
      const payload = buildReportPayload(item);
      if (payload === null) return false;
      await db.service_reports.create(payload);
      return true;
    },
  });

  // 2. meetingAttendance -> attendance_records
  const buildAttendancePayload = (a: MigrationAttendanceRecord) => ({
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
  const meetingAttendance = await upsertExtendedRecords({
    keys: extended.meetingAttendance.map((a) => a.recordKey),
    fetchChunk: async (chunk: string[]) => {
      const found = await db.attendance_records.list({
        where: { recordKey: { in: chunk } },
        limit: chunk.length,
      });
      return found.map((row) => ({
        key: row.recordKey,
        updateAt: async (index: number) => {
          const item = extended.meetingAttendance[index];
          if (!item) return false;
          await db.attendance_records.update(row.id, buildAttendancePayload(item));
          return true;
        },
      }));
    },
    createAt: async (index: number) => {
      const item = extended.meetingAttendance[index];
      if (!item) return false;
      await db.attendance_records.create(buildAttendancePayload(item));
      return true;
    },
  });

  // 3. notices -> notices
  const buildNoticePayload = (n: MigrationNotice) => {
    const authorParticipantId = lookupIdByUid(participantIdByUid, n.authorParticipantUid);
    return {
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
    };
  };
  const notices = await upsertExtendedRecords({
    keys: extended.notices.map((n) => n.noticeUid),
    fetchChunk: async (chunk: string[]) => {
      const found = await db.notices.list({
        where: { noticeUid: { in: chunk } },
        limit: chunk.length,
      });
      return found.map((row) => ({
        key: row.noticeUid,
        updateAt: async (index: number) => {
          const item = extended.notices[index];
          if (!item) return false;
          await db.notices.update(row.id, buildNoticePayload(item));
          return true;
        },
      }));
    },
    createAt: async (index: number) => {
      const item = extended.notices[index];
      if (!item) return false;
      await db.notices.create(buildNoticePayload(item));
      return true;
    },
  });

  // 4. specialEvents -> special_events
  const buildSpecialEventPayload = (e: MigrationSpecialEvent) => ({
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
  const specialEvents = await upsertExtendedRecords({
    keys: extended.specialEvents.map((e) => e.eventUid),
    fetchChunk: async (chunk: string[]) => {
      const found = await db.special_events.list({
        where: { eventUid: { in: chunk } },
        limit: chunk.length,
      });
      return found.map((row) => ({
        key: row.eventUid,
        updateAt: async (index: number) => {
          const item = extended.specialEvents[index];
          if (!item) return false;
          await db.special_events.update(row.id, buildSpecialEventPayload(item));
          return true;
        },
      }));
    },
    createAt: async (index: number) => {
      const item = extended.specialEvents[index];
      if (!item) return false;
      await db.special_events.create(buildSpecialEventPayload(item));
      return true;
    },
  });

  // 5. publicTalks -> public_talks
  const buildPublicTalkPayload = (t: MigrationPublicTalk) => {
    const chairmanId = lookupIdByUid(participantIdByUid, t.chairmanParticipantUid);
    const wtReaderId = lookupIdByUid(participantIdByUid, t.watchtowerReaderParticipantUid);
    const hostId = lookupIdByUid(participantIdByUid, t.hospitalityHostParticipantUid);
    return {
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
    };
  };
  const publicTalks = await upsertExtendedRecords({
    keys: extended.publicTalks.map((t) => t.talkUid),
    fetchChunk: async (chunk: string[]) => {
      const found = await db.public_talks.list({
        where: { talkUid: { in: chunk } },
        limit: chunk.length,
      });
      return found.map((row) => ({
        key: row.talkUid,
        updateAt: async (index: number) => {
          const item = extended.publicTalks[index];
          if (!item) return false;
          await db.public_talks.update(row.id, buildPublicTalkPayload(item));
          return true;
        },
      }));
    },
    createAt: async (index: number) => {
      const item = extended.publicTalks[index];
      if (!item) return false;
      await db.public_talks.create(buildPublicTalkPayload(item));
      return true;
    },
  });

  // 6. territories -> territories
  const buildTerritoryPayload = (tr: MigrationTerritory) => {
    const assigneeId = lookupIdByUid(participantIdByUid, tr.assigneeParticipantUid);
    return {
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
    };
  };
  const territories = await upsertExtendedRecords({
    keys: extended.territories.map((tr) => tr.territoryUid),
    fetchChunk: async (chunk: string[]) => {
      const found = await db.territories.list({
        where: { territoryUid: { in: chunk } },
        limit: chunk.length,
      });
      return found.map((row) => ({
        key: row.territoryUid,
        updateAt: async (index: number) => {
          const item = extended.territories[index];
          if (!item) return false;
          await db.territories.update(row.id, buildTerritoryPayload(item));
          return true;
        },
      }));
    },
    createAt: async (index: number) => {
      const item = extended.territories[index];
      if (!item) return false;
      await db.territories.create(buildTerritoryPayload(item));
      return true;
    },
  });

  // 7. fieldServiceArrangements -> field_service_arrangements
  const buildArrangementPayload = (f: MigrationFieldServiceArrangement) => ({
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
  const fieldServiceArrangements = await upsertExtendedRecords({
    keys: extended.fieldServiceArrangements.map((f) => f.arrangementUid),
    fetchChunk: async (chunk: string[]) => {
      const found = await db.field_service_arrangements.list({
        where: { arrangementUid: { in: chunk } },
        limit: chunk.length,
      });
      return found.map((row) => ({
        key: row.arrangementUid,
        updateAt: async (index: number) => {
          const item = extended.fieldServiceArrangements[index];
          if (!item) return false;
          await db.field_service_arrangements.update(row.id, buildArrangementPayload(item));
          return true;
        },
      }));
    },
    createAt: async (index: number) => {
      const item = extended.fieldServiceArrangements[index];
      if (!item) return false;
      await db.field_service_arrangements.create(buildArrangementPayload(item));
      return true;
    },
  });

  // 8. groupVisits -> group_visits
  const buildGroupVisitPayload = (g: MigrationGroupVisit) => {
    const overseerId = lookupIdByUid(participantIdByUid, g.overseerParticipantUid);
    return {
      visitUid: g.visitUid,
      groupLabel: g.groupLabel,
      visitDate: g.visitDate,
      endDate: g.endDate ?? undefined,
      overseerParticipantId: overseerId ?? undefined,
      overseerName: g.overseerName ?? undefined,
      status: g.status,
      notes: g.notes ?? undefined,
      updatedAt,
    };
  };
  const groupVisits = await upsertExtendedRecords({
    keys: extended.groupVisits.map((g) => g.visitUid),
    fetchChunk: async (chunk: string[]) => {
      const found = await db.group_visits.list({
        where: { visitUid: { in: chunk } },
        limit: chunk.length,
      });
      return found.map((row) => ({
        key: row.visitUid,
        updateAt: async (index: number) => {
          const item = extended.groupVisits[index];
          if (!item) return false;
          await db.group_visits.update(row.id, buildGroupVisitPayload(item));
          return true;
        },
      }));
    },
    createAt: async (index: number) => {
      const item = extended.groupVisits[index];
      if (!item) return false;
      await db.group_visits.create(buildGroupVisitPayload(item));
      return true;
    },
  });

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

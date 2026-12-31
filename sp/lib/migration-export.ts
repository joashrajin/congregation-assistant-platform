import type { SystemDb } from "spacepress/server";
import { safeJsonParseStringArray } from "./hall-bridge";
import {
  type MigrationBundleV1,
  type MigrationDeferredModule,
  type MigrationMeetingPart,
  type MigrationMeetingWeek,
  type MigrationMobileDevice,
  type MigrationParticipant,
  type MigrationSourceSite,
} from "./migration-bundle";
import { hasAnyExtendedRows, serializeExtendedModulesFromRows } from "./migration-extended";

export interface MigrationExportResult {
  bundle: MigrationBundleV1;
  counts: {
    participants: number;
    meetingWeeks: number;
    meetingParts: number;
    mobileDevices: number;
    skippedRevokedDevices: number;
  };
}

/**
 * Exports the current Spacefast congregation database into the canonical
 * `clm-migration-v1` payload accepted by both Spacefast `/workspace/import`
 * and WordPress `Migration_Export` tooling.
 *
 * Security invariants:
 * - Never exports revoked devices, nonces, pairing grants, passwords, or raw tokens.
 * - Counts additional modules (reports, attendance, notices, talks, territories,
 *   push subscriptions, encrypted care/emergency records) in `deferredModules`
 *   so operators have a complete migration manifest without leaking encrypted
 *   key-bound ciphertext across different `CLM_DATA_KEY` origins.
 */
export async function buildMigrationBundleFromDb(
  db: SystemDb,
  nowIso?: string,
): Promise<MigrationExportResult> {
  const exportedAt = nowIso ?? new Date().toISOString();

  const [settingsRows, participantRows, weekRows, partRows] = await Promise.all([
    db.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.participants.list({ limit: 2000 }),
    db.meeting_weeks.list({ limit: 500 }),
    db.meeting_parts.list({ limit: 5000 }),
  ]);

  const [deviceRows, reportRows, attendanceRows, noticeRows] = await Promise.all([
    db.mobile_devices.list({ limit: 500 }),
    db.service_reports.list({ limit: 5000 }),
    db.attendance_records.list({ limit: 2000 }),
    db.notices.list({ limit: 500 }),
  ]);

  const [eventRows, talkRows, territoryRows, fsmRows] = await Promise.all([
    db.special_events.list({ limit: 500 }),
    db.public_talks.list({ limit: 500 }),
    db.territories.list({ limit: 500 }),
    db.field_service_arrangements.list({ limit: 200 }),
  ]);

  const [visitRows, pushRows, shepRows, emergRows] = await Promise.all([
    db.group_visits.list({ limit: 200 }),
    db.push_subscriptions.list({ limit: 500 }),
    db.shepherding_calls.list({ limit: 500 }),
    db.emergency_families.list({ limit: 500 }),
  ]);

  const settings = settingsRows[0];
  const sourceSite: MigrationSourceSite = {
    congregationName: settings ? settings.congregationName : "Congregation",
    timezone: settings ? settings.timezone : "Africa/Johannesburg",
    midweekMeetingDay: settings ? settings.midweekMeetingDay : "thursday",
    weekendMeetingDay: settings ? settings.weekendMeetingDay : "sunday",
    publicTalkLabel: settings ? settings.publicTalkLabel : "Public talk",
    privacyNoticeEnabled: settings ? settings.privacyNoticeEnabled : false,
    privacyNoticeRevision: settings ? settings.privacyNoticeRevision : 1,
    privacyNoticeText: settings ? (settings.privacyNoticeText ?? null) : null,
    privacyNoticeButtonLabel: settings
      ? settings.privacyNoticeButtonLabel
      : "I have read and understand",
  };

  const participantUidById: Record<string, string> = {};
  const participants: MigrationParticipant[] = [];
  for (let i = 0; i < participantRows.length; i += 1) {
    const p = participantRows[i];
    if (!p) continue;
    participantUidById[String(p.id)] = p.participantUid;
    participants.push({
      participantUid: p.participantUid,
      displayName: p.displayName,
      groupLabel: p.groupLabel ?? null,
      roleKind: p.roleKind,
      active: p.active,
      privacyNoticeRevisionAck: p.privacyNoticeRevisionAck,
    });
  }

  const weekUidById: Record<string, string> = {};
  const meetingWeeks: MigrationMeetingWeek[] = [];
  for (let i = 0; i < weekRows.length; i += 1) {
    const w = weekRows[i];
    if (!w) continue;
    weekUidById[String(w.id)] = w.weekUid;
    meetingWeeks.push({
      weekUid: w.weekUid,
      weekDate: w.weekDate,
      bibleReading: w.bibleReading ?? null,
      meetingDate: w.meetingDate,
      weekendDate: w.weekendDate,
      scheduleMonth: w.scheduleMonth,
      cancelled: w.cancelled,
      circuitVisit: w.circuitVisit,
      rescheduled: w.rescheduled,
      archived: w.archived,
      rowVersion: w.rowVersion,
    });
  }

  const meetingParts: MigrationMeetingPart[] = [];
  for (let i = 0; i < partRows.length; i += 1) {
    const pt = partRows[i];
    if (!pt) continue;
    const weekUid = Object.hasOwn(weekUidById, String(pt.weekId))
      ? weekUidById[String(pt.weekId)] ?? ""
      : "";
    if (weekUid === "") continue;
    const assignedKey =
      pt.assignedParticipantId !== null && pt.assignedParticipantId !== undefined
        ? String(pt.assignedParticipantId)
        : "";
    const assistantKey =
      pt.assistantParticipantId !== null && pt.assistantParticipantId !== undefined
        ? String(pt.assistantParticipantId)
        : "";
    const assignedParticipantUid =
      assignedKey !== "" && Object.hasOwn(participantUidById, assignedKey)
        ? participantUidById[assignedKey] ?? null
        : null;
    const assistantParticipantUid =
      assistantKey !== "" && Object.hasOwn(participantUidById, assistantKey)
        ? participantUidById[assistantKey] ?? null
        : null;

    meetingParts.push({
      partUid: pt.partUid,
      weekUid,
      section: pt.section,
      partNumber: pt.partNumber,
      title: pt.title,
      duration: pt.duration ?? null,
      partType: pt.partType,
      requiresAssistant: pt.requiresAssistant,
      assignedParticipantUid,
      assistantParticipantUid,
    });
  }

  const mobileDevices: MigrationMobileDevice[] = [];
  let skippedRevokedDevices = 0;
  for (let i = 0; i < deviceRows.length; i += 1) {
    const d = deviceRows[i];
    if (!d) continue;
    if (d.revokedAt) {
      skippedRevokedDevices += 1;
      continue;
    }
    const pKey = String(d.participantId);
    const participantUid = Object.hasOwn(participantUidById, pKey)
      ? participantUidById[pKey] ?? ""
      : "";
    if (participantUid === "") continue;
    const scopes = safeJsonParseStringArray(d.scopesJson);
    mobileDevices.push({
      deviceUid: d.deviceUid,
      participantUid,
      mode: d.mode,
      platform: d.platform,
      deviceName: d.deviceName,
      appVersion: d.appVersion,
      publicKeySpkiB64: d.publicKeySpkiB64,
      scopes,
      accessTokenHash: d.accessTokenHash,
      accessExpiresAt: d.accessExpiresAt,
      refreshTokenHash: d.refreshTokenHash,
      refreshExpiresAt: d.refreshExpiresAt,
      inboxVersionTokenHash: d.inboxVersionTokenHash ?? null,
      lastSeenAt: d.lastSeenAt ?? null,
    });
  }

  const deferredEntries: MigrationDeferredModule[] = [
    { module: "field_service_reports", count: reportRows.length },
    { module: "meeting_attendance", count: attendanceRows.length },
    { module: "notices", count: noticeRows.length },
    { module: "special_events", count: eventRows.length },
    { module: "public_talks", count: talkRows.length },
    { module: "territories", count: territoryRows.length },
    { module: "field_service_arrangements", count: fsmRows.length },
    { module: "group_visits", count: visitRows.length },
    { module: "web_push_subscriptions", count: pushRows.length },
    { module: "shepherding_calls_encrypted", count: shepRows.length },
    { module: "emergency_records_encrypted", count: emergRows.length },
  ];
  const deferredModules: MigrationDeferredModule[] = [];
  for (let i = 0; i < deferredEntries.length; i += 1) {
    const entry = deferredEntries[i];
    if (entry && entry.count > 0) {
      deferredModules.push(entry);
    }
  }

  const extended = serializeExtendedModulesFromRows(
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

  const bundle: MigrationBundleV1 = {
    schemaVersion: 1,
    exportedAt,
    sourceSite,
    participants,
    meetingWeeks,
    meetingParts,
    mobileDevices,
    deferredModules,
  };
  if (hasAnyExtendedRows(extended)) {
    bundle.extended = extended;
  }

  return {
    bundle,
    counts: {
      participants: participants.length,
      meetingWeeks: meetingWeeks.length,
      meetingParts: meetingParts.length,
      mobileDevices: mobileDevices.length,
      skippedRevokedDevices,
    },
  };
}

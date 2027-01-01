import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { SystemDb } from "spacepress/server";
import {
  decryptAndValidateMigrationBundle,
  encryptMigrationBundle,
  type MigrationBundleV1,
} from "../sp/lib/migration-bundle";
import { buildMigrationBundleFromDb } from "../sp/lib/migration-export";
import {
  applyMigrationExtendedModules,
  exportMigrationExtendedModules,
} from "../sp/lib/migration-extended";

type Row = Record<string, unknown> & { id: number };

function makeInMemoryDb(seed: Record<string, Row[]> = {}) {
  const store: Record<string, Row[]> = {};
  const nextId: Record<string, number> = {};
  for (const [table, rows] of Object.entries(seed)) {
    store[table] = rows.map((r) => ({ ...r }));
    let max = 0;
    for (const r of rows) {
      if (r.id > max) max = r.id;
    }
    nextId[table] = max + 1;
  }
  const queriedTables: string[] = [];

  const db = new Proxy(
    {},
    {
      get: (_t, table: string) => ({
        list: async (opts?: { where?: Record<string, unknown>; limit?: number }) => {
          queriedTables.push(table);
          const rows = (store[table] ?? []).filter((r) => {
            if (!opts?.where) return true;
            return Object.entries(opts.where).every(([k, v]) => {
              if (v !== null && typeof v === "object" && "in" in v) {
                const list = (v as { in: unknown[] }).in;
                return list.includes(r[k]);
              }
              return r[k] === v;
            });
          });
          return rows.slice(0, opts?.limit ?? rows.length).map((r) => ({ ...r }));
        },
        create: async (data: Record<string, unknown>) => {
          const list = store[table] ?? [];
          const id = nextId[table] ?? 1;
          nextId[table] = id + 1;
          const row: Row = { ...data, id };
          list.push(row);
          store[table] = list;
          return { ...row };
        },
        update: async (id: number, data: Record<string, unknown>) => {
          const list = store[table] ?? [];
          const idx = list.findIndex((r) => r.id === id);
          if (idx === -1) throw new Error(`Row ${String(id)} not found in ${table}`);
          const merged: Row = { ...list[idx], ...data, id };
          list[idx] = merged;
          return { ...merged };
        },
      }),
    },
  ) as unknown as SystemDb;

  return { db, store, queriedTables };
}

function makeBaseBundle(): MigrationBundleV1 {
  return {
    schemaVersion: 1,
    exportedAt: "2026-12-31T12:00:00.000Z",
    sourceSite: {
      congregationName: "Harborview Example",
      timezone: "Africa/Johannesburg",
      midweekMeetingDay: "thursday",
      weekendMeetingDay: "sunday",
      publicTalkLabel: "Public talk",
      privacyNoticeEnabled: false,
      privacyNoticeRevision: 1,
      privacyNoticeText: null,
      privacyNoticeButtonLabel: "I have read and understand",
    },
    participants: [
      {
        participantUid: "part_alpha_01",
        displayName: "Alex Example",
        groupLabel: "Group 1",
        roleKind: "coordinator",
        active: true,
        privacyNoticeRevisionAck: 1,
      },
      {
        participantUid: "part_beta_002",
        displayName: "Sam Example",
        groupLabel: "Group 1",
        roleKind: "elder",
        active: true,
        privacyNoticeRevisionAck: 1,
      },
    ],
    meetingWeeks: [],
    meetingParts: [],
    mobileDevices: [],
    deferredModules: [{ module: "web_push_subscriptions", count: 3 }],
  };
}

describe("clm-migration-v1 extended modules", () => {
  it("stays 100% backwards-compatible with bundles that omit extended", () => {
    const key = randomBytes(32).toString("hex");
    const envelope = encryptMigrationBundle(makeBaseBundle(), key);
    const decoded = decryptAndValidateMigrationBundle(envelope, key);
    expect(decoded.extended).toBeUndefined();
    expect(decoded.participants).toHaveLength(2);
    expect(decoded.deferredModules).toEqual([{ module: "web_push_subscriptions", count: 3 }]);
  });

  it("round-trips all 8 non-encrypted modules through export -> encrypt -> decrypt -> import and is idempotent", async () => {
    const source = makeInMemoryDb({
      workspace_settings: [
        {
          id: 1,
          singletonKey: "default",
          congregationName: "Harborview Example",
          timezone: "Africa/Johannesburg",
          midweekMeetingDay: "thursday",
          weekendMeetingDay: "sunday",
          publicTalkLabel: "Public talk",
          privacyNoticeEnabled: false,
          privacyNoticeRevision: 1,
          privacyNoticeText: null,
          privacyNoticeButtonLabel: "I have read and understand",
        },
      ],
      participants: [
        { id: 10, participantUid: "part_alpha_01", displayName: "Alex Example", groupLabel: "Group 1", roleKind: "coordinator", active: true, privacyNoticeRevisionAck: 1 },
        { id: 20, participantUid: "part_beta_002", displayName: "Sam Example", groupLabel: "Group 1", roleKind: "elder", active: true, privacyNoticeRevisionAck: 1 },
      ],
      service_reports: [
        {
          id: 1,
          reportKey: "rep_2026_12_alpha",
          participantId: 10,
          participantUid: "part_alpha_01",
          month: 12,
          year: 2026,
          sharedInMinistry: true,
          bibleStudies: 2,
          auxiliaryPioneer: false,
          hoursTenths: null,
          creditHoursTenths: null,
          remarks: "Active month",
          submittedBy: "leader",
          submittedByParticipantId: 20,
          locked: true,
        },
      ],
      attendance_records: [
        {
          id: 1,
          recordKey: "att_20261224_mw",
          weekStart: "2026-12-21",
          kind: "midweek",
          meetingDate: "2026-12-24",
          attendance: 82,
          inPersonAttendance: 70,
          onlineAttendance: 12,
          skipped: false,
          skipReason: null,
          circuitVisit: false,
        },
      ],
      notices: [
        {
          id: 1,
          noticeUid: "not_0001",
          title: "Schedule Notice",
          body: "Updated cleaning rota posted.",
          category: "schedules",
          isPinned: true,
          isStanding: false,
          audienceType: "all",
          audienceGroupLabel: null,
          authorParticipantId: 20,
          authorName: "Sam Example",
          expiresAt: "2027-01-31 23:59:59",
          turnedOffAt: null,
          revision: "rev_12345678",
        },
      ],
      special_events: [
        {
          id: 1,
          eventUid: "evt_0001",
          eventType: "circuit-visit",
          label: "Circuit Overseer Visit",
          startDate: "2027-02-02",
          endDate: "2027-02-07",
          notes: "Bring songbooks",
          circuitOverseerName: "Visitor Name",
          serviceTalkTitle: "Keep On the Watch",
          closingSongNumber: 42,
          publicTalkTitle: null,
          concludingTalkTitle: null,
          weekendClosingSongNumber: null,
          cancelsMidweek: false,
          cancelsWeekend: false,
        },
      ],
      public_talks: [
        {
          id: 1,
          talkUid: "talk_0001",
          talkDate: "2027-01-10",
          outlineNumber: 12,
          title: "Example Outline",
          songNumber: 101,
          speakerName: "Speaker One",
          speakerCongregation: "Valley Example",
          chairmanParticipantId: 20,
          chairmanName: "Sam Example",
          watchtowerReaderParticipantId: 10,
          watchtowerReaderName: "Alex Example",
          hospitalityGroup: "Group 1",
          hospitalityHostName: "Alex Example",
          hospitalityHostParticipantId: 10,
          notes: null,
          isDraft: false,
        },
      ],
      territories: [
        {
          id: 1,
          territoryUid: "terr_0001",
          code: "T-01",
          label: "North Block",
          category: "residential",
          assigneeParticipantId: 10,
          assigneeName: "Alex Example",
          checkedOutDate: "2026-11-01",
          dueDate: "2027-03-01",
          lastWorkedDate: "2026-12-10",
          notes: "Complete soon",
        },
      ],
      field_service_arrangements: [
        {
          id: 1,
          arrangementUid: "fsm_0001",
          groupLabel: "Group 1",
          weekday: 6,
          startTime: "09:00",
          locationLabel: "Kingdom Hall",
          locationNotes: "Side entrance",
          zoomUrl: null,
          meetingType: "weekend",
          active: true,
        },
      ],
      group_visits: [
        {
          id: 1,
          visitUid: "gvis_0001",
          groupLabel: "Group 1",
          visitDate: "2027-01-15",
          endDate: "2027-01-17",
          overseerParticipantId: 20,
          overseerName: "Sam Example",
          status: "scheduled",
          notes: "Mid-month visit",
        },
      ],
      // Encrypted / sensitive tables must NEVER be exported into extended
      shepherding_calls: [{ id: 1, callUid: "call_01", notesEncrypted: "secret_shep_ciphertext" }],
      emergency_families: [{ id: 1, familyUid: "fam_01", recordEncrypted: "secret_emerg_ciphertext" }],
      push_subscriptions: [{ id: 1, deviceUid: "dev_01", endpoint: "https://push.example/secret", authSecret: "raw_push_auth" }],
    });

    const exported = await buildMigrationBundleFromDb(source.db, "2026-12-31T12:00:00.000Z");
    expect(exported.bundle.extended).toBeDefined();

    const transferKey = randomBytes(32).toString("hex");
    const envelope = encryptMigrationBundle(exported.bundle, transferKey);
    expect(envelope).not.toContain("secret_shep_ciphertext");
    expect(envelope).not.toContain("secret_emerg_ciphertext");
    expect(envelope).not.toContain("raw_push_auth");

    const decoded = decryptAndValidateMigrationBundle(envelope, transferKey);
    expect(decoded.extended).toBeDefined();
    if (!decoded.extended) throw new Error("expected extended modules");

    expect(decoded.extended.fieldServiceReports).toHaveLength(1);
    expect(decoded.extended.meetingAttendance).toHaveLength(1);
    expect(decoded.extended.notices).toHaveLength(1);
    expect(decoded.extended.specialEvents).toHaveLength(1);
    expect(decoded.extended.publicTalks).toHaveLength(1);
    expect(decoded.extended.territories).toHaveLength(1);
    expect(decoded.extended.fieldServiceArrangements).toHaveLength(1);
    expect(decoded.extended.groupVisits).toHaveLength(1);

    // Import into a destination DB with DIFFERENT local participant IDs (101, 202)
    const dest = makeInMemoryDb();
    const idMap: Record<string, number> = {
      part_alpha_01: 101,
      part_beta_002: 202,
    };

    const firstApply = await applyMigrationExtendedModules(
      dest.db,
      decoded.extended,
      idMap,
      "2026-12-31T13:00:00.000Z",
    );
    expect(firstApply.fieldServiceReports).toEqual({ created: 1, updated: 0, skipped: 0 });
    expect(firstApply.meetingAttendance).toEqual({ created: 1, updated: 0, skipped: 0 });
    expect(firstApply.notices).toEqual({ created: 1, updated: 0, skipped: 0 });
    expect(firstApply.specialEvents).toEqual({ created: 1, updated: 0, skipped: 0 });
    expect(firstApply.publicTalks).toEqual({ created: 1, updated: 0, skipped: 0 });
    expect(firstApply.territories).toEqual({ created: 1, updated: 0, skipped: 0 });
    expect(firstApply.fieldServiceArrangements).toEqual({ created: 1, updated: 0, skipped: 0 });
    expect(firstApply.groupVisits).toEqual({ created: 1, updated: 0, skipped: 0 });

    // Verify participantUid -> local participantId remapping
    expect(dest.store.service_reports?.[0]?.participantId).toBe(101);
    expect(dest.store.service_reports?.[0]?.submittedByParticipantId).toBe(202);
    expect(dest.store.notices?.[0]?.authorParticipantId).toBe(202);
    expect(dest.store.public_talks?.[0]?.chairmanParticipantId).toBe(202);
    expect(dest.store.public_talks?.[0]?.watchtowerReaderParticipantId).toBe(101);
    expect(dest.store.territories?.[0]?.assigneeParticipantId).toBe(101);
    expect(dest.store.group_visits?.[0]?.overseerParticipantId).toBe(202);

    // Idempotent re-import
    const secondApply = await applyMigrationExtendedModules(
      dest.db,
      decoded.extended,
      idMap,
      "2026-12-31T14:00:00.000Z",
    );
    expect(secondApply.fieldServiceReports).toEqual({ created: 0, updated: 1, skipped: 0 });
    expect(secondApply.meetingAttendance).toEqual({ created: 0, updated: 1, skipped: 0 });
    expect(secondApply.notices).toEqual({ created: 0, updated: 1, skipped: 0 });
    expect(secondApply.specialEvents).toEqual({ created: 0, updated: 1, skipped: 0 });
    expect(secondApply.publicTalks).toEqual({ created: 0, updated: 1, skipped: 0 });
    expect(secondApply.territories).toEqual({ created: 0, updated: 1, skipped: 0 });
    expect(secondApply.fieldServiceArrangements).toEqual({ created: 0, updated: 1, skipped: 0 });
    expect(secondApply.groupVisits).toEqual({ created: 0, updated: 1, skipped: 0 });
    expect(dest.store.service_reports).toHaveLength(1);
    expect(dest.store.public_talks).toHaveLength(1);
  });

  it("never queries encrypted or push tables in exportMigrationExtendedModules", async () => {
    const { db, queriedTables } = makeInMemoryDb();
    await exportMigrationExtendedModules(db, {});
    expect(queriedTables).not.toContain("shepherding_calls");
    expect(queriedTables).not.toContain("emergency_families");
    expect(queriedTables).not.toContain("push_subscriptions");
    expect(queriedTables).not.toContain("mobile_devices");
    expect(queriedTables).not.toContain("mobile_request_nonces");
  });

  it("rejects duplicate keys, unknown participantUids, and arrays exceeding max caps", () => {
    const key = randomBytes(32).toString("hex");

    const dupBundle = makeBaseBundle();
    dupBundle.extended = {
      fieldServiceReports: [],
      meetingAttendance: [
        { recordKey: "att_dup_0001", weekStart: "2026-12-21", kind: "midweek", meetingDate: "2026-12-24", attendance: 50, inPersonAttendance: 40, onlineAttendance: 10, skipped: false, skipReason: null, circuitVisit: false },
        { recordKey: "att_dup_0001", weekStart: "2026-12-28", kind: "midweek", meetingDate: "2026-12-31", attendance: 55, inPersonAttendance: 45, onlineAttendance: 10, skipped: false, skipReason: null, circuitVisit: false },
      ],
      notices: [],
      specialEvents: [],
      publicTalks: [],
      territories: [],
      fieldServiceArrangements: [],
      groupVisits: [],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(encryptMigrationBundle(dupBundle, key), key),
    ).toThrow(/Duplicate recordKey/);

    const badRefBundle = makeBaseBundle();
    badRefBundle.extended = {
      fieldServiceReports: [
        {
          reportKey: "rep_bad_ref_1",
          participantUid: "part_unknown_99",
          month: 12,
          year: 2026,
          sharedInMinistry: true,
          bibleStudies: 0,
          auxiliaryPioneer: false,
          hoursTenths: null,
          creditHoursTenths: null,
          remarks: null,
          submittedBy: "self",
          submittedByParticipantUid: null,
          locked: false,
        },
      ],
      meetingAttendance: [],
      notices: [],
      specialEvents: [],
      publicTalks: [],
      territories: [],
      fieldServiceArrangements: [],
      groupVisits: [],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(encryptMigrationBundle(badRefBundle, key), key),
    ).toThrow(/unknown participantUid/);

    const overCapBundle = makeBaseBundle();
    overCapBundle.extended = {
      fieldServiceReports: [],
      meetingAttendance: [],
      notices: [],
      specialEvents: [],
      publicTalks: [],
      territories: [],
      fieldServiceArrangements: [],
      groupVisits: Array.from({ length: 201 }, (_v, idx) => ({
        visitUid: `gvis_${String(idx).padStart(4, "0")}`,
        groupLabel: "Group 1",
        visitDate: "2027-01-15",
        endDate: null,
        overseerParticipantUid: null,
        overseerName: null,
        status: "scheduled" as const,
        notes: null,
      })),
    };
    expect(() =>
      decryptAndValidateMigrationBundle(encryptMigrationBundle(overCapBundle, key), key),
    ).toThrow(/exceeds maximum of 200/);
  });

  it("issues no database queries when all extended module arrays are empty", async () => {
    const dest = makeInMemoryDb();
    const counts = await applyMigrationExtendedModules(
      dest.db,
      {
        fieldServiceReports: [],
        meetingAttendance: [],
        notices: [],
        specialEvents: [],
        publicTalks: [],
        territories: [],
        fieldServiceArrangements: [],
        groupVisits: [],
      },
      { part_alpha_01: 101 },
      "2026-12-31T15:00:00.000Z",
    );

    const zero = { created: 0, updated: 0, skipped: 0 };
    expect(counts).toEqual({
      fieldServiceReports: zero,
      meetingAttendance: zero,
      notices: zero,
      specialEvents: zero,
      publicTalks: zero,
      territories: zero,
      fieldServiceArrangements: zero,
      groupVisits: zero,
    });
    expect(dest.queriedTables).toEqual([]);
  });

  it("deduplicates in-batch duplicate keys and skips fieldServiceReports with unknown participantUid once", async () => {
    const dest = makeInMemoryDb();
    const counts = await applyMigrationExtendedModules(
      dest.db,
      {
        fieldServiceReports: [
          {
            reportKey: "rep_unknown_01",
            participantUid: "part_missing_99",
            month: 12,
            year: 2026,
            sharedInMinistry: true,
            bibleStudies: 1,
            auxiliaryPioneer: false,
            hoursTenths: null,
            creditHoursTenths: null,
            remarks: "First missing",
            submittedBy: "self",
            submittedByParticipantUid: null,
            locked: false,
          },
          {
            reportKey: "rep_unknown_01",
            participantUid: "part_missing_99",
            month: 12,
            year: 2026,
            sharedInMinistry: true,
            bibleStudies: 2,
            auxiliaryPioneer: false,
            hoursTenths: null,
            creditHoursTenths: null,
            remarks: "Duplicate missing",
            submittedBy: "self",
            submittedByParticipantUid: null,
            locked: false,
          },
          {
            reportKey: "rep_valid_01",
            participantUid: "part_alpha_01",
            month: 12,
            year: 2026,
            sharedInMinistry: true,
            bibleStudies: 3,
            auxiliaryPioneer: false,
            hoursTenths: null,
            creditHoursTenths: null,
            remarks: "First valid",
            submittedBy: "self",
            submittedByParticipantUid: null,
            locked: false,
          },
          {
            reportKey: "rep_valid_01",
            participantUid: "part_alpha_01",
            month: 12,
            year: 2026,
            sharedInMinistry: true,
            bibleStudies: 9,
            auxiliaryPioneer: true,
            hoursTenths: null,
            creditHoursTenths: null,
            remarks: "Duplicate valid",
            submittedBy: "self",
            submittedByParticipantUid: null,
            locked: true,
          },
        ],
        meetingAttendance: [
          {
            recordKey: "att_dup_batch",
            weekStart: "2026-12-21",
            kind: "midweek",
            meetingDate: "2026-12-24",
            attendance: 75,
            inPersonAttendance: 60,
            onlineAttendance: 15,
            skipped: false,
            skipReason: null,
            circuitVisit: false,
          },
          {
            recordKey: "att_dup_batch",
            weekStart: "2026-12-21",
            kind: "midweek",
            meetingDate: "2026-12-24",
            attendance: 99,
            inPersonAttendance: 80,
            onlineAttendance: 19,
            skipped: false,
            skipReason: null,
            circuitVisit: true,
          },
        ],
        notices: [],
        specialEvents: [],
        publicTalks: [],
        territories: [],
        fieldServiceArrangements: [],
        groupVisits: [],
      },
      { part_alpha_01: 101 },
      "2026-12-31T16:00:00.000Z",
    );

    expect(counts.fieldServiceReports).toEqual({ created: 1, updated: 0, skipped: 1 });
    expect(counts.meetingAttendance).toEqual({ created: 1, updated: 0, skipped: 0 });
    expect(dest.store.service_reports).toHaveLength(1);
    expect(dest.store.service_reports?.[0]?.remarks).toBe("First valid");
    expect(dest.store.attendance_records).toHaveLength(1);
    expect(dest.store.attendance_records?.[0]?.attendance).toBe(75);
  });
});

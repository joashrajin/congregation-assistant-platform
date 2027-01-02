import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { SystemDb } from "spacepress/server";
import {
  MIGRATION_UID_QUERY_CHUNK_SIZE,
  MIGRATION_UPSERT_CHUNK_SIZE,
  decryptAndValidateMigrationBundle,
  encryptMigrationBundle,
  type MigrationBundleV1,
  type MigrationExtendedModules,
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
        count: async (opts?: { where?: Record<string, unknown> }) => {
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
          return rows.length;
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
});

interface ListCallRecord {
  table: string;
  where?: Record<string, unknown>;
  limit?: number;
  columns?: Record<string, boolean>;
}

interface ExtendedDbMetrics {
  totalWaves: number;
  readWaves: number;
  writeWaves: number;
  maxInFlightReads: number;
  maxInFlightWrites: number;
  listCalls: ListCallRecord[];
  countCalls: { table: string; where?: Record<string, unknown> }[];
  writeCalls: { table: string; op: "create" | "update"; wave: number }[];
}

function makeInstrumentedExtendedDb(seed: Record<string, Row[]> = {}) {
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

  let inFlight = 0;
  let inFlightReads = 0;
  let inFlightWrites = 0;

  const metrics: ExtendedDbMetrics = {
    totalWaves: 0,
    readWaves: 0,
    writeWaves: 0,
    maxInFlightReads: 0,
    maxInFlightWrites: 0,
    listCalls: [],
    countCalls: [],
    writeCalls: [],
  };

  async function runOp<T>(
    kind: "read" | "write",
    table: string,
    op: "list" | "count" | "create" | "update",
    fn: () => T,
  ): Promise<T> {
    if (inFlight === 0) {
      metrics.totalWaves += 1;
      if (kind === "read") {
        metrics.readWaves += 1;
      } else {
        metrics.writeWaves += 1;
      }
    }
    const currentWave = metrics.totalWaves;
    inFlight += 1;
    if (kind === "read") {
      inFlightReads += 1;
      if (inFlightReads > metrics.maxInFlightReads) {
        metrics.maxInFlightReads = inFlightReads;
      }
    } else {
      inFlightWrites += 1;
      if (inFlightWrites > metrics.maxInFlightWrites) {
        metrics.maxInFlightWrites = inFlightWrites;
      }
      metrics.writeCalls.push({ table, op: op as "create" | "update", wave: currentWave });
    }

    await new Promise<void>((resolve) => setImmediate(resolve));

    try {
      return fn();
    } finally {
      if (kind === "read") {
        inFlightReads -= 1;
      } else {
        inFlightWrites -= 1;
      }
      inFlight -= 1;
    }
  }

  const db = new Proxy(
    {},
    {
      get: (_t, table: string) => ({
        list: async (opts?: {
          where?: Record<string, unknown>;
          limit?: number;
          columns?: Record<string, boolean>;
        }) =>
          runOp("read", table, "list", () => {
            metrics.listCalls.push({
              table,
              where: opts?.where,
              limit: opts?.limit,
              columns: opts?.columns,
            });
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
            return rows.slice(0, opts?.limit ?? rows.length).map((r) => {
              if (!opts?.columns) return { ...r };
              const projected: Record<string, unknown> = {};
              for (const [col, enabled] of Object.entries(opts.columns)) {
                if (enabled && Object.hasOwn(r, col)) {
                  projected[col] = r[col];
                }
              }
              return projected;
            });
          }),
        count: async (opts?: { where?: Record<string, unknown> }) =>
          runOp("read", table, "count", () => {
            metrics.countCalls.push({ table, where: opts?.where });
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
            return rows.length;
          }),
        create: async (data: Record<string, unknown>) =>
          runOp("write", table, "create", () => {
            const list = store[table] ?? [];
            const id = nextId[table] ?? 1;
            nextId[table] = id + 1;
            const row: Row = { ...data, id };
            list.push(row);
            store[table] = list;
            return { ...row };
          }),
        update: async (id: number, data: Record<string, unknown>) =>
          runOp("write", table, "update", () => {
            const list = store[table] ?? [];
            const idx = list.findIndex((r) => r.id === id);
            if (idx === -1) throw new Error(`Row ${String(id)} not found in ${table}`);
            const merged: Row = { ...list[idx], ...data, id };
            list[idx] = merged;
            return { ...merged };
          }),
      }),
    },
  ) as unknown as SystemDb;

  return {
    db,
    store,
    metrics,
    resetMetrics() {
      metrics.totalWaves = 0;
      metrics.readWaves = 0;
      metrics.writeWaves = 0;
      metrics.maxInFlightReads = 0;
      metrics.maxInFlightWrites = 0;
      metrics.listCalls = [];
      metrics.countCalls = [];
      metrics.writeCalls = [];
    },
  };
}

function buildExtendedFixture(sizes: {
  reports: number;
  attendance: number;
  notices: number;
  events: number;
  talks: number;
  territories: number;
  arrangements: number;
  visits: number;
}): MigrationExtendedModules {
  const pad = (n: number) => String(n).padStart(4, "0");
  return {
    fieldServiceReports: Array.from({ length: sizes.reports }, (_v, i) => ({
      reportKey: `rep_${pad(i)}`,
      participantUid: i % 2 === 0 ? "part_alpha_01" : "part_beta_002",
      month: (i % 12) + 1,
      year: 2026,
      sharedInMinistry: true,
      bibleStudies: i % 3,
      auxiliaryPioneer: false,
      hoursTenths: null,
      creditHoursTenths: null,
      remarks: null,
      submittedBy: "self" as const,
      submittedByParticipantUid: "part_beta_002",
      locked: false,
    })),
    meetingAttendance: Array.from({ length: sizes.attendance }, (_v, i) => ({
      recordKey: `att_${pad(i)}`,
      weekStart: "2026-12-21",
      kind: i % 2 === 0 ? ("midweek" as const) : ("weekend" as const),
      meetingDate: "2026-12-24",
      attendance: 80 + (i % 20),
      inPersonAttendance: 65,
      onlineAttendance: 15,
      skipped: false,
      skipReason: null,
      circuitVisit: false,
    })),
    notices: Array.from({ length: sizes.notices }, (_v, i) => ({
      noticeUid: `not_${pad(i)}`,
      title: `Notice ${i}`,
      body: `Body ${i}`,
      category: "general" as const,
      isPinned: false,
      isStanding: false,
      audienceType: "all" as const,
      audienceGroupLabel: null,
      authorParticipantUid: "part_beta_002",
      authorName: "Sam Example",
      expiresAt: "2027-12-31 23:59:59",
      turnedOffAt: null,
      revision: `rev_${pad(i)}`,
    })),
    specialEvents: Array.from({ length: sizes.events }, (_v, i) => ({
      eventUid: `evt_${pad(i)}`,
      eventType: "assembly" as const,
      label: `Event ${i}`,
      startDate: "2027-02-01",
      endDate: "2027-02-02",
      notes: null,
      circuitOverseerName: null,
      serviceTalkTitle: null,
      closingSongNumber: null,
      publicTalkTitle: null,
      concludingTalkTitle: null,
      weekendClosingSongNumber: null,
      cancelsMidweek: false,
      cancelsWeekend: false,
    })),
    publicTalks: Array.from({ length: sizes.talks }, (_v, i) => ({
      talkUid: `talk_${pad(i)}`,
      talkDate: "2027-01-10",
      outlineNumber: (i % 190) + 1,
      title: `Talk ${i}`,
      songNumber: 10,
      speakerName: `Speaker ${i}`,
      speakerCongregation: "Valley Example",
      chairmanParticipantUid: "part_beta_002",
      chairmanName: "Sam Example",
      watchtowerReaderParticipantUid: "part_alpha_01",
      watchtowerReaderName: "Alex Example",
      hospitalityGroup: null,
      hospitalityHostName: null,
      hospitalityHostParticipantUid: null,
      notes: null,
      isDraft: false,
    })),
    territories: Array.from({ length: sizes.territories }, (_v, i) => ({
      territoryUid: `terr_${pad(i)}`,
      code: `T-${pad(i)}`,
      label: `Territory ${i}`,
      category: "residential",
      assigneeParticipantUid: "part_alpha_01",
      assigneeName: "Alex Example",
      checkedOutDate: "2026-11-01",
      dueDate: "2027-03-01",
      lastWorkedDate: null,
      notes: null,
    })),
    fieldServiceArrangements: Array.from({ length: sizes.arrangements }, (_v, i) => ({
      arrangementUid: `fsm_${pad(i)}`,
      groupLabel: "Group 1",
      weekday: i % 7,
      startTime: "09:00",
      locationLabel: `Location ${i}`,
      locationNotes: null,
      zoomUrl: null,
      meetingType: "midweek" as const,
      active: true,
    })),
    groupVisits: Array.from({ length: sizes.visits }, (_v, i) => ({
      visitUid: `gvis_${pad(i)}`,
      groupLabel: "Group 1",
      visitDate: "2027-01-15",
      endDate: null,
      overseerParticipantUid: "part_beta_002",
      overseerName: "Sam Example",
      status: "scheduled" as const,
      notes: null,
    })),
  };
}

describe("applyMigrationExtendedModules batched lookup & upsert waves", () => {
  const idMap: Record<string, number> = {
    part_alpha_01: 101,
    part_beta_002: 202,
  };

  it("runs all extended lookup chunks in 1 parallel wave with minimal columns projections and bounds writes to 25", async () => {
    const fixture = buildExtendedFixture({
      reports: 300,
      attendance: 80,
      notices: 40,
      events: 30,
      talks: 50,
      territories: 40,
      arrangements: 30,
      visits: 30,
    });
    const totalRows = 600;
    const mock = makeInstrumentedExtendedDb();

    const counts = await applyMigrationExtendedModules(
      mock.db,
      fixture,
      idMap,
      "2026-12-31T15:00:00.000Z",
    );

    expect(counts.fieldServiceReports).toEqual({ created: 300, updated: 0, skipped: 0 });
    expect(counts.meetingAttendance).toEqual({ created: 80, updated: 0, skipped: 0 });
    expect(counts.notices).toEqual({ created: 40, updated: 0, skipped: 0 });
    expect(counts.specialEvents).toEqual({ created: 30, updated: 0, skipped: 0 });
    expect(counts.publicTalks).toEqual({ created: 50, updated: 0, skipped: 0 });
    expect(counts.territories).toEqual({ created: 40, updated: 0, skipped: 0 });
    expect(counts.fieldServiceArrangements).toEqual({ created: 30, updated: 0, skipped: 0 });
    expect(counts.groupVisits).toEqual({ created: 30, updated: 0, skipped: 0 });

    // 2 chunks for reports (250 + 50) + 1 chunk each for the other 7 tables = 9 list calls in 1 parallel read wave
    expect(mock.metrics.listCalls).toHaveLength(9);
    expect(mock.metrics.readWaves).toBe(1);
    expect(mock.metrics.maxInFlightReads).toBe(9);

    const expectedColumnsByTable: Record<string, Record<string, boolean>> = {
      service_reports: { id: true, reportKey: true },
      attendance_records: { id: true, recordKey: true },
      notices: { id: true, noticeUid: true },
      special_events: { id: true, eventUid: true },
      public_talks: { id: true, talkUid: true },
      territories: { id: true, territoryUid: true },
      field_service_arrangements: { id: true, arrangementUid: true },
      group_visits: { id: true, visitUid: true },
    };

    for (const call of mock.metrics.listCalls) {
      expect(call.columns).toEqual(expectedColumnsByTable[call.table]);
      expect(call.limit).toBeLessThanOrEqual(MIGRATION_UID_QUERY_CHUNK_SIZE);
    }

    // 600 writes / 25 per wave = 24 write waves; total = 1 read + 24 writes = 25 waves (vs 609 serial)
    expect(mock.metrics.maxInFlightWrites).toBe(MIGRATION_UPSERT_CHUNK_SIZE);
    expect(mock.metrics.writeWaves).toBe(Math.ceil(totalRows / MIGRATION_UPSERT_CHUNK_SIZE));
    expect(mock.metrics.totalWaves).toBe(1 + Math.ceil(totalRows / MIGRATION_UPSERT_CHUNK_SIZE));
  });

  it("deduplicates duplicate natural keys before querying or writing and preserves missing-participant skips", async () => {
    const fixture = buildExtendedFixture({
      reports: 2,
      attendance: 2,
      notices: 1,
      events: 0,
      talks: 0,
      territories: 0,
      arrangements: 0,
      visits: 0,
    });

    // Duplicate keys: first occurrence must win and duplicates must not be queried or written twice
    fixture.fieldServiceReports.push({
      ...fixture.fieldServiceReports[0]!,
      remarks: "duplicate-should-be-ignored",
    });
    fixture.fieldServiceReports.push({
      reportKey: "rep_missing_participant",
      participantUid: "part_unknown_999",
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
    });
    fixture.meetingAttendance.push({
      ...fixture.meetingAttendance[0]!,
      attendance: 999,
    });
    fixture.notices.push({
      ...fixture.notices[0]!,
      title: "Duplicate Notice",
    });

    const mock = makeInstrumentedExtendedDb();
    const counts = await applyMigrationExtendedModules(
      mock.db,
      fixture,
      idMap,
      "2026-12-31T15:30:00.000Z",
    );

    expect(counts.fieldServiceReports).toEqual({ created: 2, updated: 0, skipped: 1 });
    expect(counts.meetingAttendance).toEqual({ created: 2, updated: 0, skipped: 0 });
    expect(counts.notices).toEqual({ created: 1, updated: 0, skipped: 0 });

    // Only the 3 populated tables should be queried, with deduplicated key arrays
    expect(mock.metrics.listCalls).toHaveLength(3);
    const reportLookup = mock.metrics.listCalls.find((c) => c.table === "service_reports");
    expect((reportLookup?.where?.reportKey as { in: string[] }).in).toEqual([
      "rep_0000",
      "rep_0001",
      "rep_missing_participant",
    ]);
    const attLookup = mock.metrics.listCalls.find((c) => c.table === "attendance_records");
    expect((attLookup?.where?.recordKey as { in: string[] }).in).toEqual(["att_0000", "att_0001"]);
    const noticeLookup = mock.metrics.listCalls.find((c) => c.table === "notices");
    expect((noticeLookup?.where?.noticeUid as { in: string[] }).in).toEqual(["not_0000"]);

    // First-occurrence values preserved and no duplicate rows written
    expect(mock.store.service_reports).toHaveLength(2);
    expect(mock.store.service_reports?.find((r) => r.reportKey === "rep_0000")?.remarks).toBeUndefined();
    expect(mock.store.attendance_records).toHaveLength(2);
    expect(mock.store.attendance_records?.find((r) => r.recordKey === "att_0000")?.attendance).toBe(80);
    expect(mock.store.notices).toHaveLength(1);
    expect(mock.store.notices?.[0]?.title).toBe("Notice 0");
    expect(mock.metrics.writeCalls).toHaveLength(5);
  });

  it("preserves exact idempotent re-import counts and bounded waves on repeated runs", async () => {
    const fixture = buildExtendedFixture({
      reports: 20,
      attendance: 10,
      notices: 10,
      events: 8,
      talks: 8,
      territories: 7,
      arrangements: 5,
      visits: 5,
    });
    // Add 2 reports with missing participants
    fixture.fieldServiceReports.push(
      {
        reportKey: "rep_skip_01",
        participantUid: "part_missing_1",
        month: 11,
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
      {
        reportKey: "rep_skip_02",
        participantUid: "part_missing_2",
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
    );

    const mock = makeInstrumentedExtendedDb();
    const first = await applyMigrationExtendedModules(
      mock.db,
      fixture,
      idMap,
      "2026-12-31T16:00:00.000Z",
    );

    expect(first.fieldServiceReports).toEqual({ created: 20, updated: 0, skipped: 2 });
    expect(first.meetingAttendance).toEqual({ created: 10, updated: 0, skipped: 0 });
    expect(first.notices).toEqual({ created: 10, updated: 0, skipped: 0 });
    expect(first.specialEvents).toEqual({ created: 8, updated: 0, skipped: 0 });
    expect(first.publicTalks).toEqual({ created: 8, updated: 0, skipped: 0 });
    expect(first.territories).toEqual({ created: 7, updated: 0, skipped: 0 });
    expect(first.fieldServiceArrangements).toEqual({ created: 5, updated: 0, skipped: 0 });
    expect(first.groupVisits).toEqual({ created: 5, updated: 0, skipped: 0 });
    expect(mock.metrics.readWaves).toBe(1);
    expect(mock.metrics.writeWaves).toBe(Math.ceil(73 / MIGRATION_UPSERT_CHUNK_SIZE));
    expect(mock.metrics.maxInFlightWrites).toBe(MIGRATION_UPSERT_CHUNK_SIZE);

    mock.resetMetrics();

    const second = await applyMigrationExtendedModules(
      mock.db,
      fixture,
      idMap,
      "2026-12-31T17:00:00.000Z",
    );

    expect(second.fieldServiceReports).toEqual({ created: 0, updated: 20, skipped: 2 });
    expect(second.meetingAttendance).toEqual({ created: 0, updated: 10, skipped: 0 });
    expect(second.notices).toEqual({ created: 0, updated: 10, skipped: 0 });
    expect(second.specialEvents).toEqual({ created: 0, updated: 8, skipped: 0 });
    expect(second.publicTalks).toEqual({ created: 0, updated: 8, skipped: 0 });
    expect(second.territories).toEqual({ created: 0, updated: 7, skipped: 0 });
    expect(second.fieldServiceArrangements).toEqual({ created: 0, updated: 5, skipped: 0 });
    expect(second.groupVisits).toEqual({ created: 0, updated: 5, skipped: 0 });
    expect(mock.metrics.readWaves).toBe(1);
    expect(mock.metrics.writeWaves).toBe(Math.ceil(73 / MIGRATION_UPSERT_CHUNK_SIZE));
    expect(mock.metrics.maxInFlightWrites).toBe(MIGRATION_UPSERT_CHUNK_SIZE);
    expect(mock.store.service_reports).toHaveLength(20);
    expect(mock.store.attendance_records).toHaveLength(10);
  });

  it("reduces a realistic 3,470-row extended backup from 3,489 serial round-trips to 140 waves", async () => {
    const fixture = buildExtendedFixture({
      reports: 2000,
      attendance: 800,
      notices: 150,
      events: 120,
      talks: 150,
      territories: 150,
      arrangements: 50,
      visits: 50,
    });
    const totalRows = 3470;
    const expectedLookupChunks =
      Math.ceil(2000 / MIGRATION_UID_QUERY_CHUNK_SIZE) +
      Math.ceil(800 / MIGRATION_UID_QUERY_CHUNK_SIZE) +
      Math.ceil(150 / MIGRATION_UID_QUERY_CHUNK_SIZE) +
      Math.ceil(120 / MIGRATION_UID_QUERY_CHUNK_SIZE) +
      Math.ceil(150 / MIGRATION_UID_QUERY_CHUNK_SIZE) +
      Math.ceil(150 / MIGRATION_UID_QUERY_CHUNK_SIZE) +
      Math.ceil(50 / MIGRATION_UID_QUERY_CHUNK_SIZE) +
      Math.ceil(50 / MIGRATION_UID_QUERY_CHUNK_SIZE);
    const serialBaselineRoundTrips = expectedLookupChunks + totalRows;

    const mock = makeInstrumentedExtendedDb();
    const counts = await applyMigrationExtendedModules(
      mock.db,
      fixture,
      idMap,
      "2026-12-31T18:00:00.000Z",
    );

    expect(expectedLookupChunks).toBe(18);
    expect(serialBaselineRoundTrips).toBe(3488);
    expect(counts.fieldServiceReports.created).toBe(2000);
    expect(counts.meetingAttendance.created).toBe(800);
    expect(counts.notices.created).toBe(150);
    expect(counts.specialEvents.created).toBe(120);
    expect(counts.publicTalks.created).toBe(150);
    expect(counts.territories.created).toBe(150);
    expect(counts.fieldServiceArrangements.created).toBe(50);
    expect(counts.groupVisits.created).toBe(50);

    expect(mock.metrics.listCalls).toHaveLength(expectedLookupChunks);
    expect(mock.metrics.readWaves).toBe(1);
    expect(mock.metrics.writeWaves).toBe(139);
    expect(mock.metrics.totalWaves).toBe(140);
    expect(mock.metrics.maxInFlightWrites).toBe(MIGRATION_UPSERT_CHUNK_SIZE);
    expect(mock.metrics.totalWaves).toBeLessThan(serialBaselineRoundTrips / 20);
  });

  it("executes zero DB calls when all extended modules are empty", async () => {
    const emptyFixture = buildExtendedFixture({
      reports: 0,
      attendance: 0,
      notices: 0,
      events: 0,
      talks: 0,
      territories: 0,
      arrangements: 0,
      visits: 0,
    });
    const mock = makeInstrumentedExtendedDb();
    const counts = await applyMigrationExtendedModules(mock.db, emptyFixture, idMap);

    expect(mock.metrics.totalWaves).toBe(0);
    expect(mock.metrics.listCalls).toHaveLength(0);
    expect(mock.metrics.writeCalls).toHaveLength(0);
    expect(counts.fieldServiceReports).toEqual({ created: 0, updated: 0, skipped: 0 });
  });

  it("exports extended modules while counting deferred tables in a single parallel read wave", async () => {
    const mock = makeInstrumentedExtendedDb({
      participants: [
        {
          id: 1,
          participantUid: "part_alpha_01",
          displayName: "Alex Example",
          groupLabel: "Group 1",
          roleKind: "coordinator",
          active: true,
          privacyNoticeRevisionAck: 1,
        },
      ],
      notices: [
        {
          id: 1,
          noticeUid: "not_0001",
          title: "Schedule Notice",
          body: "Updated cleaning rota posted.",
          category: "schedules",
          isPinned: false,
          isStanding: false,
          audienceType: "all",
          audienceGroupLabel: null,
          authorParticipantId: 1,
          authorName: "Alex Example",
          expiresAt: "2027-12-31 23:59:59",
          turnedOffAt: null,
          revision: "rev_0001",
        },
      ],
      push_subscriptions: Array.from({ length: 505 }, (_v, i) => ({
        id: i + 1,
        endpoint: `https://push.example/${i}`,
        authSecret: "secret_push_auth",
      })),
      shepherding_calls: Array.from({ length: 510 }, (_v, i) => ({
        id: i + 1,
        notesEncrypted: "secret_shep_ciphertext",
      })),
      emergency_families: Array.from({ length: 515 }, (_v, i) => ({
        id: i + 1,
        recordEncrypted: "secret_emerg_ciphertext",
      })),
    });

    const exported = await buildMigrationBundleFromDb(mock.db, "2026-12-31T18:00:00.000Z");

    expect(mock.metrics.readWaves).toBe(1);
    expect(mock.metrics.maxInFlightReads).toBe(16);
    expect(mock.metrics.listCalls).toHaveLength(13);
    expect(mock.metrics.countCalls.map((c) => c.table).sort()).toEqual([
      "emergency_families",
      "push_subscriptions",
      "shepherding_calls",
    ]);
    expect(mock.metrics.listCalls.some((c) => c.table === "push_subscriptions")).toBe(false);
    expect(mock.metrics.listCalls.some((c) => c.table === "shepherding_calls")).toBe(false);
    expect(mock.metrics.listCalls.some((c) => c.table === "emergency_families")).toBe(false);

    expect(exported.bundle.extended?.notices).toHaveLength(1);
    expect(exported.bundle.deferredModules).toEqual([
      { module: "notices", count: 1 },
      { module: "web_push_subscriptions", count: 505 },
      { module: "shepherding_calls_encrypted", count: 510 },
      { module: "emergency_records_encrypted", count: 515 },
    ]);
  });
});

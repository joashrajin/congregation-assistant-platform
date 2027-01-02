import { generateKeyPairSync, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { SystemDb } from "spacepress/server";
import {
  decryptAndValidateMigrationBundle,
  encryptMigrationBundle,
} from "../sp/lib/migration-bundle";
import { buildMigrationBundleFromDb } from "../sp/lib/migration-export";

type Row = Record<string, unknown> & { id: number };

function makeDb(seed: Record<string, Row[]>): SystemDb {
  return new Proxy(
    {},
    {
      get: (_t, table: string) => ({
        list: async (opts?: { where?: Record<string, unknown>; limit?: number }) => {
          const rows = (seed[table] ?? []).filter((r) =>
            opts?.where ? Object.entries(opts.where).every(([k, v]) => r[k] === v) : true,
          );
          return rows.slice(0, opts?.limit ?? rows.length);
        },
        count: async (opts?: { where?: Record<string, unknown> }) => {
          const rows = (seed[table] ?? []).filter((r) =>
            opts?.where ? Object.entries(opts.where).every(([k, v]) => r[k] === v) : true,
          );
          return rows.length;
        },
      }),
    },
  ) as unknown as SystemDb;
}

describe("bi-directional clm-migration-v1 export & round-trip", () => {
  it("exports active devices only, records extended module counts, and round-trips through encrypt/decrypt", async () => {
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const spkiB64 = (publicKey.export({ type: "spki", format: "der" }) as Buffer).toString("base64");
    const db = makeDb({
      workspace_settings: [
        {
          id: 1,
          singletonKey: "default",
          congregationName: "Riverside",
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
        { id: 1, participantUid: "part_coord_1", displayName: "Alex Example", groupLabel: "Group 1", roleKind: "coordinator", active: true, privacyNoticeRevisionAck: 1 },
        { id: 2, participantUid: "part_pub_002", displayName: "Sam Example", groupLabel: "Group 1", roleKind: "publisher", active: true, privacyNoticeRevisionAck: 0 },
      ],
      meeting_weeks: [
        {
          id: 10,
          weekUid: "week_2027_01",
          weekDate: "JANUARY 4",
          bibleReading: "Genesis 1-2",
          meetingDate: "2027-01-07",
          weekendDate: "2027-01-10",
          scheduleMonth: "2027-01",
          cancelled: false,
          circuitVisit: false,
          rescheduled: false,
          archived: false,
          rowVersion: "a".repeat(32),
        },
      ],
      meeting_parts: [
        {
          id: 20,
          partUid: "part_read_01",
          weekId: 10,
          section: "treasures",
          partNumber: 1,
          title: "Bible reading",
          duration: 4,
          partType: "reading",
          requiresAssistant: false,
          assignedParticipantId: 2,
          assistantParticipantId: null,
        },
      ],
      mobile_devices: [
        {
          id: 30,
          deviceUid: "dev_active_1",
          participantId: 2,
          mode: "participant",
          platform: "android",
          deviceName: "Test Phone",
          appVersion: "1.0.0",
          publicKeySpkiB64: spkiB64,
          scopesJson: JSON.stringify(["assignments:self", "schedule:read"]),
          accessTokenHash: "1".repeat(64),
          accessExpiresAt: "2099-01-01T00:00:00.000Z",
          refreshTokenHash: "2".repeat(64),
          refreshExpiresAt: "2099-01-01T00:00:00.000Z",
          inboxVersionTokenHash: "3".repeat(64),
          revokedAt: null,
          lastSeenAt: null,
        },
        {
          id: 31,
          deviceUid: "dev_revoked1",
          participantId: 2,
          mode: "participant",
          platform: "android",
          deviceName: "Old Phone",
          appVersion: "0.9.0",
          publicKeySpkiB64: spkiB64,
          scopesJson: JSON.stringify(["assignments:self"]),
          accessTokenHash: "4".repeat(64),
          accessExpiresAt: "2099-01-01T00:00:00.000Z",
          refreshTokenHash: "5".repeat(64),
          refreshExpiresAt: "2099-01-01T00:00:00.000Z",
          inboxVersionTokenHash: "6".repeat(64),
          revokedAt: "2026-12-01T00:00:00.000Z",
          lastSeenAt: null,
        },
      ],
      service_reports: [{ id: 1 }],
      attendance_records: [{ id: 1 }, { id: 2 }],
      emergency_families: [{ id: 1, recordEncrypted: "enc_payload_must_not_export" }],
      push_subscriptions: [{ id: 1 }],
    });

    const exported = await buildMigrationBundleFromDb(db, "2026-12-31T12:00:00.000Z");
    expect(exported.counts).toEqual({
      participants: 2,
      meetingWeeks: 1,
      meetingParts: 1,
      mobileDevices: 1,
      skippedRevokedDevices: 1,
    });

    const transferKey = randomBytes(32).toString("hex");
    const envelope = encryptMigrationBundle(exported.bundle, transferKey);
    expect(envelope).not.toContain("enc_payload_must_not_export");
    expect(envelope).not.toContain("dev_revoked1");

    const decoded = decryptAndValidateMigrationBundle(envelope, transferKey);
    expect(decoded.sourceSite.congregationName).toBe("Riverside");
    expect(decoded.participants).toHaveLength(2);
    expect(decoded.meetingWeeks).toHaveLength(1);
    expect(decoded.meetingParts[0]?.assignedParticipantUid).toBe("part_pub_002");
    expect(decoded.mobileDevices).toHaveLength(1);
    expect(decoded.mobileDevices[0]?.deviceUid).toBe("dev_active_1");
    expect(decoded.deferredModules).toEqual([
      { module: "field_service_reports", count: 1 },
      { module: "meeting_attendance", count: 2 },
      { module: "web_push_subscriptions", count: 1 },
      { module: "emergency_records_encrypted", count: 1 },
    ]);
  });

  it("uses scalar .count() for deferred tables without calling .list(), reports counts > 500, and runs all 16 reads in 1 parallel wave", async () => {
    const pushCountTotal = 650;
    const shepCountTotal = 525;
    const emergCountTotal = 610;
    const deferredTables = new Set([
      "push_subscriptions",
      "shepherding_calls",
      "emergency_families",
    ]);

    const seed: Record<string, Row[]> = {
      push_subscriptions: Array.from({ length: pushCountTotal }, (_v, i) => ({
        id: i + 1,
        endpoint: `https://push.example/${"e".repeat(900)}/${i}`,
        p256dh: "p".repeat(256),
        authSecret: "a".repeat(128),
      })),
      shepherding_calls: Array.from({ length: shepCountTotal }, (_v, i) => ({
        id: i + 1,
        notesEncrypted: "s".repeat(4000),
      })),
      emergency_families: Array.from({ length: emergCountTotal }, (_v, i) => ({
        id: i + 1,
        recordEncrypted: "r".repeat(16000),
        memberParticipantUidsJson: "m".repeat(2000),
      })),
    };

    let inFlight = 0;
    let readWaves = 0;
    let maxInFlightReads = 0;
    const listTables: string[] = [];
    const countTables: string[] = [];
    let deferredRowsFetched = 0;
    let deferredBytesFetched = 0;

    async function trackRead<T>(fn: () => T): Promise<T> {
      if (inFlight === 0) {
        readWaves += 1;
      }
      inFlight += 1;
      if (inFlight > maxInFlightReads) {
        maxInFlightReads = inFlight;
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
      try {
        return fn();
      } finally {
        inFlight -= 1;
      }
    }

    const db = new Proxy(
      {},
      {
        get: (_t, table: string) => ({
          list: async (opts?: { where?: Record<string, unknown>; limit?: number }) =>
            trackRead(() => {
              listTables.push(table);
              const rows = (seed[table] ?? []).filter((r) =>
                opts?.where ? Object.entries(opts.where).every(([k, v]) => r[k] === v) : true,
              );
              const sliced = rows.slice(0, opts?.limit ?? rows.length);
              if (deferredTables.has(table)) {
                deferredRowsFetched += sliced.length;
                deferredBytesFetched += Buffer.byteLength(JSON.stringify(sliced), "utf8");
              }
              return sliced;
            }),
          count: async (opts?: { where?: Record<string, unknown> }) =>
            trackRead(() => {
              countTables.push(table);
              const rows = (seed[table] ?? []).filter((r) =>
                opts?.where ? Object.entries(opts.where).every(([k, v]) => r[k] === v) : true,
              );
              return rows.length;
            }),
        }),
      },
    ) as unknown as SystemDb;

    const exported = await buildMigrationBundleFromDb(db, "2026-12-31T12:00:00.000Z");

    // Deferred tables must never be listed (0 rows and 0 ciphertext bytes fetched)
    expect(listTables).not.toContain("push_subscriptions");
    expect(listTables).not.toContain("shepherding_calls");
    expect(listTables).not.toContain("emergency_families");
    expect(listTables).toHaveLength(13);
    expect(countTables.sort()).toEqual([
      "emergency_families",
      "push_subscriptions",
      "shepherding_calls",
    ]);
    expect(deferredRowsFetched).toBe(0);
    expect(deferredBytesFetched).toBe(0);

    // Exact counts above 500 must not be truncated
    expect(exported.bundle.deferredModules).toEqual([
      { module: "web_push_subscriptions", count: pushCountTotal },
      { module: "shepherding_calls_encrypted", count: shepCountTotal },
      { module: "emergency_records_encrypted", count: emergCountTotal },
    ]);

    // All 16 independent reads (13 list + 3 count) must launch concurrently in 1 wave
    expect(readWaves).toBe(1);
    expect(maxInFlightReads).toBe(16);
  });

  it("omits empty deferred tables when .count() returns 0", async () => {
    const db = makeDb({
      push_subscriptions: [],
      shepherding_calls: [],
      emergency_families: [],
    });

    const exported = await buildMigrationBundleFromDb(db, "2026-12-31T12:00:00.000Z");
    expect(exported.bundle.deferredModules).toEqual([]);
  });
});

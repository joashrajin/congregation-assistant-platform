import { generateKeyPairSync, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  MIGRATION_UID_QUERY_CHUNK_SIZE,
  chunkUids,
  decryptAndValidateMigrationBundle,
  encryptMigrationBundle,
  type MigrationBundleV1,
} from "../sp/lib/migration-bundle";

function makeCanonicalP256SpkiB64(): string {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return Buffer.from(publicKey.export({ format: "der", type: "spki" })).toString("base64");
}

function makeSampleBundle(overrides?: Partial<MigrationBundleV1>): MigrationBundleV1 {
  const spki = makeCanonicalP256SpkiB64();
  const base: MigrationBundleV1 = {
    schemaVersion: 1,
    exportedAt: "2026-12-25T12:00:00.000Z",
    sourceSite: {
      congregationName: "Central Congregation",
      timezone: "Africa/Johannesburg",
      midweekMeetingDay: "thursday",
      weekendMeetingDay: "sunday",
      publicTalkLabel: "Public talk",
      privacyNoticeEnabled: true,
      privacyNoticeRevision: 2,
      privacyNoticeText: "Congregation privacy notice text.",
      privacyNoticeButtonLabel: "I understand",
    },
    participants: [
      {
        participantUid: "part_person_01",
        displayName: "Chris Coordinator",
        groupLabel: "Group 1",
        roleKind: "coordinator",
        active: true,
        privacyNoticeRevisionAck: 2,
      },
    ],
    meetingWeeks: [
      {
        weekUid: "week_2027_01_04",
        weekDate: "JANUARY 4",
        bibleReading: "Genesis 1-3",
        meetingDate: "2027-01-07",
        weekendDate: "2027-01-10",
        scheduleMonth: "2027-01",
        cancelled: false,
        circuitVisit: false,
        rescheduled: false,
        archived: false,
        rowVersion: "0123456789abcdef",
      },
    ],
    meetingParts: [
      {
        partUid: "mpart_open_01",
        weekUid: "week_2027_01_04",
        section: "treasures",
        partNumber: 1,
        title: "Opening Comments",
        duration: 1,
        partType: "openingComments",
        requiresAssistant: false,
        assignedParticipantUid: "part_person_01",
        assistantParticipantUid: null,
      },
    ],
    mobileDevices: [
      {
        deviceUid: "device_pixel_01",
        participantUid: "part_person_01",
        mode: "admin",
        platform: "android",
        deviceName: "Pixel 8",
        appVersion: "0.69.0",
        publicKeySpkiB64: spki,
        scopes: ["schedule:read", "assignments:self"],
        accessTokenHash: "a".repeat(64),
        accessExpiresAt: "2026-12-25 12:15:00",
        refreshTokenHash: "b".repeat(64),
        refreshExpiresAt: "9999-12-31 23:59:59",
        inboxVersionTokenHash: "c".repeat(64),
        lastSeenAt: "2026-12-25 11:55:00",
      },
    ],
    deferredModules: [
      { module: "web_push_subscriptions", count: 14 },
      { module: "field_service_reports", count: 320 },
    ],
  };
  return { ...base, ...(overrides ?? {}) };
}

describe("clm-migration-v1 encrypted bundle", () => {
  it("round-trips with bare hex, hex:-prefixed, and base64:-prefixed transfer keys", () => {
    const rawKey = randomBytes(32);
    const bundle = makeSampleBundle();
    const sealed = encryptMigrationBundle(bundle, rawKey.toString("hex"));

    const envelope = JSON.parse(sealed) as Record<string, unknown>;
    expect(envelope.format).toBe("clm-migration-v1");
    expect(envelope.alg).toBe("A256GCM");
    expect(envelope.kdf).toBe("hkdf-sha256");
    expect(sealed).not.toContain("Chris Coordinator");

    const openedHex = decryptAndValidateMigrationBundle(sealed, `hex:${rawKey.toString("hex")}`);
    const openedB64 = decryptAndValidateMigrationBundle(
      sealed,
      `base64:${rawKey.toString("base64")}`,
    );

    expect(openedHex.sourceSite.congregationName).toBe("Central Congregation");
    expect(openedHex.exportedAt).toBe("2026-12-25T12:00:00.000Z");
    expect(openedHex.participants).toHaveLength(1);
    expect(openedHex.meetingWeeks).toHaveLength(1);
    expect(openedHex.meetingParts).toHaveLength(1);
    expect(openedHex.mobileDevices).toHaveLength(1);
    expect(openedHex.deferredModules).toEqual([
      { module: "web_push_subscriptions", count: 14 },
      { module: "field_service_reports", count: 320 },
    ]);
    expect(openedHex.mobileDevices[0]?.refreshExpiresAt).toBe("9999-12-31T23:59:59.000Z");
    expect(openedB64.participants).toHaveLength(1);
  });

  it("rejects wrong transfer key, tampered ciphertext/tag, and unsupported format", () => {
    const key = randomBytes(32).toString("hex");
    const wrongKey = randomBytes(32).toString("hex");
    const sealed = encryptMigrationBundle(makeSampleBundle(), key);

    expect(() => decryptAndValidateMigrationBundle(sealed, wrongKey)).toThrow(/decrypt/i);

    const env = JSON.parse(sealed) as Record<string, string>;
    const badTag = Buffer.from(env.tag, "base64url");
    badTag[0] ^= 0xff;
    expect(() =>
      decryptAndValidateMigrationBundle(
        JSON.stringify({ ...env, tag: badTag.toString("base64url") }),
        key,
      ),
    ).toThrow(/decrypt/i);

    const badCt = Buffer.from(env.ct, "base64url");
    badCt[0] ^= 0x01;
    expect(() =>
      decryptAndValidateMigrationBundle(
        JSON.stringify({ ...env, ct: badCt.toString("base64url") }),
        key,
      ),
    ).toThrow(/decrypt/i);

    expect(() =>
      decryptAndValidateMigrationBundle(
        JSON.stringify({ ...env, format: "other-v1" }),
        key,
      ),
    ).toThrow(/format/i);
  });

  it("rejects non-canonical P-256 public keys and invalid token hashes", () => {
    const key = randomBytes(32).toString("hex");
    const goodBundle = makeSampleBundle();
    const badKeyBundle: MigrationBundleV1 = {
      ...goodBundle,
      mobileDevices: [
        {
          ...goodBundle.mobileDevices[0]!,
          publicKeySpkiB64: Buffer.alloc(91, 7).toString("base64"),
        },
      ],
    };
    const sealedBadKey = encryptMigrationBundle(badKeyBundle, key);
    expect(() => decryptAndValidateMigrationBundle(sealedBadKey, key)).toThrow(/P-256/i);

    const badHashBundle: MigrationBundleV1 = {
      ...goodBundle,
      mobileDevices: [
        {
          ...goodBundle.mobileDevices[0]!,
          accessTokenHash: "not-hex",
        },
      ],
    };
    const sealedBadHash = encryptMigrationBundle(badHashBundle, key);
    expect(() => decryptAndValidateMigrationBundle(sealedBadHash, key)).toThrow(/length/i);

    const nonHex64Bundle: MigrationBundleV1 = {
      ...goodBundle,
      mobileDevices: [
        {
          ...goodBundle.mobileDevices[0]!,
          accessTokenHash: "g".repeat(64),
        },
      ],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(encryptMigrationBundle(nonHex64Bundle, key), key),
    ).toThrow(/hex/i);
  });

  it("rejects dangling weekUid and participantUid references", () => {
    const key = randomBytes(32).toString("hex");
    const good = makeSampleBundle();
    const danglingWeek: MigrationBundleV1 = {
      ...good,
      meetingParts: [
        { ...good.meetingParts[0]!, weekUid: "week_missing_99" },
      ],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(encryptMigrationBundle(danglingWeek, key), key),
    ).toThrow(/weekUid/i);

    const danglingParticipant: MigrationBundleV1 = {
      ...good,
      mobileDevices: [
        { ...good.mobileDevices[0]!, participantUid: "part_missing_99" },
      ],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(encryptMigrationBundle(danglingParticipant, key), key),
    ).toThrow(/participantUid/i);
  });

  it("normalizes deferredModules supplied as an object map", () => {
    const key = randomBytes(32).toString("hex");
    const raw = makeSampleBundle() as unknown as Record<string, unknown>;
    raw.deferredModules = { territories: 12, public_talks: 8 };
    const sealed = encryptMigrationBundle(raw as unknown as MigrationBundleV1, key);
    const opened = decryptAndValidateMigrationBundle(sealed, key);
    expect(opened.deferredModules).toEqual([
      { module: "public_talks", count: 8 },
      { module: "territories", count: 12 },
    ]);
  });

  it("rejects duplicate participantUid, weekUid, partUid, and deviceUid entries", () => {
    const key = randomBytes(32).toString("hex");
    const good = makeSampleBundle();

    const dupParticipant: MigrationBundleV1 = {
      ...good,
      participants: [good.participants[0]!, { ...good.participants[0]! }],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(encryptMigrationBundle(dupParticipant, key), key),
    ).toThrow("migration_bundle_invalid: Duplicate participantUid in bundle.");

    const dupWeek: MigrationBundleV1 = {
      ...good,
      meetingWeeks: [good.meetingWeeks[0]!, { ...good.meetingWeeks[0]! }],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(encryptMigrationBundle(dupWeek, key), key),
    ).toThrow("migration_bundle_invalid: Duplicate weekUid in bundle.");

    const dupPart: MigrationBundleV1 = {
      ...good,
      meetingParts: [good.meetingParts[0]!, { ...good.meetingParts[0]! }],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(encryptMigrationBundle(dupPart, key), key),
    ).toThrow("migration_bundle_invalid: Duplicate partUid in bundle.");

    const dupDevice: MigrationBundleV1 = {
      ...good,
      mobileDevices: [good.mobileDevices[0]!, { ...good.mobileDevices[0]! }],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(encryptMigrationBundle(dupDevice, key), key),
    ).toThrow("migration_bundle_invalid: Duplicate deviceUid in bundle.");
  });

  it("rejects dangling assignedParticipantUid and assistantParticipantUid references on meeting parts", () => {
    const key = randomBytes(32).toString("hex");
    const good = makeSampleBundle();

    const danglingAssigned: MigrationBundleV1 = {
      ...good,
      meetingParts: [
        { ...good.meetingParts[0]!, assignedParticipantUid: "part_missing_assigned" },
      ],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(encryptMigrationBundle(danglingAssigned, key), key),
    ).toThrow("migration_bundle_invalid: meetingPart references an unknown assignedParticipantUid.");

    const danglingAssistant: MigrationBundleV1 = {
      ...good,
      meetingParts: [
        { ...good.meetingParts[0]!, assistantParticipantUid: "part_missing_assistant" },
      ],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(encryptMigrationBundle(danglingAssistant, key), key),
    ).toThrow("migration_bundle_invalid: meetingPart references an unknown assistantParticipantUid.");
  });

  it("handles prototype-named and numeric-string UIDs without false collisions", () => {
    const key = randomBytes(32).toString("hex");
    const base = makeSampleBundle();
    const protoBundle: MigrationBundleV1 = {
      ...base,
      participants: [
        { ...base.participants[0]!, participantUid: "__proto__", displayName: "Proto Person" },
        { ...base.participants[0]!, participantUid: "constructor", displayName: "Constructor Person" },
        { ...base.participants[0]!, participantUid: "toString", displayName: "ToString Person" },
        { ...base.participants[0]!, participantUid: "12345678", displayName: "Numeric UID Person" },
      ],
      meetingWeeks: [
        { ...base.meetingWeeks[0]!, weekUid: "__proto__" },
        { ...base.meetingWeeks[0]!, weekUid: "constructor" },
        { ...base.meetingWeeks[0]!, weekUid: "toString" },
      ],
      meetingParts: [
        {
          ...base.meetingParts[0]!,
          partUid: "__proto__",
          weekUid: "__proto__",
          assignedParticipantUid: "__proto__",
          assistantParticipantUid: "constructor",
        },
        {
          ...base.meetingParts[0]!,
          partUid: "constructor",
          weekUid: "constructor",
          assignedParticipantUid: "toString",
          assistantParticipantUid: "12345678",
        },
        {
          ...base.meetingParts[0]!,
          partUid: "toString",
          weekUid: "toString",
          assignedParticipantUid: "constructor",
          assistantParticipantUid: "__proto__",
        },
      ],
      mobileDevices: [
        { ...base.mobileDevices[0]!, deviceUid: "__proto__", participantUid: "__proto__" },
        { ...base.mobileDevices[0]!, deviceUid: "constructor", participantUid: "constructor" },
        { ...base.mobileDevices[0]!, deviceUid: "toString", participantUid: "toString" },
      ],
    };

    const sealed = encryptMigrationBundle(protoBundle, key);
    const opened = decryptAndValidateMigrationBundle(sealed, key);
    expect(opened.participants.map((p) => p.participantUid)).toEqual([
      "__proto__",
      "constructor",
      "toString",
      "12345678",
    ]);
    expect(opened.meetingParts).toHaveLength(3);
    expect(opened.mobileDevices).toHaveLength(3);

    // Duplicates of prototype-named UIDs must still be rejected.
    const dupProto: MigrationBundleV1 = {
      ...protoBundle,
      participants: [...protoBundle.participants, { ...protoBundle.participants[0]! }],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(encryptMigrationBundle(dupProto, key), key),
    ).toThrow("migration_bundle_invalid: Duplicate participantUid in bundle.");
  });

  it("validates a max-cap bundle (2,000 participants, 500 weeks, 5,000 parts, 500 devices) efficiently", () => {
    const key = randomBytes(32).toString("hex");
    const spki = makeCanonicalP256SpkiB64();
    const base = makeSampleBundle();

    const participants = Array.from({ length: 2000 }, (_, i) => ({
      participantUid: `part_uid_${String(i).padStart(5, "0")}`,
      displayName: `Participant ${i}`,
      groupLabel: `Group ${(i % 10) + 1}`,
      roleKind: "publisher" as const,
      active: true,
      privacyNoticeRevisionAck: 1,
    }));
    const meetingWeeks = Array.from({ length: 500 }, (_, i) => ({
      weekUid: `week_uid_${String(i).padStart(5, "0")}`,
      weekDate: `WEEK ${i + 1}`,
      bibleReading: "Genesis 1-3",
      meetingDate: "2027-01-07",
      weekendDate: "2027-01-10",
      scheduleMonth: "2027-01",
      cancelled: false,
      circuitVisit: false,
      rescheduled: false,
      archived: false,
      rowVersion: "0123456789abcdef",
    }));
    const meetingParts = Array.from({ length: 5000 }, (_, i) => ({
      partUid: `mpart_uid_${String(i).padStart(5, "0")}`,
      weekUid: meetingWeeks[i % meetingWeeks.length]!.weekUid,
      section: "treasures" as const,
      partNumber: (i % 10) + 1,
      title: `Part ${i}`,
      duration: 5,
      partType: "standard",
      requiresAssistant: i % 2 === 0,
      assignedParticipantUid: participants[i % participants.length]!.participantUid,
      assistantParticipantUid:
        i % 2 === 0 ? participants[(i + 1) % participants.length]!.participantUid : null,
    }));
    const mobileDevices = Array.from({ length: 500 }, (_, i) => ({
      deviceUid: `device_uid_${String(i).padStart(5, "0")}`,
      participantUid: participants[i % participants.length]!.participantUid,
      mode: "participant" as const,
      platform: "android" as const,
      deviceName: `Device ${i}`,
      appVersion: "1.0.0",
      publicKeySpkiB64: spki,
      scopes: ["schedule:read", "assignments:self"],
      accessTokenHash: "a".repeat(64),
      accessExpiresAt: "2026-12-25 12:15:00",
      refreshTokenHash: "b".repeat(64),
      refreshExpiresAt: "9999-12-31 23:59:59",
      inboxVersionTokenHash: "c".repeat(64),
      lastSeenAt: "2026-12-25 11:55:00",
    }));

    const maxBundle: MigrationBundleV1 = {
      ...base,
      participants,
      meetingWeeks,
      meetingParts,
      mobileDevices,
    };

    const sealed = encryptMigrationBundle(maxBundle, key);
    const startMs = Date.now();
    const opened = decryptAndValidateMigrationBundle(sealed, key);
    const elapsedMs = Date.now() - startMs;

    expect(opened.participants).toHaveLength(2000);
    expect(opened.meetingWeeks).toHaveLength(500);
    expect(opened.meetingParts).toHaveLength(5000);
    expect(opened.mobileDevices).toHaveLength(500);
    expect(elapsedMs).toBeLessThan(1000);
  });

  it("rejects publisher and non-admin devices claiming admin mode or privileged scopes", () => {
    const key = randomBytes(32).toString("hex");
    const base = makeSampleBundle();
    const publisherParticipant = {
      ...base.participants[0]!,
      participantUid: "part_pub_0001",
      displayName: "Pat Publisher",
      roleKind: "publisher" as const,
    };

    const escalatedModeBundle: MigrationBundleV1 = {
      ...base,
      participants: [base.participants[0]!, publisherParticipant],
      mobileDevices: [
        {
          ...base.mobileDevices[0]!,
          deviceUid: "dev_pub_esc_01",
          participantUid: "part_pub_0001",
          mode: "admin",
          platform: "android",
          scopes: ["schedule:read", "schedule:candidates", "schedule:swap"],
        },
      ],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(encryptMigrationBundle(escalatedModeBundle, key), key),
    ).toThrow(/migration_bundle_invalid.*mode/i);

    const escalatedScopesBundle: MigrationBundleV1 = {
      ...base,
      participants: [base.participants[0]!, publisherParticipant],
      mobileDevices: [
        {
          ...base.mobileDevices[0]!,
          deviceUid: "dev_pub_esc_02",
          participantUid: "part_pub_0001",
          mode: "participant",
          platform: "android",
          scopes: ["schedule:read", "schedule:swap"],
        },
      ],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(encryptMigrationBundle(escalatedScopesBundle, key), key),
    ).toThrow(/migration_bundle_invalid.*scope/i);

    const elderAdminBundle: MigrationBundleV1 = {
      ...base,
      participants: [
        base.participants[0]!,
        {
          ...publisherParticipant,
          participantUid: "part_elder_01",
          roleKind: "elder",
        },
      ],
      mobileDevices: [
        {
          ...base.mobileDevices[0]!,
          deviceUid: "dev_elder_01",
          participantUid: "part_elder_01",
          mode: "admin",
          platform: "android",
          scopes: ["schedule:read", "assignments:self"],
        },
      ],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(encryptMigrationBundle(elderAdminBundle, key), key),
    ).toThrow(/migration_bundle_invalid.*mode/i);
  });

  it("enforces secretary vs coordinator scopes and web vs android platform scopes", () => {
    const key = randomBytes(32).toString("hex");
    const base = makeSampleBundle();
    const secretaryParticipant = {
      ...base.participants[0]!,
      participantUid: "part_sec_0001",
      displayName: "Sam Secretary",
      roleKind: "secretary" as const,
    };
    const publisherParticipant = {
      ...base.participants[0]!,
      participantUid: "part_pub_0002",
      displayName: "Pat Publisher",
      roleKind: "publisher" as const,
    };

    const secretaryWithCoordinatorScope: MigrationBundleV1 = {
      ...base,
      participants: [base.participants[0]!, secretaryParticipant],
      mobileDevices: [
        {
          ...base.mobileDevices[0]!,
          deviceUid: "dev_sec_bad_01",
          participantUid: "part_sec_0001",
          mode: "admin",
          platform: "android",
          scopes: ["schedule:read", "schedule:swap", "public-talks:swap"],
        },
      ],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(
        encryptMigrationBundle(secretaryWithCoordinatorScope, key),
        key,
      ),
    ).toThrow(/migration_bundle_invalid.*scope/i);

    const webPublisherWithAndroidScope: MigrationBundleV1 = {
      ...base,
      participants: [base.participants[0]!, publisherParticipant],
      mobileDevices: [
        {
          ...base.mobileDevices[0]!,
          deviceUid: "dev_web_bad_01",
          participantUid: "part_pub_0002",
          mode: "participant",
          platform: "web",
          scopes: ["schedule:read", "assignments:self"],
        },
      ],
    };
    expect(() =>
      decryptAndValidateMigrationBundle(
        encryptMigrationBundle(webPublisherWithAndroidScope, key),
        key,
      ),
    ).toThrow(/migration_bundle_invalid.*scope/i);

    const validMixedBundle: MigrationBundleV1 = {
      ...base,
      participants: [base.participants[0]!, secretaryParticipant, publisherParticipant],
      mobileDevices: [
        {
          ...base.mobileDevices[0]!,
          deviceUid: "dev_coord_01",
          participantUid: "part_person_01",
          mode: "admin",
          platform: "android",
          scopes: [
            "schedule:read",
            "assignments:self",
            "schedule:candidates",
            "schedule:swap",
            "public-talks:candidates",
            "public-talks:swap",
          ],
        },
        {
          ...base.mobileDevices[0]!,
          deviceUid: "dev_sec_ok_01",
          participantUid: "part_sec_0001",
          mode: "admin",
          platform: "web",
          scopes: ["session:self", "schedule:read", "schedule:candidates", "schedule:swap"],
        },
        {
          ...base.mobileDevices[0]!,
          deviceUid: "dev_pub_ok_01",
          participantUid: "part_pub_0002",
          mode: "participant",
          platform: "web",
          scopes: ["session:self", "assignments:self"],
        },
      ],
    };
    const opened = decryptAndValidateMigrationBundle(
      encryptMigrationBundle(validMixedBundle, key),
      key,
    );
    expect(opened.mobileDevices).toHaveLength(3);
  });
});

describe("chunkUids", () => {
  it("returns an empty array for an empty UID list", () => {
    expect(chunkUids([])).toEqual([]);
  });

  it("returns a single partial chunk when fewer than 250 UIDs are provided", () => {
    const uids = ["uid_0001", "uid_0002", "uid_0003"];
    const chunks = chunkUids(uids);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toEqual(uids);
  });

  it("splits exact chunk boundaries cleanly without trailing empty chunks", () => {
    const exactOne = Array.from({ length: MIGRATION_UID_QUERY_CHUNK_SIZE }, (_, i) => `uid_${i}`);
    const oneChunks = chunkUids(exactOne);
    expect(oneChunks).toHaveLength(1);
    expect(oneChunks[0]).toHaveLength(MIGRATION_UID_QUERY_CHUNK_SIZE);
    expect(oneChunks[0]?.[0]).toBe("uid_0");
    expect(oneChunks[0]?.[MIGRATION_UID_QUERY_CHUNK_SIZE - 1]).toBe(
      `uid_${MIGRATION_UID_QUERY_CHUNK_SIZE - 1}`,
    );

    const exactTwo = Array.from(
      { length: MIGRATION_UID_QUERY_CHUNK_SIZE * 2 },
      (_, i) => `uid_${i}`,
    );
    const twoChunks = chunkUids(exactTwo);
    expect(twoChunks).toHaveLength(2);
    expect(twoChunks[0]).toHaveLength(MIGRATION_UID_QUERY_CHUNK_SIZE);
    expect(twoChunks[1]).toHaveLength(MIGRATION_UID_QUERY_CHUNK_SIZE);

    const boundaryPlusOne = Array.from(
      { length: MIGRATION_UID_QUERY_CHUNK_SIZE + 1 },
      (_, i) => `uid_${i}`,
    );
    const plusOneChunks = chunkUids(boundaryPlusOne);
    expect(plusOneChunks).toHaveLength(2);
    expect(plusOneChunks[0]).toHaveLength(MIGRATION_UID_QUERY_CHUNK_SIZE);
    expect(plusOneChunks[1]).toEqual([`uid_${MIGRATION_UID_QUERY_CHUNK_SIZE}`]);
  });

  it("splits a 5,000-item meetingParts UID list into 20 chunks of 250 preserving order", () => {
    const partUids = Array.from({ length: 5000 }, (_, i) => `mpart_${String(i).padStart(4, "0")}`);
    const chunks = chunkUids(partUids);

    expect(chunks).toHaveLength(20);
    for (const chunk of chunks) {
      expect(chunk).toHaveLength(250);
    }
    expect(chunks.flat()).toEqual(partUids);
  });
});

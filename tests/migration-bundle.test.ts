import * as nodeCrypto from "node:crypto";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as cryptoLib from "../sp/lib/crypto";
import * as hallBridgeLib from "../sp/lib/hall-bridge";
import * as migrationBundleLib from "../sp/lib/migration-bundle";
import {
  decryptAndValidateMigrationBundle,
  encryptMigrationBundle,
  summarizeMigrationBundle,
  type MigrationBundleV1,
} from "../sp/lib/migration-bundle";
import * as mobileAuthLib from "../sp/lib/mobile-auth";
import * as qrSvgLib from "../sp/lib/qr-svg";
import * as validationLib from "../sp/lib/validation";

class StubHttpError extends Error {
  status: number;
  code: string;
  field?: string;
  constructor(status: number, code: string, message: string, field?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

function loadWorkspaceActionsModule(): Record<string, unknown> {
  const sourcePath = resolve(process.cwd(), "sp/workspace-actions.ts");
  const source = readFileSync(sourcePath, "utf8");
  const stripped = stripTypeScriptTypes(source);
  const transformed = stripped
    .replace(
      /import\s*\{([\s\S]*?)\}\s*from\s*["']([^"']+)["'];/g,
      (_match, bindings: string, specifier: string) => {
        const cleaned = bindings
          .split(",")
          .map((part) => part.trim())
          .filter((part) => part !== "" && !part.startsWith("type "))
          .join(", ");
        return cleaned ? `const { ${cleaned} } = __require(${JSON.stringify(specifier)});` : "";
      },
    )
    .replace(/export\s+const\s+(\w+)\s*=/g, "const $1 = exports.$1 =");

  const modules: Record<string, unknown> = {
    "node:crypto": nodeCrypto,
    spacepress: {
      mutation: (_opts: unknown, handler: unknown) => handler,
    },
    "spacepress/server": {
      HttpError: StubHttpError,
    },
    "spacepress/server/wp": {
      home_url: () => "https://example.test",
    },
    "./lib/crypto": cryptoLib,
    "./lib/hall-bridge": hallBridgeLib,
    "./lib/mobile-auth": mobileAuthLib,
    "./lib/migration-bundle": migrationBundleLib,
    "./lib/qr-svg": qrSvgLib,
    "./lib/validation": validationLib,
  };
  const exportsObj: Record<string, unknown> = {};
  const customRequire = (id: string): unknown => {
    if (id in modules) return modules[id];
    throw new Error(`Unexpected import in workspace-actions.ts: ${id}`);
  };
  const fn = new Function("__require", "exports", transformed);
  fn(customRequire, exportsObj);
  return exportsObj;
}

const workspaceActions = loadWorkspaceActionsModule();
const previewMigrationBundle = workspaceActions.previewMigrationBundle;
const applyMigrationBundle = workspaceActions.applyMigrationBundle;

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
    expect(openedHex.mobileDevices[0]?.refreshExpiresAt).toBe("9999-12-31T23:59:59.000Z");
    expect(openedB64.participants).toHaveLength(1);
    expect(summarizeMigrationBundle(openedHex)).toEqual({
      congregationName: "Central Congregation",
      exportedAt: "2026-12-25T12:00:00.000Z",
      participantCount: 1,
      weekCount: 1,
      partCount: 1,
      deviceCount: 1,
      deferredModules: [
        { module: "web_push_subscriptions", count: 14 },
        { module: "field_service_reports", count: 320 },
      ],
    });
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
});

type ActionHandler<TInput, TResult> = (
  ctx: { db: unknown; user: { id: number } | null },
  input: TInput,
) => Promise<TResult>;

const runPreviewMigration = previewMigrationBundle as unknown as ActionHandler<
  { bundleJson: string; transferKey: string },
  {
    ok: boolean;
    congregationName: string;
    exportedAt: string;
    participantsToCreate: number;
    participantsToUpdate: number;
    weeksToCreate: number;
    weeksToUpdate: number;
    partsToCreate: number;
    partsToUpdate: number;
    devicesToCreate: number;
    devicesToUpdate: number;
    deferredModules: { module: string; count: number }[];
  }
>;

const runApplyMigration = applyMigrationBundle as unknown as ActionHandler<
  { bundleJson: string; transferKey: string; confirmImport?: string },
  {
    ok: boolean;
    congregationName: string;
    participantsCreated: number;
    participantsUpdated: number;
    weeksCreated: number;
    weeksUpdated: number;
    partsCreated: number;
    partsUpdated: number;
    devicesCreated: number;
    devicesUpdated: number;
    deferredModules: { module: string; count: number }[];
  }
>;

function makeMockDb(initial?: {
  workspace_settings?: { id: number; singletonKey: string }[];
  participants?: { id: number; participantUid: string }[];
  meeting_weeks?: { id: number; weekUid: string }[];
  meeting_parts?: { id: number; partUid: string }[];
  mobile_devices?: { id: number; deviceUid: string }[];
}) {
  let nextId = 100;
  const makeTable = <TRow extends { id: number }>(rows: TRow[]) => ({
    list: vi.fn(async (_opts?: unknown) => rows),
    create: vi.fn(async (data: Record<string, unknown>) => ({ id: (nextId += 1), ...data })),
    update: vi.fn(async (id: number, data: Record<string, unknown>) => ({ id, ...data })),
  });

  return {
    system: {
      workspace_settings: makeTable(initial?.workspace_settings ?? []),
      participants: makeTable(initial?.participants ?? []),
      meeting_weeks: makeTable(initial?.meeting_weeks ?? []),
      meeting_parts: makeTable(initial?.meeting_parts ?? []),
      mobile_devices: makeTable(initial?.mobile_devices ?? []),
      audit_events: makeTable([]),
    },
  };
}

describe("migration bundle workspace actions", () => {
  const originalDataKey = process.env.CLM_DATA_KEY;
  const originalTokenKey = process.env.CLM_TOKEN_KEY;

  afterEach(() => {
    if (originalDataKey === undefined) {
      delete process.env.CLM_DATA_KEY;
    } else {
      process.env.CLM_DATA_KEY = originalDataKey;
    }
    if (originalTokenKey === undefined) {
      delete process.env.CLM_TOKEN_KEY;
    } else {
      process.env.CLM_TOKEN_KEY = originalTokenKey;
    }
  });

  function setDistinctKeys(): void {
    process.env.CLM_DATA_KEY = randomBytes(32).toString("hex");
    process.env.CLM_TOKEN_KEY = randomBytes(32).toString("hex");
  }

  it("previewMigrationBundle loads all four tables with expected limits and counts creates vs updates", async () => {
    setDistinctKeys();
    const transferKey = randomBytes(32).toString("hex");
    const base = makeSampleBundle();
    const spki2 = makeCanonicalP256SpkiB64();
    const bundle = makeSampleBundle({
      participants: [
        base.participants[0]!,
        {
          participantUid: "part_person_02",
          displayName: "Pat Publisher",
          groupLabel: "Group 2",
          roleKind: "publisher",
          active: true,
          privacyNoticeRevisionAck: 1,
        },
      ],
      meetingWeeks: [
        base.meetingWeeks[0]!,
        {
          ...base.meetingWeeks[0]!,
          weekUid: "week_2027_01_11",
          weekDate: "JANUARY 11",
          meetingDate: "2027-01-14",
          weekendDate: "2027-01-17",
        },
      ],
      meetingParts: [
        base.meetingParts[0]!,
        {
          ...base.meetingParts[0]!,
          partUid: "mpart_open_02",
          weekUid: "week_2027_01_11",
          assignedParticipantUid: "part_person_02",
        },
      ],
      mobileDevices: [
        base.mobileDevices[0]!,
        {
          ...base.mobileDevices[0]!,
          deviceUid: "device_pixel_02",
          participantUid: "part_person_02",
          publicKeySpkiB64: spki2,
        },
      ],
    });
    const sealed = encryptMigrationBundle(bundle, transferKey);

    const db = makeMockDb({
      participants: [{ id: 10, participantUid: "part_person_01" }],
      meeting_weeks: [{ id: 20, weekUid: "week_2027_01_04" }],
      meeting_parts: [{ id: 30, partUid: "mpart_open_01" }],
      mobile_devices: [{ id: 40, deviceUid: "device_pixel_01" }],
    });

    const result = await runPreviewMigration(
      { db, user: { id: 1 } },
      { bundleJson: sealed, transferKey },
    );

    expect(db.system.participants.list).toHaveBeenCalledWith({ limit: 2500 });
    expect(db.system.meeting_weeks.list).toHaveBeenCalledWith({ limit: 1000 });
    expect(db.system.meeting_parts.list).toHaveBeenCalledWith({ limit: 6000 });
    expect(db.system.mobile_devices.list).toHaveBeenCalledWith({ limit: 1000 });

    expect(result).toEqual({
      ok: true,
      congregationName: "Central Congregation",
      exportedAt: "2026-12-25T12:00:00.000Z",
      participantsToCreate: 1,
      participantsToUpdate: 1,
      weeksToCreate: 1,
      weeksToUpdate: 1,
      partsToCreate: 1,
      partsToUpdate: 1,
      devicesToCreate: 1,
      devicesToUpdate: 1,
      deferredModules: bundle.deferredModules,
    });
  });

  it("applyMigrationBundle writes shared upsert payloads and branch-specific fields on create for all five entities", async () => {
    setDistinctKeys();
    const transferKey = randomBytes(32).toString("hex");
    const bundle = makeSampleBundle();
    const sealed = encryptMigrationBundle(bundle, transferKey);
    const db = makeMockDb();

    const result = await runApplyMigration(
      { db, user: { id: 7 } },
      { bundleJson: sealed, transferKey, confirmImport: "on" },
    );

    expect(result).toEqual({
      ok: true,
      congregationName: "Central Congregation",
      participantsCreated: 1,
      participantsUpdated: 0,
      weeksCreated: 1,
      weeksUpdated: 0,
      partsCreated: 1,
      partsUpdated: 0,
      devicesCreated: 1,
      devicesUpdated: 0,
      deferredModules: bundle.deferredModules,
    });

    // workspace_settings create includes singletonKey and all shared fields
    expect(db.system.workspace_settings.create).toHaveBeenCalledTimes(1);
    expect(db.system.workspace_settings.update).not.toHaveBeenCalled();
    const settingsPayload = db.system.workspace_settings.create.mock.calls[0]![0];
    expect(settingsPayload).toMatchObject({
      singletonKey: "default",
      congregationName: bundle.sourceSite.congregationName,
      timezone: bundle.sourceSite.timezone,
      midweekMeetingDay: bundle.sourceSite.midweekMeetingDay,
      weekendMeetingDay: bundle.sourceSite.weekendMeetingDay,
      publicTalkLabel: bundle.sourceSite.publicTalkLabel,
      privacyNoticeEnabled: bundle.sourceSite.privacyNoticeEnabled,
      privacyNoticeRevision: bundle.sourceSite.privacyNoticeRevision,
      privacyNoticeText: bundle.sourceSite.privacyNoticeText,
      privacyNoticeButtonLabel: bundle.sourceSite.privacyNoticeButtonLabel,
    });
    expect(typeof settingsPayload.updatedAt).toBe("string");

    // participants create includes participantUid, createdAt, and shared fields
    expect(db.system.participants.create).toHaveBeenCalledTimes(1);
    const participantPayload = db.system.participants.create.mock.calls[0]![0];
    expect(participantPayload).toMatchObject({
      participantUid: "part_person_01",
      displayName: "Chris Coordinator",
      groupLabel: "Group 1",
      roleKind: "coordinator",
      active: true,
      privacyNoticeRevisionAck: 2,
    });
    expect(typeof participantPayload.createdAt).toBe("string");
    const createdParticipantId = (await db.system.participants.create.mock.results[0]!.value).id;

    // meeting_weeks create includes weekUid, createdAt, and shared fields
    expect(db.system.meeting_weeks.create).toHaveBeenCalledTimes(1);
    const weekPayload = db.system.meeting_weeks.create.mock.calls[0]![0];
    expect(weekPayload).toMatchObject({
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
    });
    expect(typeof weekPayload.createdAt).toBe("string");
    const createdWeekId = (await db.system.meeting_weeks.create.mock.results[0]!.value).id;

    // meeting_parts create resolves newly created weekId and participantId
    expect(db.system.meeting_parts.create).toHaveBeenCalledTimes(1);
    const partPayload = db.system.meeting_parts.create.mock.calls[0]![0];
    expect(partPayload).toMatchObject({
      partUid: "mpart_open_01",
      weekId: createdWeekId,
      section: "treasures",
      partNumber: 1,
      title: "Opening Comments",
      duration: 1,
      partType: "openingComments",
      requiresAssistant: false,
      assignedParticipantId: createdParticipantId,
      assistantParticipantId: null,
    });
    expect(typeof partPayload.createdAt).toBe("string");

    // mobile_devices create resolves newly created participantId and omits revokedAt
    expect(db.system.mobile_devices.create).toHaveBeenCalledTimes(1);
    const devicePayload = db.system.mobile_devices.create.mock.calls[0]![0];
    expect(devicePayload).toMatchObject({
      deviceUid: "device_pixel_01",
      participantId: createdParticipantId,
      mode: "admin",
      platform: "android",
      deviceName: "Pixel 8",
      appVersion: "0.69.0",
      publicKeySpkiB64: bundle.mobileDevices[0]!.publicKeySpkiB64,
      scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
      accessTokenHash: "a".repeat(64),
      refreshTokenHash: "b".repeat(64),
      inboxVersionTokenHash: "c".repeat(64),
    });
    expect(typeof devicePayload.createdAt).toBe("string");
    expect("revokedAt" in devicePayload).toBe(false);

    // audit event written
    expect(db.system.audit_events.create).toHaveBeenCalledTimes(1);
    expect(db.system.audit_events.create.mock.calls[0]![0]).toMatchObject({
      action: "workspace.migration_imported",
      targetType: "workspace",
      actorUserId: 7,
      outcome: "ok",
    });
  });

  it("applyMigrationBundle writes shared upsert payloads and sets revokedAt: null only on mobile device updates", async () => {
    setDistinctKeys();
    const transferKey = randomBytes(32).toString("hex");
    const bundle = makeSampleBundle();
    const sealed = encryptMigrationBundle(bundle, transferKey);

    const db = makeMockDb({
      workspace_settings: [{ id: 1, singletonKey: "default" }],
      participants: [{ id: 11, participantUid: "part_person_01" }],
      meeting_weeks: [{ id: 22, weekUid: "week_2027_01_04" }],
      meeting_parts: [{ id: 33, partUid: "mpart_open_01" }],
      mobile_devices: [{ id: 44, deviceUid: "device_pixel_01" }],
    });

    const result = await runApplyMigration(
      { db, user: { id: 9 } },
      { bundleJson: sealed, transferKey, confirmImport: "true" },
    );

    expect(result).toEqual({
      ok: true,
      congregationName: "Central Congregation",
      participantsCreated: 0,
      participantsUpdated: 1,
      weeksCreated: 0,
      weeksUpdated: 1,
      partsCreated: 0,
      partsUpdated: 1,
      devicesCreated: 0,
      devicesUpdated: 1,
      deferredModules: bundle.deferredModules,
    });

    // workspace_settings update omits singletonKey
    expect(db.system.workspace_settings.create).not.toHaveBeenCalled();
    expect(db.system.workspace_settings.update).toHaveBeenCalledTimes(1);
    const [settingsId, settingsPatch] = db.system.workspace_settings.update.mock.calls[0]!;
    expect(settingsId).toBe(1);
    expect(settingsPatch).toMatchObject({
      congregationName: bundle.sourceSite.congregationName,
      timezone: bundle.sourceSite.timezone,
      midweekMeetingDay: bundle.sourceSite.midweekMeetingDay,
      weekendMeetingDay: bundle.sourceSite.weekendMeetingDay,
      publicTalkLabel: bundle.sourceSite.publicTalkLabel,
      privacyNoticeEnabled: bundle.sourceSite.privacyNoticeEnabled,
      privacyNoticeRevision: bundle.sourceSite.privacyNoticeRevision,
      privacyNoticeText: bundle.sourceSite.privacyNoticeText,
      privacyNoticeButtonLabel: bundle.sourceSite.privacyNoticeButtonLabel,
    });
    expect("singletonKey" in settingsPatch).toBe(false);

    // participants update omits participantUid and createdAt
    expect(db.system.participants.create).not.toHaveBeenCalled();
    const [participantId, participantPatch] = db.system.participants.update.mock.calls[0]!;
    expect(participantId).toBe(11);
    expect(participantPatch).toEqual({
      displayName: "Chris Coordinator",
      groupLabel: "Group 1",
      roleKind: "coordinator",
      active: true,
      privacyNoticeRevisionAck: 2,
    });

    // meeting_weeks update omits weekUid and createdAt
    expect(db.system.meeting_weeks.create).not.toHaveBeenCalled();
    const [weekId, weekPatch] = db.system.meeting_weeks.update.mock.calls[0]!;
    expect(weekId).toBe(22);
    expect(weekPatch).toEqual({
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
    });

    // meeting_parts update omits partUid and createdAt
    expect(db.system.meeting_parts.create).not.toHaveBeenCalled();
    const [partId, partPatch] = db.system.meeting_parts.update.mock.calls[0]!;
    expect(partId).toBe(33);
    expect(partPatch).toEqual({
      weekId: 22,
      section: "treasures",
      partNumber: 1,
      title: "Opening Comments",
      duration: 1,
      partType: "openingComments",
      requiresAssistant: false,
      assignedParticipantId: 11,
      assistantParticipantId: null,
    });

    // mobile_devices update sets revokedAt: null and omits deviceUid and createdAt
    expect(db.system.mobile_devices.create).not.toHaveBeenCalled();
    const [deviceId, devicePatch] = db.system.mobile_devices.update.mock.calls[0]!;
    expect(deviceId).toBe(44);
    expect(devicePatch).toMatchObject({
      participantId: 11,
      mode: "admin",
      platform: "android",
      deviceName: "Pixel 8",
      appVersion: "0.69.0",
      publicKeySpkiB64: bundle.mobileDevices[0]!.publicKeySpkiB64,
      scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
      accessTokenHash: "a".repeat(64),
      refreshTokenHash: "b".repeat(64),
      inboxVersionTokenHash: "c".repeat(64),
      revokedAt: null,
    });
    expect("deviceUid" in devicePatch).toBe(false);
    expect("createdAt" in devicePatch).toBe(false);
  });
});

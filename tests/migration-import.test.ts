import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encryptMigrationBundle, type MigrationBundleV1 } from "../sp/lib/migration-bundle";
import {
  buildCanonicalRequest,
  deriveInboxVersionToken,
  hashInboxVersionToken,
  hashMobileSecret,
} from "../sp/lib/mobile-auth";
import { GET as getMobileMe } from "../sp/app/clm-mobile/v1/me/route";
import { applyMigrationBundle, previewMigrationBundle } from "../sp/workspace-actions";

type Row = Record<string, unknown> & { id: number };

class InMemoryTable {
  rows: Row[];
  updateCalls: { id: number; data: Record<string, unknown> }[] = [];
  private nextId: number;

  constructor(initialRows: Row[] = []) {
    this.rows = initialRows.map((row) => ({ ...row }));
    let maxId = 0;
    for (const row of this.rows) {
      if (row.id > maxId) maxId = row.id;
    }
    this.nextId = maxId + 1;
  }

  async list(opts?: { where?: Record<string, unknown>; limit?: number }): Promise<Row[]> {
    let out = this.rows;
    if (opts?.where) {
      const entries = Object.entries(opts.where);
      out = out.filter((row) =>
        entries.every(([k, v]) => {
          if (
            v !== null &&
            typeof v === "object" &&
            "in" in v &&
            Array.isArray((v as { in: unknown[] }).in)
          ) {
            return (v as { in: unknown[] }).in.includes(row[k]);
          }
          return row[k] === v;
        }),
      );
    }
    if (typeof opts?.limit === "number") {
      out = out.slice(0, opts.limit);
    }
    return out.map((row) => ({ ...row }));
  }

  async get(id: number): Promise<Row | null> {
    const found = this.rows.find((row) => row.id === id);
    return found ? { ...found } : null;
  }

  async create(data: Record<string, unknown>): Promise<Row> {
    const row: Row = {
      revokedAt: null,
      ...data,
      id: this.nextId++,
    };
    this.rows.push(row);
    return { ...row };
  }

  async update(id: number, data: Record<string, unknown>): Promise<Row> {
    this.updateCalls.push({ id, data: { ...data } });
    const idx = this.rows.findIndex((row) => row.id === id);
    if (idx === -1) {
      throw new Error(`Row ${id} not found`);
    }
    this.rows[idx] = { ...this.rows[idx]!, ...data, id };
    return { ...this.rows[idx]! };
  }
}

function makeFakeDb(seed?: {
  workspace_settings?: Row[];
  participants?: Row[];
  meeting_weeks?: Row[];
  meeting_parts?: Row[];
  mobile_devices?: Row[];
  mobile_request_nonces?: Row[];
  hall_bridge_cards?: Row[];
  audit_events?: Row[];
}) {
  return {
    system: {
      workspace_settings: new InMemoryTable(seed?.workspace_settings ?? []),
      participants: new InMemoryTable(seed?.participants ?? []),
      meeting_weeks: new InMemoryTable(seed?.meeting_weeks ?? []),
      meeting_parts: new InMemoryTable(seed?.meeting_parts ?? []),
      mobile_devices: new InMemoryTable(seed?.mobile_devices ?? []),
      mobile_request_nonces: new InMemoryTable(seed?.mobile_request_nonces ?? []),
      hall_bridge_cards: new InMemoryTable(seed?.hall_bridge_cards ?? []),
      audit_events: new InMemoryTable(seed?.audit_events ?? []),
      migration_previews: new InMemoryTable([]),
      service_reports: new InMemoryTable([]),
      attendance_records: new InMemoryTable([]),
      notices: new InMemoryTable([]),
      special_events: new InMemoryTable([]),
      public_talks: new InMemoryTable([]),
      territories: new InMemoryTable([]),
      field_service_arrangements: new InMemoryTable([]),
      group_visits: new InMemoryTable([]),
    },
  };
}

function makeDeviceCredentials(deviceUid: string, tokenKey: Buffer) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicKeySpkiB64 = Buffer.from(publicKey.export({ format: "der", type: "spki" })).toString(
    "base64",
  );
  const accessToken = `tok_access_${deviceUid}_${randomBytes(12).toString("base64url")}`;
  const refreshToken = `tok_refresh_${deviceUid}_${randomBytes(12).toString("base64url")}`;
  const accessTokenHash = hashMobileSecret("mobile.access", accessToken, tokenKey);
  const refreshTokenHash = hashMobileSecret("mobile.refresh", refreshToken, tokenKey);
  const inboxVersionTokenHash = hashInboxVersionToken(
    deriveInboxVersionToken(deviceUid, tokenKey),
    tokenKey,
  );
  return {
    privateKey,
    publicKeySpkiB64,
    accessToken,
    refreshToken,
    accessTokenHash,
    refreshTokenHash,
    inboxVersionTokenHash,
  };
}

function makeSignedMeRequest(params: {
  deviceUid: string;
  accessToken: string;
  privateKey: KeyObject;
  nonce: string;
}) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const canonical = buildCanonicalRequest({
    method: "GET",
    route: "/clm-mobile/v1/me",
    query: {},
    body: "",
    timestamp,
    nonce: params.nonce,
    token: params.accessToken,
  });
  const signer = createSign("sha256");
  signer.update(canonical, "utf8");
  const signature = signer.sign(params.privateKey).toString("base64url");

  return {
    headers: {
      authorization: `Bearer ${params.accessToken}`,
      "x-clm-device-id": params.deviceUid,
      "x-clm-timestamp": timestamp,
      "x-clm-nonce": params.nonce,
      "x-clm-signature": signature,
    },
    query: {
      entries: () => [] as [string, string][],
    },
    body: "",
  };
}

function makeBundle(devices: MigrationBundleV1["mobileDevices"]): MigrationBundleV1 {
  return {
    schemaVersion: 1,
    exportedAt: "2026-12-25T12:00:00.000Z",
    sourceSite: {
      congregationName: "Central Congregation",
      timezone: "Africa/Johannesburg",
      midweekMeetingDay: "thursday",
      weekendMeetingDay: "sunday",
      publicTalkLabel: "Public talk",
      privacyNoticeEnabled: false,
      privacyNoticeRevision: 1,
      privacyNoticeText: null,
      privacyNoticeButtonLabel: "I understand",
    },
    participants: [
      {
        participantUid: "part_admin_0001",
        displayName: "Chris Coordinator",
        groupLabel: "Group 1",
        roleKind: "coordinator",
        active: true,
        privacyNoticeRevisionAck: 1,
      },
    ],
    meetingWeeks: [],
    meetingParts: [],
    mobileDevices: devices,
    deferredModules: [],
  };
}

type MutationFn = (ctx: unknown, input: unknown) => Promise<Record<string, unknown>>;

const previewMutation = previewMigrationBundle as unknown as MutationFn;
const applyMutation = applyMigrationBundle as unknown as MutationFn;

describe("migration import device revocation preservation", () => {
  const prevDataKey = process.env.CLM_DATA_KEY;
  const prevTokenKey = process.env.CLM_TOKEN_KEY;
  let tokenKeyBuf: Buffer;
  let transferKeyHex: string;
  const adminUser = { id: 1, role: "admin" };

  beforeEach(() => {
    const dataKeyBuf = randomBytes(32);
    tokenKeyBuf = randomBytes(32);
    transferKeyHex = randomBytes(32).toString("hex");
    process.env.CLM_DATA_KEY = dataKeyBuf.toString("hex");
    process.env.CLM_TOKEN_KEY = tokenKeyBuf.toString("hex");
  });

  afterEach(() => {
    if (prevDataKey === undefined) {
      delete process.env.CLM_DATA_KEY;
    } else {
      process.env.CLM_DATA_KEY = prevDataKey;
    }
    if (prevTokenKey === undefined) {
      delete process.env.CLM_TOKEN_KEY;
    } else {
      process.env.CLM_TOKEN_KEY = prevTokenKey;
    }
  });

  it("reports revoked existing devices in devicesSkippedRevoked during previewMigrationBundle", async () => {
    const revokedCreds = makeDeviceCredentials("dev_revoked_0001", tokenKeyBuf);
    const activeCreds = makeDeviceCredentials("dev_active_0002", tokenKeyBuf);
    const newCreds = makeDeviceCredentials("dev_brandnew_0003", tokenKeyBuf);

    const db = makeFakeDb({
      participants: [
        {
          id: 1,
          participantUid: "part_admin_0001",
          displayName: "Chris Coordinator",
          groupLabel: "Group 1",
          roleKind: "coordinator",
          active: true,
          privacyNoticeRevisionAck: 1,
        },
      ],
      mobile_devices: [
        {
          id: 10,
          deviceUid: "dev_revoked_0001",
          participantId: 1,
          mode: "admin",
          platform: "android",
          deviceName: "Old Revoked Phone",
          appVersion: "0.69.0",
          publicKeySpkiB64: revokedCreds.publicKeySpkiB64,
          scopesJson: JSON.stringify(["schedule:read"]),
          accessTokenHash: revokedCreds.accessTokenHash,
          accessExpiresAt: "2099-12-31T23:59:59.000Z",
          refreshTokenHash: revokedCreds.refreshTokenHash,
          refreshExpiresAt: "9999-12-31T23:59:59.000Z",
          inboxVersionTokenHash: revokedCreds.inboxVersionTokenHash,
          revokedAt: "2026-12-27T00:00:00.000Z",
          lastSeenAt: "2026-12-26T00:00:00.000Z",
        },
        {
          id: 11,
          deviceUid: "dev_active_0002",
          participantId: 1,
          mode: "admin",
          platform: "android",
          deviceName: "Active Phone",
          appVersion: "0.69.0",
          publicKeySpkiB64: activeCreds.publicKeySpkiB64,
          scopesJson: JSON.stringify(["schedule:read"]),
          accessTokenHash: activeCreds.accessTokenHash,
          accessExpiresAt: "2099-12-31T23:59:59.000Z",
          refreshTokenHash: activeCreds.refreshTokenHash,
          refreshExpiresAt: "9999-12-31T23:59:59.000Z",
          inboxVersionTokenHash: activeCreds.inboxVersionTokenHash,
          revokedAt: null,
          lastSeenAt: "2026-12-26T00:00:00.000Z",
        },
      ],
    });

    const bundle = makeBundle([
      {
        deviceUid: "dev_revoked_0001",
        participantUid: "part_admin_0001",
        mode: "admin",
        platform: "android",
        deviceName: "Restored Name",
        appVersion: "0.70.0",
        publicKeySpkiB64: revokedCreds.publicKeySpkiB64,
        scopes: ["schedule:read"],
        accessTokenHash: revokedCreds.accessTokenHash,
        accessExpiresAt: "2099-12-31 23:59:59",
        refreshTokenHash: revokedCreds.refreshTokenHash,
        refreshExpiresAt: "9999-12-31 23:59:59",
        inboxVersionTokenHash: revokedCreds.inboxVersionTokenHash,
        lastSeenAt: "2026-12-25 11:55:00",
      },
      {
        deviceUid: "dev_active_0002",
        participantUid: "part_admin_0001",
        mode: "admin",
        platform: "android",
        deviceName: "Active Phone Updated",
        appVersion: "0.70.0",
        publicKeySpkiB64: activeCreds.publicKeySpkiB64,
        scopes: ["schedule:read"],
        accessTokenHash: activeCreds.accessTokenHash,
        accessExpiresAt: "2099-12-31 23:59:59",
        refreshTokenHash: activeCreds.refreshTokenHash,
        refreshExpiresAt: "9999-12-31 23:59:59",
        inboxVersionTokenHash: activeCreds.inboxVersionTokenHash,
        lastSeenAt: "2026-12-25 11:55:00",
      },
      {
        deviceUid: "dev_brandnew_0003",
        participantUid: "part_admin_0001",
        mode: "admin",
        platform: "android",
        deviceName: "New Phone",
        appVersion: "0.70.0",
        publicKeySpkiB64: newCreds.publicKeySpkiB64,
        scopes: ["schedule:read"],
        accessTokenHash: newCreds.accessTokenHash,
        accessExpiresAt: "2099-12-31 23:59:59",
        refreshTokenHash: newCreds.refreshTokenHash,
        refreshExpiresAt: "9999-12-31 23:59:59",
        inboxVersionTokenHash: newCreds.inboxVersionTokenHash,
        lastSeenAt: "2026-12-25 11:55:00",
      },
    ]);

    const bundleJson = encryptMigrationBundle(bundle, transferKeyHex);
    const preview = await previewMutation(
      { db, user: adminUser },
      { bundleJson, transferKey: transferKeyHex },
    );

    expect(preview.ok).toBe(true);
    expect(preview.devicesToCreate).toBe(1);
    expect(preview.devicesToUpdate).toBe(1);
    expect(preview.devicesSkippedRevoked).toBe(1);
  });

  it("preserves revokedAt and keeps GET /clm-mobile/v1/me returning 401 after applyMigrationBundle", async () => {
    const revokedCreds = makeDeviceCredentials("dev_revoked_0001", tokenKeyBuf);
    const activeCreds = makeDeviceCredentials("dev_active_0002", tokenKeyBuf);
    const revokedAtTs = "2026-12-27T00:00:00.000Z";

    const db = makeFakeDb({
      participants: [
        {
          id: 1,
          participantUid: "part_admin_0001",
          displayName: "Chris Coordinator",
          groupLabel: "Group 1",
          roleKind: "coordinator",
          active: true,
          privacyNoticeRevisionAck: 1,
        },
      ],
      mobile_devices: [
        {
          id: 10,
          deviceUid: "dev_revoked_0001",
          participantId: 1,
          mode: "admin",
          platform: "android",
          deviceName: "Revoked Admin Phone",
          appVersion: "0.69.0",
          publicKeySpkiB64: revokedCreds.publicKeySpkiB64,
          scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
          accessTokenHash: revokedCreds.accessTokenHash,
          accessExpiresAt: "2099-12-31T23:59:59.000Z",
          refreshTokenHash: revokedCreds.refreshTokenHash,
          refreshExpiresAt: "9999-12-31T23:59:59.000Z",
          inboxVersionTokenHash: revokedCreds.inboxVersionTokenHash,
          revokedAt: revokedAtTs,
          lastSeenAt: "2026-12-26T00:00:00.000Z",
        },
        {
          id: 11,
          deviceUid: "dev_active_0002",
          participantId: 1,
          mode: "admin",
          platform: "android",
          deviceName: "Active Admin Phone",
          appVersion: "0.69.0",
          publicKeySpkiB64: activeCreds.publicKeySpkiB64,
          scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
          accessTokenHash: activeCreds.accessTokenHash,
          accessExpiresAt: "2099-12-31T23:59:59.000Z",
          refreshTokenHash: activeCreds.refreshTokenHash,
          refreshExpiresAt: "9999-12-31T23:59:59.000Z",
          inboxVersionTokenHash: activeCreds.inboxVersionTokenHash,
          revokedAt: null,
          lastSeenAt: "2026-12-26T00:00:00.000Z",
        },
      ],
    });

    // Before import: revoked device is rejected with HTTP 401
    const preRes = await getMobileMe(
      makeSignedMeRequest({
        deviceUid: "dev_revoked_0001",
        accessToken: revokedCreds.accessToken,
        privateKey: revokedCreds.privateKey,
        nonce: "nonce_before_import_0001",
      }) as never,
      { db } as never,
    );
    expect(preRes.status).toBe(401);

    // Import bundle containing both the revoked device and the active device
    const bundle = makeBundle([
      {
        deviceUid: "dev_revoked_0001",
        participantUid: "part_admin_0001",
        mode: "admin",
        platform: "android",
        deviceName: "Attempted Reactivation Name",
        appVersion: "0.70.0",
        publicKeySpkiB64: revokedCreds.publicKeySpkiB64,
        scopes: ["schedule:read", "assignments:self"],
        accessTokenHash: revokedCreds.accessTokenHash,
        accessExpiresAt: "2099-12-31 23:59:59",
        refreshTokenHash: revokedCreds.refreshTokenHash,
        refreshExpiresAt: "9999-12-31 23:59:59",
        inboxVersionTokenHash: revokedCreds.inboxVersionTokenHash,
        lastSeenAt: "2026-12-25 11:55:00",
      },
      {
        deviceUid: "dev_active_0002",
        participantUid: "part_admin_0001",
        mode: "admin",
        platform: "android",
        deviceName: "Active Admin Phone v2",
        appVersion: "0.70.0",
        publicKeySpkiB64: activeCreds.publicKeySpkiB64,
        scopes: ["schedule:read", "assignments:self"],
        accessTokenHash: activeCreds.accessTokenHash,
        accessExpiresAt: "2099-12-31 23:59:59",
        refreshTokenHash: activeCreds.refreshTokenHash,
        refreshExpiresAt: "9999-12-31 23:59:59",
        inboxVersionTokenHash: activeCreds.inboxVersionTokenHash,
        lastSeenAt: "2026-12-25 11:55:00",
      },
    ]);
    const bundleJson = encryptMigrationBundle(bundle, transferKeyHex);

    const applyResult = await applyMutation(
      { db, user: adminUser },
      { bundleJson, transferKey: transferKeyHex, confirmImport: "on" },
    );

    expect(applyResult.ok).toBe(true);
    expect(applyResult.devicesCreated).toBe(0);
    expect(applyResult.devicesUpdated).toBe(1);
    expect(applyResult.devicesSkippedRevoked).toBe(1);

    // Revoked device row must remain untouched and keep its revokedAt timestamp
    const revokedRow = db.system.mobile_devices.rows.find(
      (r) => r.deviceUid === "dev_revoked_0001",
    );
    expect(revokedRow?.revokedAt).toBe(revokedAtTs);
    expect(revokedRow?.deviceName).toBe("Revoked Admin Phone");
    expect(db.system.mobile_devices.updateCalls.some((c) => c.id === 10)).toBe(false);

    // Active device update must not write revokedAt: null
    const activeUpdateCall = db.system.mobile_devices.updateCalls.find((c) => c.id === 11);
    expect(activeUpdateCall).toBeDefined();
    expect("revokedAt" in (activeUpdateCall?.data ?? {})).toBe(false);

    // After import: revoked device still receives HTTP 401
    const postRevokedRes = await getMobileMe(
      makeSignedMeRequest({
        deviceUid: "dev_revoked_0001",
        accessToken: revokedCreds.accessToken,
        privateKey: revokedCreds.privateKey,
        nonce: "nonce_after_import_0002",
      }) as never,
      { db } as never,
    );
    expect(postRevokedRes.status).toBe(401);

    // Active device continues authenticating with HTTP 200
    const postActiveRes = await getMobileMe(
      makeSignedMeRequest({
        deviceUid: "dev_active_0002",
        accessToken: activeCreds.accessToken,
        privateKey: activeCreds.privateKey,
        nonce: "nonce_active_after_0003",
      }) as never,
      { db } as never,
    );
    expect(postActiveRes.status).toBe(200);
    expect("body" in postActiveRes && typeof postActiveRes.body === "string").toBe(true);
    const activeBody = JSON.parse((postActiveRes as { body: string }).body) as {
      deviceId: string;
      isAdministrator: boolean;
    };
    expect(activeBody.deviceId).toBe("dev_active_0002");
    expect(activeBody.isAdministrator).toBe(true);
  });

  it("previews extendedCounts and applies bundle.extended idempotently", async () => {
    const db = makeFakeDb({
      participants: [
        {
          id: 7,
          participantUid: "part_ext_existing",
          displayName: "Existing Pub",
          roleKind: "publisher",
          active: true,
        },
      ],
    });
    const transferKey = randomBytes(32).toString("hex");
    const bundle: MigrationBundleV1 = {
      schemaVersion: 1,
      exportedAt: "2026-12-31T10:00:00.000Z",
      sourceSite: {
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
      participants: [
        {
          participantUid: "part_ext_existing",
          displayName: "Existing Pub",
          groupLabel: "Group A",
          roleKind: "publisher",
          active: true,
          privacyNoticeRevisionAck: 1,
        },
      ],
      meetingWeeks: [],
      meetingParts: [],
      mobileDevices: [],
      deferredModules: [],
      extended: {
        fieldServiceReports: [
          {
            reportKey: "part_ext_existing:2026-12",
            participantUid: "part_ext_existing",
            year: 2026,
            month: 12,
            sharedInMinistry: true,
            bibleStudies: 1,
            auxiliaryPioneer: false,
            hoursTenths: 0,
            creditHoursTenths: 0,
            remarks: null,
            submittedBy: "self",
            submittedByParticipantUid: "part_ext_existing",
            locked: false,
          },
        ],
        meetingAttendance: [],
        notices: [
          {
            noticeUid: "notice_ext_001",
            title: "Welcome",
            body: "Test notice body",
            category: "general",
            isPinned: false,
            isStanding: false,
            audienceType: "all",
            audienceGroupLabel: null,
            authorParticipantUid: "part_ext_existing",
            authorName: "Existing Pub",
            expiresAt: "2027-01-31T23:59:59.000Z",
            turnedOffAt: null,
            revision: "rev_ext_0001",
          },
        ],
        specialEvents: [],
        publicTalks: [],
        territories: [],
        fieldServiceArrangements: [],
        groupVisits: [],
      },
    };
    const envelopeJson = encryptMigrationBundle(bundle, transferKey);
    const preview = (await previewMutation(
      { db, user: adminUser },
      { bundleJson: envelopeJson, transferKey },
    )) as { extendedCounts: { fieldServiceReports: number; notices: number } | null };
    expect(preview.extendedCounts?.fieldServiceReports).toBe(1);
    expect(preview.extendedCounts?.notices).toBe(1);

    const first = (await applyMutation(
      { db, user: adminUser },
      { bundleJson: envelopeJson, transferKey, confirmImport: "on" },
    )) as {
      extendedApplied: {
        fieldServiceReports: { created: number; updated: number; skipped: number };
        notices: { created: number; updated: number; skipped: number };
      } | null;
    };
    expect(first.extendedApplied?.fieldServiceReports).toEqual({
      created: 1,
      updated: 0,
      skipped: 0,
    });
    expect(first.extendedApplied?.notices).toEqual({ created: 1, updated: 0, skipped: 0 });
    expect(db.system.service_reports.rows[0]?.participantId).toBe(7);

    const second = (await applyMutation(
      { db, user: adminUser },
      { bundleJson: envelopeJson, transferKey, confirmImport: "on" },
    )) as {
      extendedApplied: {
        fieldServiceReports: { created: number; updated: number; skipped: number };
        notices: { created: number; updated: number; skipped: number };
      } | null;
    };
    expect(second.extendedApplied?.fieldServiceReports).toEqual({
      created: 0,
      updated: 1,
      skipped: 0,
    });
    expect(second.extendedApplied?.notices).toEqual({ created: 0, updated: 1, skipped: 0 });
    expect(db.system.service_reports.rows).toHaveLength(1);
    expect(db.system.notices.rows).toHaveLength(1);
  });
});

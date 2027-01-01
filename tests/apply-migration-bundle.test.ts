import { generateKeyPairSync, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptMigrationBundle, type MigrationBundleV1 } from "../sp/lib/migration-bundle";
import { deriveInboxVersionToken, hashInboxVersionToken } from "../sp/lib/mobile-auth";

const { MockHttpError } = vi.hoisted(() => {
  class MockHttpError extends Error {
    status: number;
    code: string;
    pointer?: string;

    constructor(status: number, code: string, message: string, pointer?: string) {
      super(message);
      this.status = status;
      this.code = code;
      this.pointer = pointer;
    }
  }
  return { MockHttpError };
});

vi.mock("spacepress", () => ({
  mutation: (_opts: unknown, handler: unknown) => handler,
  cron: (_schedule: string, handler: unknown) => ({
    handler,
    enqueue: async () => ({ id: "stub" }),
  }),
  job: (_optsOrHandler: unknown, maybeHandler?: unknown) => {
    const handler = typeof _optsOrHandler === "function" ? _optsOrHandler : maybeHandler;
    return { handler, enqueue: async () => ({ id: "stub" }) };
  },
}));

vi.mock("spacepress/server", () => ({
  HttpError: MockHttpError,
}));

vi.mock("spacepress/server/wp", () => ({
  home_url: (path = "/") => `https://example.test${path}`,
}));

import {
  MIGRATION_UPSERT_CHUNK_SIZE,
  applyMigrationBundle,
  type ApplyMigrationBundleInput,
} from "../sp/workspace-actions";

type ApplyMigrationHandler = (
  ctx: { db: { system: MockSystemDb }; user: { id: number } | null },
  input: ApplyMigrationBundleInput,
) => Promise<{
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
  devicesSkippedRevoked: number;
  deferredModules: { module: string; count: number }[];
}>;

const runApplyMigrationBundle = applyMigrationBundle as unknown as ApplyMigrationHandler;

interface TableRow {
  id: number;
  [key: string]: unknown;
}

interface DbMetrics {
  totalWaves: number;
  readWaves: number;
  writeWaves: number;
  maxInFlightWrites: number;
  writeEvents: { table: string; op: "create" | "update"; wave: number }[];
}

interface MockSystemDb {
  workspace_settings: MockKindApi;
  participants: MockKindApi;
  meeting_weeks: MockKindApi;
  meeting_parts: MockKindApi;
  mobile_devices: MockKindApi;
  audit_events: MockKindApi;
}

interface MockKindApi {
  list: (opts?: unknown) => Promise<TableRow[]>;
  create: (data: Record<string, unknown>) => Promise<TableRow>;
  update: (id: number, patch: Record<string, unknown>) => Promise<TableRow>;
}

function createMockDb(options?: {
  initial?: Partial<Record<keyof MockSystemDb, TableRow[]>>;
  failOn?: { table: keyof MockSystemDb; op: "create" | "update"; callIndex: number };
}) {
  const tables: Record<keyof MockSystemDb, TableRow[]> = {
    workspace_settings: [...(options?.initial?.workspace_settings ?? [])],
    participants: [...(options?.initial?.participants ?? [])],
    meeting_weeks: [...(options?.initial?.meeting_weeks ?? [])],
    meeting_parts: [...(options?.initial?.meeting_parts ?? [])],
    mobile_devices: [...(options?.initial?.mobile_devices ?? [])],
    audit_events: [...(options?.initial?.audit_events ?? [])],
  };

  let nextId = 1000;
  let inFlight = 0;
  let inFlightWrites = 0;
  const opCounts: Record<string, number> = {};

  const metrics: DbMetrics = {
    totalWaves: 0,
    readWaves: 0,
    writeWaves: 0,
    maxInFlightWrites: 0,
    writeEvents: [],
  };

  async function runOp<T>(
    kind: "read" | "write",
    table: keyof MockSystemDb,
    op: "list" | "create" | "update",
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
    if (kind === "write") {
      inFlightWrites += 1;
      if (inFlightWrites > metrics.maxInFlightWrites) {
        metrics.maxInFlightWrites = inFlightWrites;
      }
      metrics.writeEvents.push({ table, op: op as "create" | "update", wave: currentWave });
    }

    await new Promise<void>((resolve) => setImmediate(resolve));

    try {
      const key = `${table}:${op}`;
      opCounts[key] = (opCounts[key] ?? 0) + 1;
      if (
        options?.failOn &&
        options.failOn.table === table &&
        options.failOn.op === op &&
        opCounts[key] === options.failOn.callIndex
      ) {
        throw new Error(`Simulated ${table}.${op} failure`);
      }
      return fn();
    } finally {
      if (kind === "write") {
        inFlightWrites -= 1;
      }
      inFlight -= 1;
    }
  }

  function makeKind(table: keyof MockSystemDb): MockKindApi {
    return {
      list: async () =>
        runOp("read", table, "list", () => tables[table].map((row) => ({ ...row }))),
      create: async (data) =>
        runOp("write", table, "create", () => {
          const row: TableRow = { id: ++nextId, ...data };
          tables[table].push(row);
          return { ...row };
        }),
      update: async (id, patch) =>
        runOp("write", table, "update", () => {
          const idx = tables[table].findIndex((r) => r.id === id);
          if (idx === -1) throw new Error(`Row ${id} not found in ${table}`);
          const updated: TableRow = { ...tables[table][idx], ...patch, id };
          tables[table][idx] = updated;
          return { ...updated };
        }),
    };
  }

  const system: MockSystemDb = {
    workspace_settings: makeKind("workspace_settings"),
    participants: makeKind("participants"),
    meeting_weeks: makeKind("meeting_weeks"),
    meeting_parts: makeKind("meeting_parts"),
    mobile_devices: makeKind("mobile_devices"),
    audit_events: makeKind("audit_events"),
  };

  return {
    db: { system },
    tables,
    metrics,
    resetMetrics() {
      metrics.totalWaves = 0;
      metrics.readWaves = 0;
      metrics.writeWaves = 0;
      metrics.maxInFlightWrites = 0;
      metrics.writeEvents = [];
    },
  };
}

let cachedSpkiB64: string | null = null;
function getCanonicalP256SpkiB64(): string {
  if (!cachedSpkiB64) {
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    cachedSpkiB64 = Buffer.from(publicKey.export({ format: "der", type: "spki" })).toString(
      "base64",
    );
  }
  return cachedSpkiB64;
}

function buildSizedBundle(counts: {
  participants: number;
  weeks: number;
  parts: number;
  devices: number;
}): MigrationBundleV1 {
  const spki = getCanonicalP256SpkiB64();
  const pad = (n: number) => String(n).padStart(4, "0");
  const participants: MigrationBundleV1["participants"] = [];
  for (let i = 0; i < counts.participants; i += 1) {
    participants.push({
      participantUid: `person_${pad(i)}`,
      displayName: `Person ${i}`,
      groupLabel: `G${(i % 5) + 1}`,
      roleKind: i === 0 ? "coordinator" : "publisher",
      active: true,
      privacyNoticeRevisionAck: 1,
    });
  }

  const meetingWeeks: MigrationBundleV1["meetingWeeks"] = [];
  for (let i = 0; i < counts.weeks; i += 1) {
    meetingWeeks.push({
      weekUid: `week_${pad(i)}`,
      weekDate: `WEEK ${i + 1}`,
      bibleReading: "Genesis 1",
      meetingDate: "2027-01-07",
      weekendDate: "2027-01-10",
      scheduleMonth: "2027-01",
      cancelled: false,
      circuitVisit: false,
      rescheduled: false,
      archived: false,
      rowVersion: "0123456789abcdef",
    });
  }

  const meetingParts: MigrationBundleV1["meetingParts"] = [];
  for (let i = 0; i < counts.parts; i += 1) {
    const weekIdx = i % counts.weeks;
    const assignedIdx = i % counts.participants;
    const assistantIdx = counts.participants > 1 ? (i + 1) % counts.participants : null;
    meetingParts.push({
      partUid: `part_${pad(i)}`,
      weekUid: `week_${pad(weekIdx)}`,
      section: "treasures",
      partNumber: (i % 10) + 1,
      title: `Part ${i}`,
      duration: 5,
      partType: "talk",
      requiresAssistant: assistantIdx !== null && i % 3 === 0,
      assignedParticipantUid: `person_${pad(assignedIdx)}`,
      assistantParticipantUid:
        assistantIdx !== null && i % 3 === 0 ? `person_${pad(assistantIdx)}` : null,
    });
  }

  const mobileDevices: MigrationBundleV1["mobileDevices"] = [];
  for (let i = 0; i < counts.devices; i += 1) {
    const personIdx = i % counts.participants;
    mobileDevices.push({
      deviceUid: `device_${pad(i)}`,
      participantUid: `person_${pad(personIdx)}`,
      mode: i === 0 ? "admin" : "participant",
      platform: i % 2 === 0 ? "android" : "web",
      deviceName: `Phone ${i}`,
      appVersion: "0.69.0",
      publicKeySpkiB64: spki,
      scopes: i % 2 === 0 ? ["schedule:read"] : ["assignments:self"],
      accessTokenHash: "a".repeat(64),
      accessExpiresAt: "2026-12-25 12:15:00",
      refreshTokenHash: "b".repeat(64),
      refreshExpiresAt: "9999-12-31 23:59:59",
      inboxVersionTokenHash: i % 2 === 0 ? "c".repeat(64) : null,
      lastSeenAt: "2026-12-25 11:55:00",
    });
  }

  return {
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
    participants,
    meetingWeeks,
    meetingParts,
    mobileDevices,
    deferredModules: [{ module: "web_push_subscriptions", count: 4 }],
  };
}

describe("applyMigrationBundle batched upserts", () => {
  const originalDataKey = process.env.CLM_DATA_KEY;
  const originalTokenKey = process.env.CLM_TOKEN_KEY;
  const dataKeyHex = randomBytes(32).toString("hex");
  const tokenKeyHex = randomBytes(32).toString("hex");

  beforeEach(() => {
    process.env.CLM_DATA_KEY = dataKeyHex;
    process.env.CLM_TOKEN_KEY = tokenKeyHex;
  });

  afterEach(() => {
    if (originalDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = originalDataKey;
    if (originalTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = originalTokenKey;
  });

  it("resolves foreign keys, preserves mobile_devices.revokedAt on re-import, derives inbox token hash, and stays idempotent", async () => {
    const transferKey = randomBytes(32).toString("hex");
    const bundle = buildSizedBundle({ participants: 4, weeks: 2, parts: 6, devices: 2 });
    const bundleJson = encryptMigrationBundle(bundle, transferKey);

    const mock = createMockDb();

    // First import: everything created
    const first = await runApplyMigrationBundle(
      { db: mock.db, user: { id: 7 } },
      { bundleJson, transferKey, confirmImport: "on" },
    );

    expect(first).toEqual({
      ok: true,
      congregationName: "Central Congregation",
      participantsCreated: 4,
      participantsUpdated: 0,
      weeksCreated: 2,
      weeksUpdated: 0,
      partsCreated: 6,
      partsUpdated: 0,
      devicesCreated: 2,
      devicesUpdated: 0,
      devicesSkippedRevoked: 0,
      deferredModules: [{ module: "web_push_subscriptions", count: 4 }],
      extendedApplied: null,
    });

    expect(mock.tables.workspace_settings).toHaveLength(1);
    expect(mock.tables.participants).toHaveLength(4);
    expect(mock.tables.meeting_weeks).toHaveLength(2);
    expect(mock.tables.meeting_parts).toHaveLength(6);
    expect(mock.tables.mobile_devices).toHaveLength(2);
    expect(mock.tables.audit_events).toHaveLength(1);

    // Verify foreign key resolution for meeting_parts
    const participantIdByUid = new Map(
      mock.tables.participants.map((p) => [p.participantUid as string, p.id]),
    );
    const weekIdByUid = new Map(mock.tables.meeting_weeks.map((w) => [w.weekUid as string, w.id]));

    for (const part of bundle.meetingParts) {
      const stored = mock.tables.meeting_parts.find((r) => r.partUid === part.partUid);
      expect(stored).toBeDefined();
      expect(stored?.weekId).toBe(weekIdByUid.get(part.weekUid));
      expect(stored?.assignedParticipantId).toBe(
        part.assignedParticipantUid ? participantIdByUid.get(part.assignedParticipantUid) : null,
      );
      expect(stored?.assistantParticipantId).toBe(
        part.assistantParticipantUid ? participantIdByUid.get(part.assistantParticipantUid) : null,
      );
    }

    // Verify foreign key resolution & fallback inboxVersionTokenHash for mobile_devices
    const device0 = mock.tables.mobile_devices.find((d) => d.deviceUid === "device_0000");
    const device1 = mock.tables.mobile_devices.find((d) => d.deviceUid === "device_0001");
    expect(device0?.participantId).toBe(participantIdByUid.get("person_0000"));
    expect(device0?.inboxVersionTokenHash).toBe("c".repeat(64));
    expect(device1?.participantId).toBe(participantIdByUid.get("person_0001"));
    const expectedDerived = hashInboxVersionToken(
      deriveInboxVersionToken("device_0001", Buffer.from(tokenKeyHex, "hex")),
      Buffer.from(tokenKeyHex, "hex"),
    );
    expect(device1?.inboxVersionTokenHash).toBe(expectedDerived);

    // Verify audit event has no PII and ran last
    const audit = mock.tables.audit_events[0];
    expect(audit?.action).toBe("workspace.migration_imported");
    expect(audit?.actorUserId).toBe(7);
    expect(JSON.stringify(audit)).not.toContain("Person 0");
    expect(JSON.stringify(audit)).not.toContain(transferKey);

    // Simulate a revoked device before re-import
    device0!.revokedAt = "2026-12-26T00:00:00.000Z";
    mock.resetMetrics();

    // Second import: idempotent updates without duplicates, and revokedAt preserved
    const updatedBundle: MigrationBundleV1 = {
      ...bundle,
      sourceSite: { ...bundle.sourceSite, congregationName: "Updated Central Congregation" },
      participants: [
        ...bundle.participants.map((p) => ({ ...p, displayName: `${p.displayName} v2` })),
        {
          participantUid: "person_new0",
          displayName: "New Member",
          groupLabel: "G1",
          roleKind: "publisher",
          active: true,
          privacyNoticeRevisionAck: 2,
        },
      ],
    };
    const updatedJson = encryptMigrationBundle(updatedBundle, transferKey);

    const second = await runApplyMigrationBundle(
      { db: mock.db, user: { id: 7 } },
      { bundleJson: updatedJson, transferKey, confirmImport: "true" },
    );

    expect(second).toEqual({
      ok: true,
      congregationName: "Updated Central Congregation",
      participantsCreated: 1,
      participantsUpdated: 4,
      weeksCreated: 0,
      weeksUpdated: 2,
      partsCreated: 0,
      partsUpdated: 6,
      devicesCreated: 0,
      devicesUpdated: 1,
      devicesSkippedRevoked: 1,
      deferredModules: [{ module: "web_push_subscriptions", count: 4 }],
      extendedApplied: null,
    });

    expect(mock.tables.workspace_settings).toHaveLength(1);
    expect(mock.tables.workspace_settings[0]?.congregationName).toBe(
      "Updated Central Congregation",
    );
    expect(mock.tables.participants).toHaveLength(5);
    expect(mock.tables.meeting_weeks).toHaveLength(2);
    expect(mock.tables.meeting_parts).toHaveLength(6);
    expect(mock.tables.mobile_devices).toHaveLength(2);

    const reimportedDevice0 = mock.tables.mobile_devices.find((d) => d.deviceUid === "device_0000");
    expect(reimportedDevice0?.revokedAt).toBe("2026-12-26T00:00:00.000Z");
    expect(reimportedDevice0?.accessTokenHash).toBe("a".repeat(64));
    expect(reimportedDevice0?.refreshTokenHash).toBe("b".repeat(64));
  });

  it("bounds concurrent writes to MIGRATION_UPSERT_CHUNK_SIZE and reduces mid-size waves from 1,404 to <= 70", async () => {
    const transferKey = randomBytes(32).toString("hex");
    const bundle = buildSizedBundle({
      participants: 200,
      weeks: 100,
      parts: 1000,
      devices: 100,
    });
    const bundleJson = encryptMigrationBundle(bundle, transferKey);
    const mock = createMockDb();

    const result = await runApplyMigrationBundle(
      { db: mock.db, user: { id: 1 } },
      { bundleJson, transferKey, confirmImport: "1" },
    );

    expect(result.ok).toBe(true);
    expect(result.participantsCreated).toBe(200);
    expect(result.weeksCreated).toBe(100);
    expect(result.partsCreated).toBe(1000);
    expect(result.devicesCreated).toBe(100);

    // 1 initial read wave
    expect(mock.metrics.readWaves).toBe(1);
    // Max concurrency bounded by configured chunk size (25)
    expect(mock.metrics.maxInFlightWrites).toBe(MIGRATION_UPSERT_CHUNK_SIZE);
    // Mid-size dataset: 1 read + ceil(301/25)=13 + ceil(1100/25)=44 + 1 audit = 59 <= 70
    expect(mock.metrics.totalWaves).toBeLessThanOrEqual(70);
    expect(mock.metrics.totalWaves).toBe(59);

    // Verify strict phase ordering: Phase 1 < Phase 2 < Phase 3 (audit)
    const phase1Tables = new Set(["workspace_settings", "participants", "meeting_weeks"]);
    const phase2Tables = new Set(["meeting_parts", "mobile_devices"]);
    const maxPhase1Wave = Math.max(
      ...mock.metrics.writeEvents.filter((e) => phase1Tables.has(e.table)).map((e) => e.wave),
    );
    const minPhase2Wave = Math.min(
      ...mock.metrics.writeEvents.filter((e) => phase2Tables.has(e.table)).map((e) => e.wave),
    );
    const maxPhase2Wave = Math.max(
      ...mock.metrics.writeEvents.filter((e) => phase2Tables.has(e.table)).map((e) => e.wave),
    );
    const auditWave = mock.metrics.writeEvents.find((e) => e.table === "audit_events")?.wave;

    expect(maxPhase1Wave).toBeLessThan(minPhase2Wave);
    expect(auditWave).toBeDefined();
    expect(maxPhase2Wave).toBeLessThan(auditWave!);
  });

  it("reduces cap-size dataset waves from 8,004 to <= 350 while bounding concurrency", async () => {
    const transferKey = randomBytes(32).toString("hex");
    const bundle = buildSizedBundle({
      participants: 2000,
      weeks: 500,
      parts: 5000,
      devices: 500,
    });
    const bundleJson = encryptMigrationBundle(bundle, transferKey);
    const mock = createMockDb();

    const result = await runApplyMigrationBundle(
      { db: mock.db, user: { id: 1 } },
      { bundleJson, transferKey, confirmImport: "on" },
    );

    expect(result.ok).toBe(true);
    expect(result.participantsCreated).toBe(2000);
    expect(result.weeksCreated).toBe(500);
    expect(result.partsCreated).toBe(5000);
    expect(result.devicesCreated).toBe(500);

    expect(mock.metrics.readWaves).toBe(1);
    expect(mock.metrics.maxInFlightWrites).toBe(MIGRATION_UPSERT_CHUNK_SIZE);
    // Cap-size dataset: 1 read + ceil(2501/25)=101 + ceil(5500/25)=220 + 1 audit = 323 <= 350
    expect(mock.metrics.totalWaves).toBeLessThanOrEqual(350);
    expect(mock.metrics.totalWaves).toBe(323);
  });

  it("does not write audit_events if a Phase 1 or Phase 2 chunk fails and preserves validation errors", async () => {
    const transferKey = randomBytes(32).toString("hex");
    const bundle = buildSizedBundle({ participants: 2, weeks: 1, parts: 2, devices: 1 });
    const bundleJson = encryptMigrationBundle(bundle, transferKey);

    // Validation errors
    const emptyMock = createMockDb();
    await expect(
      runApplyMigrationBundle(
        { db: emptyMock.db, user: null },
        { bundleJson, transferKey, confirmImport: "on" },
      ),
    ).rejects.toMatchObject({ status: 401, code: "unauthorized" });

    await expect(
      runApplyMigrationBundle(
        { db: emptyMock.db, user: { id: 1 } },
        { bundleJson, transferKey, confirmImport: "" },
      ),
    ).rejects.toMatchObject({ status: 422, code: "confirmation_required" });

    // Phase 1 failure skips Phase 2 and audit_events
    const failPhase1 = createMockDb({
      failOn: { table: "participants", op: "create", callIndex: 1 },
    });
    await expect(
      runApplyMigrationBundle(
        { db: failPhase1.db, user: { id: 1 } },
        { bundleJson, transferKey, confirmImport: "on" },
      ),
    ).rejects.toThrow(/Simulated participants\.create failure/);
    expect(failPhase1.tables.meeting_parts).toHaveLength(0);
    expect(failPhase1.tables.mobile_devices).toHaveLength(0);
    expect(failPhase1.tables.audit_events).toHaveLength(0);

    // Phase 2 failure skips audit_events
    const failPhase2 = createMockDb({
      failOn: { table: "meeting_parts", op: "create", callIndex: 1 },
    });
    await expect(
      runApplyMigrationBundle(
        { db: failPhase2.db, user: { id: 1 } },
        { bundleJson, transferKey, confirmImport: "on" },
      ),
    ).rejects.toThrow(/Simulated meeting_parts\.create failure/);
    expect(failPhase2.tables.audit_events).toHaveLength(0);
  });
});

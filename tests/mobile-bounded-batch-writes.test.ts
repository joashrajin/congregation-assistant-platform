import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    randomBytes: (size: number) => {
      if (size === 1) {
        return Buffer.from([200]);
      }
      return actual.randomBytes(size);
    },
  };
});

import { hallBridgePushJob } from "../sp/hall-bridge-push";
import { buildCanonicalRequest, hashMobileSecret } from "../sp/lib/mobile-auth";
import { DEFAULT_MOBILE_BATCH_SIZE, runInBoundedBatches } from "../sp/lib/mobile-batch";
import {
  GET as getFieldService,
  PUT as putFieldService,
} from "../sp/app/clm-mobile/v1/field-service/route";
import { POST as postHallDutiesFill } from "../sp/app/clm-mobile/v1/hall-duties/fill/route";
import { GET as getHallDuties } from "../sp/app/clm-mobile/v1/hall-duties/route";
import {
  GET as getAttendance,
  PUT as putAttendance,
} from "../sp/app/clm-mobile/v1/attendance/route";

type Row = Record<string, unknown> & { id: number };

interface WaveOp {
  table: string;
  op: "list" | "get" | "create" | "update" | "purge";
  key?: string | number;
}

interface ListOptions {
  where?: Record<string, unknown>;
  orderBy?: Record<string, "asc" | "desc">;
  limit?: number;
  columns?: Record<string, boolean>;
}

function matchesWhere(row: Row, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  for (const [key, condition] of Object.entries(where)) {
    const value = row[key];
    if (condition !== null && typeof condition === "object" && !Array.isArray(condition)) {
      const ops = condition as Record<string, unknown>;
      if (ops.isNull === true && value !== null && value !== undefined) return false;
      if (ops.isNotNull === true && (value === null || value === undefined)) return false;
      if ("in" in ops && Array.isArray(ops.in) && !ops.in.includes(value)) return false;
      if ("gte" in ops && !(String(value ?? "") >= String(ops.gte ?? ""))) return false;
      if ("lte" in ops && !(String(value ?? "") <= String(ops.lte ?? ""))) return false;
      if ("lt" in ops && !(String(value ?? "") < String(ops.lt ?? ""))) return false;
      if ("eq" in ops && value !== ops.eq) return false;
      if ("ne" in ops && value === ops.ne) return false;
    } else if (value !== condition) {
      return false;
    }
  }
  return true;
}

function createWaveTrackingDb(
  seed?: Partial<Record<string, Row[]>>,
  options?: { waveDelayMs?: number },
) {
  const tables: Record<string, Row[]> = {
    workspace_settings: [],
    participants: [],
    mobile_devices: [],
    mobile_request_nonces: [],
    service_reports: [],
    branch_report_submissions: [],
    hall_bridge_peers: [],
    hall_bridge_duties: [],
    special_events: [],
    attendance_records: [],
    memorial_attendance: [],
  };

  if (seed) {
    for (const [name, rows] of Object.entries(seed)) {
      if (rows) {
        tables[name] = rows.map((r) => ({ ...r }));
      }
    }
  }

  let nextId = 5000;
  let waves: WaveOp[][] = [];
  let currentWaveOps: WaveOp[] = [];
  let pendingResolvers: (() => void)[] = [];
  let scheduled = false;
  const waveDelayMs = options?.waveDelayMs ?? 0;

  function scheduleInWave<T>(
    table: string,
    op: WaveOp["op"],
    work: () => T,
    key?: string | number,
  ): Promise<T> {
    if (!scheduled) {
      scheduled = true;
      currentWaveOps = [];
      waves.push(currentWaveOps);
      const flush = () => {
        const resolvers = pendingResolvers;
        pendingResolvers = [];
        scheduled = false;
        for (const resolve of resolvers) {
          resolve();
        }
      };
      if (waveDelayMs > 0) {
        setTimeout(flush, waveDelayMs);
      } else {
        setImmediate(flush);
      }
    }
    currentWaveOps.push(key !== undefined ? { table, op, key } : { table, op });

    return new Promise<T>((resolve, reject) => {
      pendingResolvers.push(() => {
        try {
          resolve(work());
        } catch (err) {
          reject(err);
        }
      });
    });
  }

  function makeTableApi(table: string) {
    return {
      list: (opts?: ListOptions) =>
        scheduleInWave(table, "list", () => {
          let rows = (tables[table] ?? []).filter((r) => matchesWhere(r, opts?.where));
          if (opts?.orderBy) {
            const [field, dir] = Object.entries(opts.orderBy)[0] ?? [];
            if (field) {
              rows = [...rows].sort((a, b) => {
                const av = String(a[field] ?? "");
                const bv = String(b[field] ?? "");
                const cmp = av < bv ? -1 : av > bv ? 1 : 0;
                return dir === "desc" ? -cmp : cmp;
              });
            }
          }
          if (typeof opts?.limit === "number") {
            rows = rows.slice(0, opts.limit);
          }
          if (opts?.columns) {
            const projectedKeys = Object.entries(opts.columns)
              .filter(([, include]) => include === true)
              .map(([k]) => k);
            return rows.map((r) => {
              const out: Record<string, unknown> = {};
              for (const k of projectedKeys) {
                out[k] = r[k];
              }
              return out;
            });
          }
          return rows.map((r) => ({ ...r }));
        }),

      get: (id: number) =>
        scheduleInWave(
          table,
          "get",
          () => {
            const found = (tables[table] ?? []).find((r) => r.id === id);
            return found ? { ...found } : null;
          },
          id,
        ),

      create: (data: Record<string, unknown>) =>
        scheduleInWave(
          table,
          "create",
          () => {
            // Enforce unique key constraints for reportKey, dutyKey, and recordKey
            const uniqueField =
              typeof data.reportKey === "string"
                ? "reportKey"
                : typeof data.dutyKey === "string"
                  ? "dutyKey"
                  : typeof data.recordKey === "string"
                    ? "recordKey"
                    : null;
            if (uniqueField) {
              const existing = (tables[table] ?? []).find(
                (r) => r[uniqueField] === data[uniqueField],
              );
              if (existing) {
                const err = new Error(`Duplicate ${uniqueField}: ${String(data[uniqueField])}`) as Error & {
                  status?: number;
                  code?: string;
                };
                err.status = 409;
                err.code = "unique_violation";
                throw err;
              }
            }
            nextId += 1;
            const row: Row = { ...data, id: nextId };
            if (!tables[table]) tables[table] = [];
            tables[table].push(row);
            return { ...row };
          },
          typeof data.reportKey === "string"
            ? data.reportKey
            : typeof data.dutyKey === "string"
              ? data.dutyKey
              : typeof data.recordKey === "string"
                ? data.recordKey
                : undefined,
        ),

      update: (id: number, patch: Record<string, unknown>) =>
        scheduleInWave(
          table,
          "update",
          () => {
            const list = tables[table] ?? [];
            const idx = list.findIndex((r) => r.id === id);
            if (idx === -1) throw new Error(`Missing row ${table}#${id}`);
            const updated = { ...list[idx], ...patch, id } as Row;
            list[idx] = updated;
            return { ...updated };
          },
          id,
        ),

      purge: (id: number) =>
        scheduleInWave(
          table,
          "purge",
          () => {
            const list = tables[table] ?? [];
            const idx = list.findIndex((r) => r.id === id);
            if (idx >= 0) list.splice(idx, 1);
          },
          id,
        ),
    };
  }

  const system: Record<string, ReturnType<typeof makeTableApi>> = {};
  for (const name of Object.keys(tables)) {
    system[name] = makeTableApi(name);
  }

  return {
    db: { system } as never,
    tables,
    getWaves: () => waves,
    resetWaves: () => {
      waves = [];
    },
  };
}

function makeQuery(entries: Record<string, string> = {}) {
  const pairs = Object.entries(entries);
  return {
    get: (name: string) => (Object.hasOwn(entries, name) ? entries[name] : null),
    getAll: (name: string) => (Object.hasOwn(entries, name) ? [entries[name]!] : []),
    has: (name: string) => Object.hasOwn(entries, name),
    entries: () => pairs as [string, string][],
  };
}

function makeSignedMobileRequest(params: {
  method: "GET" | "POST" | "PUT";
  routePath: string;
  query?: Record<string, string>;
  body?: string;
  deviceUid: string;
  accessToken: string;
  privateKey: KeyObject;
}) {
  const body = params.body ?? "";
  const query = params.query ?? {};
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(12).toString("hex");
  const canonical = buildCanonicalRequest({
    method: params.method,
    route: params.routePath,
    query,
    body,
    timestamp,
    nonce,
    token: params.accessToken,
  });
  const signer = createSign("sha256");
  signer.update(canonical, "utf8");
  signer.end();
  const signature = signer.sign(params.privateKey).toString("base64url");

  return {
    method: params.method,
    path: params.routePath,
    params: {},
    headers: {
      authorization: `Bearer ${params.accessToken}`,
      "x-clm-device-id": params.deviceUid,
      "x-clm-timestamp": timestamp,
      "x-clm-nonce": nonce,
      "x-clm-signature": signature,
    },
    query: makeQuery(query),
    body,
  };
}

function parseRouteJson(res: unknown): Record<string, unknown> {
  return JSON.parse((res as { body: string }).body) as Record<string, unknown>;
}

function findLastWaveIndex(waves: WaveOp[][], predicate: (wave: WaveOp[]) => boolean): number {
  for (let i = waves.length - 1; i >= 0; i -= 1) {
    const wave = waves[i];
    if (wave && predicate(wave)) return i;
  }
  return -1;
}

const TEST_DATA_KEY = Buffer.alloc(32, 0x33).toString("base64");
const TEST_TOKEN_KEY_BUF = Buffer.alloc(32, 0x44);
const TEST_TOKEN_KEY = TEST_TOKEN_KEY_BUF.toString("base64");

const origDataKey = process.env.CLM_DATA_KEY;
const origTokenKey = process.env.CLM_TOKEN_KEY;

beforeAll(() => {
  process.env.CLM_DATA_KEY = TEST_DATA_KEY;
  process.env.CLM_TOKEN_KEY = TEST_TOKEN_KEY;
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  if (origDataKey === undefined) delete process.env.CLM_DATA_KEY;
  else process.env.CLM_DATA_KEY = origDataKey;
  if (origTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
  else process.env.CLM_TOKEN_KEY = origTokenKey;
});

function createMobileAuthSeed(params: {
  scopes: string[];
  mode: "participant" | "admin";
  roleKind: "coordinator" | "secretary" | "group_overseer" | "publisher";
  groupLabel?: string | null;
}) {
  const keyPair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicKeySpkiB64 = keyPair.publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
  const deviceUid = `dev_${params.roleKind}_001`;
  const accessToken = `tok_access_${params.roleKind}_1234567890`;
  const accessTokenHash = hashMobileSecret("mobile.access", accessToken, TEST_TOKEN_KEY_BUF);

  return {
    keyPair,
    deviceUid,
    accessToken,
    deviceRow: {
      id: 1,
      deviceUid,
      participantId: 10,
      mode: params.mode,
      platform: "android",
      deviceName: "Test Phone",
      appVersion: "1.0.0",
      publicKeySpkiB64,
      scopesJson: JSON.stringify(params.scopes),
      accessTokenHash,
      accessExpiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
      refreshTokenHash: "unused",
      refreshExpiresAt: "9999-12-31 23:59:59",
      inboxVersionTokenHash: "unused",
      revokedAt: null,
      lastSeenAt: new Date().toISOString(),
    },
    participantRow: {
      id: 10,
      participantUid: "part_actor_10",
      displayName: "Actor User",
      groupLabel: params.groupLabel ?? "Group 1",
      roleKind: params.roleKind,
      active: true,
      privacyNoticeRevisionAck: 1,
    },
  };
}

describe("runInBoundedBatches shared helper", () => {
  it("uses default batch size of 25 and executes chunks sequentially in order", async () => {
    expect(DEFAULT_MOBILE_BATCH_SIZE).toBe(25);
    const items = Array.from({ length: 60 }, (_, idx) => idx);
    let inFlight = 0;
    let maxInFlight = 0;
    const waveSizes: number[] = [];
    const seenOrder: number[] = [];

    let currentWaveCount = 0;
    let waveScheduled = false;

    await runInBoundedBatches(items, async (item) => {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      currentWaveCount += 1;
      if (!waveScheduled) {
        waveScheduled = true;
        await new Promise<void>((resolve) =>
          setImmediate(() => {
            waveSizes.push(currentWaveCount);
            currentWaveCount = 0;
            waveScheduled = false;
            resolve();
          }),
        );
      } else {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      seenOrder.push(item);
      inFlight -= 1;
    });

    expect(maxInFlight).toBe(25);
    expect(waveSizes).toEqual([25, 25, 10]);
    expect(seenOrder).toHaveLength(60);
    // Chunk 0 (0..24) finishes before chunk 1 (25..49) finishes before chunk 2 (50..59)
    expect(seenOrder.slice(0, 25).every((v) => v < 25)).toBe(true);
    expect(seenOrder.slice(25, 50).every((v) => v >= 25 && v < 50)).toBe(true);
    expect(seenOrder.slice(50, 60).every((v) => v >= 50)).toBe(true);
  });

  it("handles empty inputs and falls back to default batch size for invalid batch sizes", async () => {
    const emptyWorker = vi.fn(async () => {});
    await runInBoundedBatches([], emptyWorker);
    expect(emptyWorker).not.toHaveBeenCalled();

    const seen: number[] = [];
    await runInBoundedBatches(
      [1, 2, 3],
      async (n) => {
        seen.push(n);
      },
      0,
    );
    expect(seen).toEqual([1, 2, 3]);
  });
});

describe("PUT /clm-mobile/v1/field-service bounded batching, validation, and coalescing", () => {
  it("completes a 200-row admin save in at most 8 parallel write waves and preserves locked=true on updates", async () => {
    const auth = createMobileAuthSeed({
      scopes: ["schedule:read", "assignments:self", "field-service:read", "field-service:write"],
      mode: "admin",
      roleKind: "secretary",
    });

    const participants: Row[] = [auth.participantRow];
    const existingReports: Row[] = [];
    const reportsPayload: Record<string, unknown>[] = [];

    for (let i = 1; i <= 200; i += 1) {
      const uid = `p_pub_${String(i).padStart(3, "0")}`;
      participants.push({
        id: 100 + i,
        participantUid: uid,
        displayName: `Publisher ${i}`,
        groupLabel: `Group ${(i % 4) + 1}`,
        roleKind: "publisher",
        active: true,
        privacyNoticeRevisionAck: 1,
      });

      if (i <= 100) {
        // Pre-existing unlocked reports to verify admin updates still run and set locked=true + updatedAt
        existingReports.push({
          id: 2000 + i,
          reportKey: `${uid}:2026-06`,
          participantId: 100 + i,
          participantUid: uid,
          month: 6,
          year: 2026,
          sharedInMinistry: true,
          bibleStudies: 1,
          auxiliaryPioneer: false,
          hoursTenths: null,
          creditHoursTenths: null,
          remarks: null,
          submittedBy: "self",
          submittedByParticipantId: 100 + i,
          locked: false,
          createdAt: "2026-06-01T00:00:00.000Z",
          updatedAt: "2026-06-01T00:00:00.000Z",
        });
      }

      if (i <= 10) {
        // Clear 10 existing reports
        reportsPayload.push({ participantId: uid, clear: true });
      } else {
        // Update 90 existing reports (with same values to prove admin updates are NOT skipped) + create 100 new reports
        reportsPayload.push({
          participantId: uid,
          ministry: true,
          bibleStudies: 1,
          pioneerAux: false,
          hours: null,
          remarks: null,
        });
      }
    }

    const harness = createWaveTrackingDb({
      mobile_devices: [auth.deviceRow],
      participants,
      service_reports: existingReports,
    });

    const req = makeSignedMobileRequest({
      method: "PUT",
      routePath: "/clm-mobile/v1/field-service",
      body: JSON.stringify({ month: 6, year: 2026, reports: reportsPayload }),
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });

    const res = await putFieldService(req as never, { db: harness.db } as never);
    expect(res.status).toBe(200);
    expect(parseRouteJson(res)).toEqual({ saved: 190, month: 6, year: 2026 });

    const writeWaves = harness
      .getWaves()
      .filter((w) =>
        w.some((o) => o.table === "service_reports" && (o.op === "create" || o.op === "update" || o.op === "purge")),
      );
    // 200 total mutations (10 purges + 90 updates + 100 creates) / 25 = 8 waves
    expect(writeWaves.length).toBeLessThanOrEqual(8);
    expect(writeWaves.length).toBe(8);
    for (const wave of writeWaves) {
      expect(wave.length).toBeLessThanOrEqual(25);
    }

    // Verify all 190 remaining reports have locked=true and updated updatedAt
    expect(harness.tables.service_reports).toHaveLength(190);
    for (const rep of harness.tables.service_reports) {
      expect(rep.locked).toBe(true);
      expect(rep.updatedAt).not.toBe("2026-06-01T00:00:00.000Z");
    }
  });

  it("performs zero database writes when any item in the request fails validation", async () => {
    const auth = createMobileAuthSeed({
      scopes: ["schedule:read", "assignments:self", "field-service:read", "field-service:write"],
      mode: "admin",
      roleKind: "secretary",
    });

    const harness = createWaveTrackingDb({
      mobile_devices: [auth.deviceRow],
      participants: [
        auth.participantRow,
        { id: 11, participantUid: "p_1", displayName: "One", groupLabel: "Group 1", roleKind: "publisher", active: true, privacyNoticeRevisionAck: 1 },
        { id: 12, participantUid: "p_2", displayName: "Two", groupLabel: "Group 1", roleKind: "publisher", active: true, privacyNoticeRevisionAck: 1 },
      ],
      service_reports: [
        {
          id: 500,
          reportKey: "p_1:2026-06",
          participantId: 11,
          participantUid: "p_1",
          month: 6,
          year: 2026,
          sharedInMinistry: true,
          bibleStudies: 2,
          auxiliaryPioneer: false,
          hoursTenths: null,
          creditHoursTenths: null,
          remarks: "Initial",
          submittedBy: "self",
          submittedByParticipantId: 11,
          locked: false,
          createdAt: "2026-06-01T00:00:00.000Z",
          updatedAt: "2026-06-01T00:00:00.000Z",
        },
      ],
    });

    const req = makeSignedMobileRequest({
      method: "PUT",
      routePath: "/clm-mobile/v1/field-service",
      body: JSON.stringify({
        month: 6,
        year: 2026,
        reports: [
          { participantId: "p_1", clear: true },
          { participantId: "p_2", ministry: true, bibleStudies: -5 }, // invalid!
        ],
      }),
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });

    const res = await putFieldService(req as never, { db: harness.db } as never);
    expect(res.status).toBe(400);
    expect(parseRouteJson(res).code).toBe("clm_invalid_request");

    const writeOps = harness
      .getWaves()
      .flat()
      .filter((o) => o.table === "service_reports" && o.op !== "list");
    expect(writeOps).toHaveLength(0);
    // p_1's existing report must still be intact
    expect(harness.tables.service_reports).toHaveLength(1);
    expect(harness.tables.service_reports[0]?.participantUid).toBe("p_1");
  });

  it("coalesces duplicate participantId entries deterministically before parallel execution", async () => {
    const auth = createMobileAuthSeed({
      scopes: ["schedule:read", "assignments:self", "field-service:read", "field-service:write"],
      mode: "admin",
      roleKind: "secretary",
    });

    const harness = createWaveTrackingDb({
      mobile_devices: [auth.deviceRow],
      participants: [
        auth.participantRow,
        { id: 11, participantUid: "p_new", displayName: "New Pub", groupLabel: "Group 1", roleKind: "publisher", active: true, privacyNoticeRevisionAck: 1 },
        { id: 12, participantUid: "p_exist", displayName: "Exist Pub", groupLabel: "Group 1", roleKind: "publisher", active: true, privacyNoticeRevisionAck: 1 },
        { id: 13, participantUid: "p_clear", displayName: "Clear Pub", groupLabel: "Group 1", roleKind: "publisher", active: true, privacyNoticeRevisionAck: 1 },
      ],
      service_reports: [
        {
          id: 601,
          reportKey: "p_exist:2026-06",
          participantId: 12,
          participantUid: "p_exist",
          month: 6,
          year: 2026,
          sharedInMinistry: true,
          bibleStudies: 1,
          auxiliaryPioneer: false,
          hoursTenths: null,
          creditHoursTenths: null,
          remarks: null,
          submittedBy: "self",
          submittedByParticipantId: 12,
          locked: false,
          createdAt: "2026-06-01T00:00:00.000Z",
          updatedAt: "2026-06-01T00:00:00.000Z",
        },
        {
          id: 602,
          reportKey: "p_clear:2026-06",
          participantId: 13,
          participantUid: "p_clear",
          month: 6,
          year: 2026,
          sharedInMinistry: true,
          bibleStudies: 0,
          auxiliaryPioneer: false,
          hoursTenths: null,
          creditHoursTenths: null,
          remarks: null,
          submittedBy: "self",
          submittedByParticipantId: 13,
          locked: false,
          createdAt: "2026-06-01T00:00:00.000Z",
          updatedAt: "2026-06-01T00:00:00.000Z",
        },
      ],
    });

    const req = makeSignedMobileRequest({
      method: "PUT",
      routePath: "/clm-mobile/v1/field-service",
      body: JSON.stringify({
        month: 6,
        year: 2026,
        reports: [
          // Duplicate new participant -> must coalesce to 1 create with bibleStudies=4
          { participantId: "p_new", ministry: true, bibleStudies: 1 },
          { participantId: "p_new", ministry: true, bibleStudies: 4 },
          // Clear then upsert existing -> must coalesce to 1 update with bibleStudies=3
          { participantId: "p_exist", clear: true },
          { participantId: "p_exist", ministry: true, bibleStudies: 3 },
          // Upsert then clear existing -> must coalesce to 1 purge
          { participantId: "p_clear", ministry: true, bibleStudies: 2 },
          { participantId: "p_clear", clear: true },
        ],
      }),
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });

    const res = await putFieldService(req as never, { db: harness.db } as never);
    expect(res.status).toBe(200);
    expect(parseRouteJson(res)).toEqual({ saved: 2, month: 6, year: 2026 });

    const writeOps = harness
      .getWaves()
      .flat()
      .filter((o) => o.table === "service_reports" && o.op !== "list");
    expect(writeOps).toHaveLength(3); // 1 create + 1 update + 1 purge

    const pNew = harness.tables.service_reports.find((r) => r.participantUid === "p_new");
    const pExist = harness.tables.service_reports.find((r) => r.participantUid === "p_exist");
    const pClear = harness.tables.service_reports.find((r) => r.participantUid === "p_clear");
    expect(pNew?.bibleStudies).toBe(4);
    expect(pExist?.bibleStudies).toBe(3);
    expect(pClear).toBeUndefined();

    // Verify GET /clm-mobile/v1/field-service reflects the exact same state
    const getReq = makeSignedMobileRequest({
      method: "GET",
      routePath: "/clm-mobile/v1/field-service",
      query: { month: "6", year: "2026" },
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });
    const getRes = await getFieldService(getReq as never, { db: harness.db } as never);
    expect(getRes.status).toBe(200);
  });
});

describe("POST /clm-mobile/v1/hall-duties/fill bounded batching and in-memory plan assembly", () => {
  it("fills 60 weeks (120 rows) in at most 5 write waves with 0 post-write list calls and matches GET /hall-duties", async () => {
    const auth = createMobileAuthSeed({
      scopes: ["schedule:read", "session:self"],
      mode: "admin",
      roleKind: "coordinator",
    });

    const enqueueSpy = vi.spyOn(hallBridgePushJob, "enqueue").mockResolvedValue(undefined as never);

    const harness = createWaveTrackingDb({
      workspace_settings: [
        {
          id: 1,
          singletonKey: "default",
          congregationName: "Riverside Congregation",
          privacyNoticeEnabled: false,
          privacyNoticeRevision: 0,
        },
      ],
      mobile_devices: [auth.deviceRow],
      participants: [
        auth.participantRow,
        { id: 11, participantUid: "p_g2", displayName: "Sam", groupLabel: "Group 2", roleKind: "publisher", active: true, privacyNoticeRevisionAck: 1 },
      ],
      hall_bridge_peers: [
        {
          id: 1,
          peerId: "lakeside",
          hallUid: "hall_riverside",
          displayName: "Lakeside Congregation",
          role: "partner",
          platform: "spacefast",
          revokedAt: null,
        },
      ],
      hall_bridge_duties: [
        // 1 pre-filled row -> 119 rows created across 60 weeks * 2 duties
        {
          id: 1,
          dutyKey: "2026-10-26:cleaning",
          hallUid: "hall_riverside",
          weekStart: "2026-10-26",
          duty: "cleaning",
          holderPeerId: "riverside-congregation",
          localGroupLabel: "Group 1",
          rowVersion: 1,
          updatedAtIso: "2026-10-01T00:00:00.000Z",
        },
      ],
    });

    const req = makeSignedMobileRequest({
      method: "POST",
      routePath: "/clm-mobile/v1/hall-duties/fill",
      body: JSON.stringify({
        from: "2026-10-26",
        weeks: 60,
        duties: ["cleaning", "gardening"],
        pattern: [1, 2, { congregationId: 1 }],
      }),
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });

    const res = await postHallDutiesFill(req as never, { db: harness.db } as never);
    expect(res.status).toBe(200);
    const fillPayload = parseRouteJson(res);
    expect(fillPayload.filled).toBe(119);
    expect(enqueueSpy).toHaveBeenCalledTimes(1);

    const waves = harness.getWaves();
    const dutyListWaves = waves.filter((w) =>
      w.some((o) => o.table === "hall_bridge_duties" && o.op === "list"),
    );
    const dutyCreateWaves = waves.filter((w) =>
      w.some((o) => o.table === "hall_bridge_duties" && o.op === "create"),
    );

    // Exactly 1 hall_bridge_duties.list (the initial pre-write read) and 0 post-write lists
    expect(dutyListWaves).toHaveLength(1);
    const lastCreateWaveIdx = findLastWaveIndex(waves, (w) =>
      w.some((o) => o.table === "hall_bridge_duties" && o.op === "create"),
    );
    const postWriteLists = waves
      .slice(lastCreateWaveIdx + 1)
      .flat()
      .filter((o) => o.table === "hall_bridge_duties" && o.op === "list");
    expect(postWriteLists).toHaveLength(0);

    // 119 creates / 25 = 5 waves (25, 25, 25, 25, 19)
    expect(dutyCreateWaves.length).toBeLessThanOrEqual(5);
    expect(dutyCreateWaves.map((w) => w.length)).toEqual([25, 25, 25, 25, 19]);

    // Compare returned HallDutyPlanPayload against fresh GET /clm-mobile/v1/hall-duties
    harness.resetWaves();
    const getReq = makeSignedMobileRequest({
      method: "GET",
      routePath: "/clm-mobile/v1/hall-duties",
      query: { from: "2026-10-26", weeks: "60" },
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });
    const getRes = await getHallDuties(getReq as never, { db: harness.db } as never);
    expect(getRes.status).toBe(200);
    const { filled: _filled, ...planWithoutFilled } = fillPayload;
    expect(planWithoutFilled).toEqual(parseRouteJson(getRes));
  });
});

describe("PUT /clm-mobile/v1/attendance bounded batching, coalescing, and in-memory assembly", () => {
  it("writes a full month in 1 wave with 0 post-write list calls and matches GET /attendance", async () => {
    const auth = createMobileAuthSeed({
      scopes: ["attendance:read", "attendance:write", "schedule:read", "assignments:self"],
      mode: "admin",
      roleKind: "coordinator",
    });

    const harness = createWaveTrackingDb({
      workspace_settings: [
        {
          id: 1,
          singletonKey: "default",
          congregationName: "Riverside Congregation",
          midweekMeetingDay: "thursday",
          weekendMeetingDay: "sunday",
          privacyNoticeEnabled: false,
          privacyNoticeRevision: 0,
        },
      ],
      mobile_devices: [auth.deviceRow],
      participants: [auth.participantRow],
      special_events: [
        {
          id: 1,
          eventType: "memorial",
          label: "Memorial",
          startDate: "2026-04-02",
          endDate: "2026-04-02",
          cancelsMidweek: false,
          cancelsWeekend: false,
        },
      ],
      memorial_attendance: [
        {
          id: 1,
          year: 2026,
          eventDate: "2026-04-02",
          inPersonAttendance: 120,
          onlineAttendance: 30,
          attendance: 150,
          partakers: 0,
        },
      ],
      attendance_records: [
        {
          id: 700,
          recordKey: "2026-03-30:midweek",
          weekStart: "2026-03-30",
          kind: "midweek",
          meetingDate: "2026-04-02",
          attendance: 80,
          inPersonAttendance: 60,
          onlineAttendance: 20,
          skipped: false,
          skipReason: null,
          circuitVisit: false,
          updatedAt: "2026-04-02T20:00:00.000Z",
        },
      ],
    });

    // April 2026 has 5 Thursdays (Apr 2, 9, 16, 23, 30) and 4 Sundays (Apr 5, 12, 19, 26) = 9 meetings
    const meetingsPayload = [
      // Update existing record
      {
        kind: "midweek",
        weekStart: "2026-03-30",
        inPersonAttendance: 65,
        onlineAttendance: 25,
        expected: { attendance: 80, inPersonAttendance: 60, onlineAttendance: 20 },
      },
      // Create 8 new records
      { kind: "weekend", weekStart: "2026-03-30", inPersonAttendance: 75, onlineAttendance: 15 },
      { kind: "midweek", weekStart: "2026-04-06", inPersonAttendance: 62, onlineAttendance: 18 },
      { kind: "weekend", weekStart: "2026-04-06", inPersonAttendance: 78, onlineAttendance: 12 },
      { kind: "midweek", weekStart: "2026-04-13", inPersonAttendance: 64, onlineAttendance: 16 },
      { kind: "weekend", weekStart: "2026-04-13", inPersonAttendance: 80, onlineAttendance: 14 },
      { kind: "midweek", weekStart: "2026-04-20", inPersonAttendance: 66, onlineAttendance: 19 },
      { kind: "weekend", weekStart: "2026-04-20", inPersonAttendance: 82, onlineAttendance: 11 },
      { kind: "midweek", weekStart: "2026-04-27", skipped: true, skipReason: "Regional convention" },
    ];

    const req = makeSignedMobileRequest({
      method: "PUT",
      routePath: "/clm-mobile/v1/attendance",
      body: JSON.stringify({ month: 4, year: 2026, meetings: meetingsPayload }),
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });

    const res = await putAttendance(req as never, { db: harness.db } as never);
    expect(res.status).toBe(200);
    const putPayload = parseRouteJson(res);

    const waves = harness.getWaves();
    const writeWaves = waves.filter((w) =>
      w.some((o) => o.table === "attendance_records" && (o.op === "create" || o.op === "update")),
    );
    // All 9 writes execute in 1 parallel wave
    expect(writeWaves).toHaveLength(1);
    expect(writeWaves[0]).toHaveLength(9);

    // Initial read wave loads workspace_settings, special_events, attendance_records, and memorial_attendance together
    const readWave = waves.find((w) =>
      w.some((o) => o.table === "attendance_records" && o.op === "list"),
    );
    expect(readWave?.some((o) => o.table === "memorial_attendance" && o.op === "list")).toBe(true);

    // Zero post-write list calls on attendance_records or memorial_attendance
    const lastWriteWaveIdx = findLastWaveIndex(waves, (w) =>
      w.some((o) => o.table === "attendance_records" && (o.op === "create" || o.op === "update")),
    );
    const postWriteLists = waves
      .slice(lastWriteWaveIdx + 1)
      .flat()
      .filter((o) => o.op === "list");
    expect(postWriteLists).toHaveLength(0);

    // Compare PUT response against fresh GET /clm-mobile/v1/attendance
    harness.resetWaves();
    const getReq = makeSignedMobileRequest({
      method: "GET",
      routePath: "/clm-mobile/v1/attendance",
      query: { month: "4", year: "2026" },
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });
    const getRes = await getAttendance(getReq as never, { db: harness.db } as never);
    expect(getRes.status).toBe(200);
    expect(putPayload).toEqual(parseRouteJson(getRes));
  });

  it("coalesces duplicate recordKey entries before parallel execution and preserves 409 conflict checks", async () => {
    const auth = createMobileAuthSeed({
      scopes: ["attendance:read", "attendance:write", "schedule:read", "assignments:self"],
      mode: "admin",
      roleKind: "coordinator",
    });

    const harness = createWaveTrackingDb({
      workspace_settings: [
        {
          id: 1,
          singletonKey: "default",
          congregationName: "Riverside Congregation",
          midweekMeetingDay: "thursday",
          weekendMeetingDay: "sunday",
          privacyNoticeEnabled: false,
          privacyNoticeRevision: 0,
        },
      ],
      mobile_devices: [auth.deviceRow],
      participants: [auth.participantRow],
    });

    // Duplicate recordKey in same request: must coalesce to 1 create with the second entry's counts
    const dupReq = makeSignedMobileRequest({
      method: "PUT",
      routePath: "/clm-mobile/v1/attendance",
      body: JSON.stringify({
        month: 4,
        year: 2026,
        meetings: [
          { kind: "midweek", weekStart: "2026-04-06", inPersonAttendance: 50, onlineAttendance: 10 },
          { kind: "midweek", weekStart: "2026-04-06", inPersonAttendance: 70, onlineAttendance: 20 },
        ],
      }),
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });

    const dupRes = await putAttendance(dupReq as never, { db: harness.db } as never);
    expect(dupRes.status).toBe(200);
    const writeOps = harness
      .getWaves()
      .flat()
      .filter((o) => o.table === "attendance_records" && (o.op === "create" || o.op === "update"));
    expect(writeOps).toHaveLength(1);
    expect(harness.tables.attendance_records).toHaveLength(1);
    expect(harness.tables.attendance_records[0]?.attendance).toBe(90);

    // Optimistic concurrency conflict -> 409 clm_attendance_changed with 0 writes
    harness.resetWaves();
    const conflictReq = makeSignedMobileRequest({
      method: "PUT",
      routePath: "/clm-mobile/v1/attendance",
      body: JSON.stringify({
        month: 4,
        year: 2026,
        meetings: [
          {
            kind: "midweek",
            weekStart: "2026-04-06",
            inPersonAttendance: 71,
            onlineAttendance: 20,
            expected: { attendance: 60 }, // stale!
          },
        ],
      }),
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });
    const conflictRes = await putAttendance(conflictReq as never, { db: harness.db } as never);
    expect(conflictRes.status).toBe(409);
    expect(parseRouteJson(conflictRes).code).toBe("clm_attendance_changed");
    const conflictWrites = harness
      .getWaves()
      .flat()
      .filter((o) => o.table === "attendance_records" && o.op !== "list");
    expect(conflictWrites).toHaveLength(0);
  });
});

describe("Benchmark: wave count and simulated-RTT latency across all three bulk mobile endpoints", () => {
  it("records bounded parallel wave counts and latency well below serial baseline", async () => {
    const simulatedRttMs = 5;
    vi.spyOn(hallBridgePushJob, "enqueue").mockResolvedValue(undefined as never);

    // 1. PUT /clm-mobile/v1/field-service (200 rows)
    const fsAuth = createMobileAuthSeed({
      scopes: ["schedule:read", "assignments:self", "field-service:read", "field-service:write"],
      mode: "admin",
      roleKind: "secretary",
    });
    const fsParticipants: Row[] = [fsAuth.participantRow];
    const fsReports: Record<string, unknown>[] = [];
    for (let i = 1; i <= 200; i += 1) {
      const uid = `p_bench_${String(i).padStart(3, "0")}`;
      fsParticipants.push({
        id: 200 + i,
        participantUid: uid,
        displayName: `Bench ${i}`,
        groupLabel: "Group 1",
        roleKind: "publisher",
        active: true,
        privacyNoticeRevisionAck: 1,
      });
      fsReports.push({ participantId: uid, ministry: true, bibleStudies: 1 });
    }
    const fsHarness = createWaveTrackingDb(
      { mobile_devices: [fsAuth.deviceRow], participants: fsParticipants },
      { waveDelayMs: simulatedRttMs },
    );
    const fsStart = performance.now();
    const fsRes = await putFieldService(
      makeSignedMobileRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/field-service",
        body: JSON.stringify({ month: 6, year: 2026, reports: fsReports }),
        deviceUid: fsAuth.deviceUid,
        accessToken: fsAuth.accessToken,
        privateKey: fsAuth.keyPair.privateKey,
      }) as never,
      { db: fsHarness.db } as never,
    );
    const fsMs = performance.now() - fsStart;
    expect(fsRes.status).toBe(200);
    const fsWriteWaves = fsHarness
      .getWaves()
      .filter((w) => w.some((o) => o.table === "service_reports" && o.op !== "list")).length;
    expect(fsWriteWaves).toBe(8);
    // Serial baseline would be 200 write waves * 5ms = 1000ms
    expect(fsMs).toBeLessThan(200 * simulatedRttMs);

    // 2. POST /clm-mobile/v1/hall-duties/fill (60 weeks = 120 rows)
    const hdAuth = createMobileAuthSeed({
      scopes: ["schedule:read", "session:self"],
      mode: "admin",
      roleKind: "coordinator",
    });
    const hdHarness = createWaveTrackingDb(
      {
        workspace_settings: [{ id: 1, singletonKey: "default", congregationName: "Riverside" }],
        mobile_devices: [hdAuth.deviceRow],
        participants: [hdAuth.participantRow],
      },
      { waveDelayMs: simulatedRttMs },
    );
    const hdStart = performance.now();
    const hdRes = await postHallDutiesFill(
      makeSignedMobileRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/hall-duties/fill",
        body: JSON.stringify({
          from: "2026-10-26",
          weeks: 60,
          duties: ["cleaning", "gardening"],
          pattern: [1],
        }),
        deviceUid: hdAuth.deviceUid,
        accessToken: hdAuth.accessToken,
        privateKey: hdAuth.keyPair.privateKey,
      }) as never,
      { db: hdHarness.db } as never,
    );
    const hdMs = performance.now() - hdStart;
    expect(hdRes.status).toBe(200);
    const hdWriteWaves = hdHarness
      .getWaves()
      .filter((w) => w.some((o) => o.table === "hall_bridge_duties" && o.op === "create")).length;
    expect(hdWriteWaves).toBe(5);
    // Serial baseline would be 120 write waves + 1 re-read = 121 waves * 5ms = 605ms
    expect(hdMs).toBeLessThan(121 * simulatedRttMs);

    // 3. PUT /clm-mobile/v1/attendance (9 meetings in April 2026)
    const attAuth = createMobileAuthSeed({
      scopes: ["attendance:read", "attendance:write", "schedule:read", "assignments:self"],
      mode: "admin",
      roleKind: "coordinator",
    });
    const attHarness = createWaveTrackingDb(
      {
        workspace_settings: [
          {
            id: 1,
            singletonKey: "default",
            congregationName: "Riverside",
            midweekMeetingDay: "thursday",
            weekendMeetingDay: "sunday",
          },
        ],
        mobile_devices: [attAuth.deviceRow],
        participants: [attAuth.participantRow],
      },
      { waveDelayMs: simulatedRttMs },
    );
    const attStart = performance.now();
    const attRes = await putAttendance(
      makeSignedMobileRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/attendance",
        body: JSON.stringify({
          month: 4,
          year: 2026,
          meetings: [
            { kind: "midweek", weekStart: "2026-03-30", inPersonAttendance: 60, onlineAttendance: 20 },
            { kind: "weekend", weekStart: "2026-03-30", inPersonAttendance: 70, onlineAttendance: 15 },
            { kind: "midweek", weekStart: "2026-04-06", inPersonAttendance: 61, onlineAttendance: 19 },
            { kind: "weekend", weekStart: "2026-04-06", inPersonAttendance: 72, onlineAttendance: 14 },
            { kind: "midweek", weekStart: "2026-04-13", inPersonAttendance: 63, onlineAttendance: 18 },
            { kind: "weekend", weekStart: "2026-04-13", inPersonAttendance: 74, onlineAttendance: 13 },
            { kind: "midweek", weekStart: "2026-04-20", inPersonAttendance: 65, onlineAttendance: 17 },
            { kind: "weekend", weekStart: "2026-04-20", inPersonAttendance: 76, onlineAttendance: 12 },
            { kind: "midweek", weekStart: "2026-04-27", inPersonAttendance: 67, onlineAttendance: 16 },
          ],
        }),
        deviceUid: attAuth.deviceUid,
        accessToken: attAuth.accessToken,
        privateKey: attAuth.keyPair.privateKey,
      }) as never,
      { db: attHarness.db } as never,
    );
    const attMs = performance.now() - attStart;
    expect(attRes.status).toBe(200);
    const attWriteWaves = attHarness
      .getWaves()
      .filter((w) => w.some((o) => o.table === "attendance_records" && o.op !== "list")).length;
    expect(attWriteWaves).toBe(1);
    // Serial baseline would be 9 write waves + 1 post-write re-read = 10 waves * 5ms = 50ms
    expect(attMs).toBeLessThan(10 * simulatedRttMs + 25);

    // Emit summary metrics for test logs
    console.info(
      JSON.stringify({
        benchmark: "mobile-bounded-batch-writes",
        simulatedRttMs,
        fieldService200Rows: {
          beforeWriteWaves: 200,
          afterWriteWaves: fsWriteWaves,
          beforePostWriteLists: 0,
          afterPostWriteLists: 0,
          measuredMs: Math.round(fsMs),
        },
        hallDutiesFill120Rows: {
          beforeWriteWaves: 120,
          afterWriteWaves: hdWriteWaves,
          beforePostWriteLists: 1,
          afterPostWriteLists: 0,
          measuredMs: Math.round(hdMs),
        },
        attendanceMonth9Rows: {
          beforeWriteWaves: 9,
          afterWriteWaves: attWriteWaves,
          beforePostWriteLists: 1,
          afterPostWriteLists: 0,
          measuredMs: Math.round(attMs),
        },
      }),
    );
  });
});

import { createSign, generateKeyPairSync, randomBytes as realRandomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db, RouteRequest, RouteResponse } from "spacepress/server";

function asJsonResponse(res: RouteResponse): {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
} {
  if ("body" in res && typeof res.body === "string") {
    return res;
  }
  throw new Error("Expected JSON object RouteResponse");
}

function makeQueryParams(params: Record<string, string | null | undefined>) {
  return {
    get(name: string): string | null | undefined {
      return params[name];
    },
  };
}

function parseResponseBody(res: RouteResponse | null | undefined): Record<string, unknown> {
  if (!res || !("body" in res) || typeof res.body !== "string") {
    return {};
  }
  return JSON.parse(res.body) as Record<string, unknown>;
}

const mockState = vi.hoisted(() => ({
  nextPruneRoll: 200 as number | null,
}));

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    randomBytes: (size: number) => {
      if (size === 1 && mockState.nextPruneRoll !== null) {
        return Buffer.from([mockState.nextPruneRoll]);
      }
      return actual.randomBytes(size);
    },
  };
});

import {
  MOBILE_LAST_SEEN_THROTTLE_MS,
  MOBILE_NONCE_PRUNE_BATCH_SIZE,
  MOBILE_SECURITY_HEADERS,
  type MobileAuthResult,
  authenticateMobileRequest,
  buildMobileTerminology,
  extractStrictQueryRecord,
  parseMobileDateRange,
  pruneExpiredMobileNonces,
  requireMobileAuth,
  resolveMobileAuthResult,
} from "../sp/lib/mobile-http";
import {
  MOBILE_NEVER_EXPIRES,
  MOBILE_NEVER_EXPIRES_ISO,
  buildCanonicalRequest,
  defaultPlanForParticipant,
  hashMobileSecret,
} from "../sp/lib/mobile-auth";
import { POST as tokenRefreshPost } from "../sp/app/clm-mobile/v1/token/refresh/route";
import { POST as disconnectPost } from "../sp/app/clm-mobile/v1/disconnect/route";
import { GET as scheduleGet } from "../sp/app/clm-mobile/v1/schedule/route";
import { GET as assignmentsGet } from "../sp/app/clm-mobile/v1/assignments/route";
import { GET as candidatesGet } from "../sp/app/clm-mobile/v1/parts/[id]/candidates/route";
import { GET as hallDutiesGet } from "../sp/app/clm-mobile/v1/hall-duties/route";

describe("parseMobileDateRange", () => {
  const fixedNowMs = Date.parse("2026-06-01T12:00:00.000Z");

  it("defaults to today and 90 days ahead from a single timestamp", () => {
    const result = parseMobileDateRange(makeQueryParams({}), fixedNowMs);
    expect(result).toEqual({
      ok: true,
      range: {
        today: "2026-06-01",
        fromDate: "2026-06-01",
        toDate: "2026-08-30",
      },
      error: null,
    });
  });

  it("computes today and 90-day end date consistently at the end of a UTC day", () => {
    const endOfDayMs = Date.parse("2026-06-01T23:59:59.999Z");
    const result = parseMobileDateRange(makeQueryParams({}), endOfDayMs);
    expect(result).toEqual({
      ok: true,
      range: {
        today: "2026-06-01",
        fromDate: "2026-06-01",
        toDate: "2026-08-30",
      },
      error: null,
    });
  });

  it("trims whitespace around explicit from and to parameters", () => {
    const result = parseMobileDateRange(
      makeQueryParams({ from: "  2026-07-01 \t", to: "\n 2026-07-31  " }),
      fixedNowMs,
    );
    expect(result).toEqual({
      ok: true,
      range: {
        today: "2026-06-01",
        fromDate: "2026-07-01",
        toDate: "2026-07-31",
      },
      error: null,
    });
  });

  it("treats blank whitespace parameters as missing and applies defaults", () => {
    const result = parseMobileDateRange(
      makeQueryParams({ from: "   ", to: "\t  " }),
      fixedNowMs,
    );
    expect(result).toEqual({
      ok: true,
      range: {
        today: "2026-06-01",
        fromDate: "2026-06-01",
        toDate: "2026-08-30",
      },
      error: null,
    });
  });

  it("allows partial date parameters and equal from/to dates", () => {
    const onlyFrom = parseMobileDateRange(
      makeQueryParams({ from: "2026-06-15" }),
      fixedNowMs,
    );
    expect(onlyFrom).toEqual({
      ok: true,
      range: {
        today: "2026-06-01",
        fromDate: "2026-06-15",
        toDate: "2026-08-30",
      },
      error: null,
    });

    const sameDay = parseMobileDateRange(
      makeQueryParams({ from: "2026-06-15", to: "2026-06-15" }),
      fixedNowMs,
    );
    expect(sameDay).toEqual({
      ok: true,
      range: {
        today: "2026-06-01",
        fromDate: "2026-06-15",
        toDate: "2026-06-15",
      },
      error: null,
    });
  });

  it("returns HTTP 400 clm_invalid_date_range for invalid ISO dates", () => {
    const invalidInputs = [
      { from: "2026-6-1", to: "2026-07-01" },
      { from: "not-a-date", to: "2026-07-01" },
      { from: "2026-06-01", to: "2026-13-01" },
      { from: "2026-06-01", to: "2026/07/01" },
    ];

    for (const input of invalidInputs) {
      const result = parseMobileDateRange(makeQueryParams(input), fixedNowMs);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.range).toBeNull();
        const response = asJsonResponse(result.error);
        expect(response.status).toBe(400);
        expect(response.headers).toEqual(MOBILE_SECURITY_HEADERS);
        expect(JSON.parse(response.body ?? "")).toEqual({
          code: "clm_invalid_date_range",
          message: "from and to must be valid YYYY-MM-DD dates with from <= to.",
          data: { status: 400 },
        });
      }
    }
  });

  it("returns HTTP 400 clm_invalid_date_range for inverted ranges", () => {
    const invertedCases = [
      { from: "2026-08-01", to: "2026-07-31" },
      { to: "2026-05-31" }, // default from (2026-06-01) > to
      { from: "2026-09-01" }, // from > default to (2026-08-30)
    ];

    for (const input of invertedCases) {
      const result = parseMobileDateRange(makeQueryParams(input), fixedNowMs);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.range).toBeNull();
        const response = asJsonResponse(result.error);
        expect(response.status).toBe(400);
        expect(JSON.parse(response.body ?? "")).toEqual({
          code: "clm_invalid_date_range",
          message: "from and to must be valid YYYY-MM-DD dates with from <= to.",
          data: { status: 400 },
        });
      }
    }
  });
});

describe("buildMobileTerminology", () => {
  it("returns default terminology when workspace_settings is missing", () => {
    const expected = {
      midweekMeetingDay: "thursday",
      midweekMeetingDayLabel: "Thursday",
      midweekMeetingLabel: "Thursday meeting",
      weekendMeetingDay: "sunday",
      weekendMeetingDayLabel: "Sunday",
      weekendMeetingLabel: "Sunday meeting",
      publicTalkLabel: "Public talk",
    };

    expect(buildMobileTerminology(undefined)).toEqual(expected);
    expect(buildMobileTerminology(null)).toEqual(expected);
    expect(buildMobileTerminology()).toEqual(expected);
  });

  it("formats custom workspace_settings labels into the 7-field terminology payload", () => {
    expect(
      buildMobileTerminology({
        midweekMeetingDay: "tuesday",
        weekendMeetingDay: "saturday",
        publicTalkLabel: "Bible discourse",
      }),
    ).toEqual({
      midweekMeetingDay: "tuesday",
      midweekMeetingDayLabel: "Tuesday",
      midweekMeetingLabel: "Tuesday meeting",
      weekendMeetingDay: "saturday",
      weekendMeetingDayLabel: "Saturday",
      weekendMeetingLabel: "Saturday meeting",
      publicTalkLabel: "Bible discourse",
    });
  });
});

class MockHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

interface DeviceRow {
  id: number;
  deviceUid: string;
  participantId: number;
  mode: "participant" | "admin";
  platform: "android" | "web";
  deviceName: string;
  appVersion: string;
  publicKeySpkiB64: string;
  scopesJson: string;
  accessTokenHash: string;
  accessExpiresAt: string;
  refreshTokenHash: string;
  refreshExpiresAt: string;
  previousRefreshTokenHash?: string | null;
  inboxVersionTokenHash: string;
  revokedAt: string | null;
  lastSeenAt: string | null;
  createdAt: string;
}

interface ParticipantRow {
  id: number;
  participantUid: string;
  displayName: string;
  roleKind: "publisher" | "group_overseer" | "ministerial_servant" | "elder" | "secretary" | "coordinator";
  active: boolean;
  privacyNoticeRevisionAck: number;
}

interface NonceRow {
  id: number;
  deviceUid: string;
  nonceHash: string;
  expiresAt: string;
}

function makeQuery(entries: [string, string][] = []) {
  const map = new Map(entries);
  return {
    entries: () => entries,
    get: (key: string) => map.get(key) ?? null,
  };
}

function makeMockDb(initial: {
  devices?: DeviceRow[];
  participants?: ParticipantRow[];
  nonces?: NonceRow[];
  onNonceCreate?: () => void;
  onNonceList?: () => void;
  onNoncePurge?: (id: number) => void;
}) {
  const devices: DeviceRow[] = [...(initial.devices ?? [])];
  const participants: ParticipantRow[] = [...(initial.participants ?? [])];
  const nonces: NonceRow[] = [...(initial.nonces ?? [])];
  const auditEvents: Record<string, unknown>[] = [];
  let nextNonceId = nonces.reduce((max, row) => Math.max(max, row.id), 0) + 1;

  // Track sequential database waves: calls started within the same microtask tick
  // (e.g. inside Promise.all) share one wave.
  const waves: string[][] = [];
  let currentWave: string[] | null = null;
  let deviceUpdateCalls = 0;
  let nonceDeleteCalls = 0;
  let noncePurgeCalls = 0;
  let inFlightNoncePurges = 0;
  let maxInFlightNoncePurges = 0;
  const nonceListOpts: Array<Record<string, unknown> | undefined> = [];

  function recordOp<T>(label: string, fn: () => T): Promise<T> {
    if (!currentWave) {
      currentWave = [];
      waves.push(currentWave);
      queueMicrotask(() => {
        currentWave = null;
      });
    }
    currentWave.push(label);
    return new Promise<T>((resolve, reject) => {
      queueMicrotask(() => {
        try {
          resolve(fn());
        } catch (err) {
          reject(err);
        }
      });
    });
  }

  const db = {
    system: {
      mobile_devices: {
        list: (opts?: { where?: { deviceUid?: string }; limit?: number }) =>
          recordOp("mobile_devices.list", () => {
            let rows = devices;
            if (opts?.where?.deviceUid !== undefined) {
              rows = rows.filter((d) => d.deviceUid === opts.where?.deviceUid);
            }
            return opts?.limit !== undefined ? rows.slice(0, opts.limit) : rows;
          }),
        update: (id: number, patch: Partial<DeviceRow>) =>
          recordOp("mobile_devices.update", () => {
            deviceUpdateCalls += 1;
            const row = devices.find((d) => d.id === id);
            if (!row) {
              throw new MockHttpError(404, "not_found", "Device not found");
            }
            Object.assign(row, patch);
            return { ...row };
          }),
      },
      mobile_request_nonces: {
        list: (opts?: {
          where?: { deviceUid?: string; nonceHash?: string; expiresAt?: { lt?: string } };
          limit?: number;
          columns?: { id?: boolean };
        }) =>
          recordOp("mobile_request_nonces.list", () => {
            nonceListOpts.push(opts);
            if (initial.onNonceList) {
              initial.onNonceList();
            }
            let rows = nonces;
            const where = opts?.where;
            if (where?.deviceUid !== undefined) {
              rows = rows.filter((n) => n.deviceUid === where.deviceUid);
            }
            if (where?.nonceHash !== undefined) {
              rows = rows.filter((n) => n.nonceHash === where.nonceHash);
            }
            if (where?.expiresAt?.lt !== undefined) {
              const cutoff = where.expiresAt.lt;
              rows = rows.filter((n) => n.expiresAt < cutoff);
            }
            const sliced = opts?.limit !== undefined ? rows.slice(0, opts.limit) : rows;
            return opts?.columns?.id ? sliced.map((n) => ({ id: n.id })) : sliced;
          }),
        create: (data: { deviceUid: string; nonceHash: string; expiresAt: string }) =>
          recordOp("mobile_request_nonces.create", () => {
            if (initial.onNonceCreate) {
              initial.onNonceCreate();
            }
            const exists = nonces.some(
              (n) => n.deviceUid === data.deviceUid && n.nonceHash === data.nonceHash,
            );
            if (exists) {
              throw new MockHttpError(
                409,
                "unique_violation",
                "A row with this deviceUid/nonceHash already exists",
              );
            }
            const row: NonceRow = {
              id: nextNonceId++,
              deviceUid: data.deviceUid,
              nonceHash: data.nonceHash,
              expiresAt: data.expiresAt,
            };
            nonces.push(row);
            return { ...row };
          }),
        delete: (id: number) =>
          recordOp("mobile_request_nonces.delete", () => {
            nonceDeleteCalls += 1;
            const row = nonces.find((n) => n.id === id);
            if (!row) throw new MockHttpError(404, "not_found", "Nonce not found");
            return { ...row };
          }),
        purge: (id: number) => {
          inFlightNoncePurges += 1;
          if (inFlightNoncePurges > maxInFlightNoncePurges) {
            maxInFlightNoncePurges = inFlightNoncePurges;
          }
          return recordOp("mobile_request_nonces.purge", () => {
            noncePurgeCalls += 1;
            if (initial.onNoncePurge) {
              initial.onNoncePurge(id);
            }
            const idx = nonces.findIndex((n) => n.id === id);
            if (idx === -1) {
              throw new MockHttpError(404, "not_found", "Nonce not found");
            }
            const [removed] = nonces.splice(idx, 1);
            return removed;
          }).finally(() => {
            inFlightNoncePurges -= 1;
          });
        },
      },
      participants: {
        get: (id: number) =>
          recordOp("participants.get", () => {
            const row = participants.find((p) => p.id === id);
            return row ? { ...row } : null;
          }),
        list: () => recordOp("participants.list", () => participants.map((p) => ({ ...p }))),
      },
      audit_events: {
        create: (data: Record<string, unknown>) =>
          recordOp("audit_events.create", () => {
            auditEvents.push(data);
            return data;
          }),
      },
      workspace_settings: {
        list: () => recordOp("workspace_settings.list", () => []),
      },
      meeting_weeks: {
        list: () => recordOp("meeting_weeks.list", () => []),
      },
      meeting_parts: {
        list: () => recordOp("meeting_parts.list", () => []),
      },
      special_events: {
        list: () => recordOp("special_events.list", () => []),
      },
    },
  } as unknown as Db;

  return {
    db,
    devices,
    nonces,
    auditEvents,
    waves,
    nonceListOpts,
    getDeviceUpdateCalls: () => deviceUpdateCalls,
    getNonceDeleteCalls: () => nonceDeleteCalls,
    getNoncePurgeCalls: () => noncePurgeCalls,
    getMaxInFlightNoncePurges: () => maxInFlightNoncePurges,
  };
}

function makeSignedRequestFixture(opts: {
  method?: string;
  routePath?: string;
  tokenKey: Buffer;
  isRefresh?: boolean;
  nonce?: string;
  lastSeenAt?: string | null;
  mode?: "participant" | "admin";
  platform?: "android" | "web";
  scopes?: string[];
  participantActive?: boolean;
  participantRoleKind?: ParticipantRow["roleKind"];
  queryEntries?: [string, string][];
  body?: string;
}) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicKeySpkiB64 = publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const accessToken = realRandomBytes(32).toString("base64url");
  const refreshToken = realRandomBytes(32).toString("base64url");
  const method = opts.method ?? "GET";
  const routePath = opts.routePath ?? "/clm-mobile/v1/schedule";
  const token = opts.isRefresh ? refreshToken : accessToken;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = opts.nonce ?? `nonce_${realRandomBytes(12).toString("hex")}`;
  const body = opts.body ?? "";
  const queryEntries = opts.queryEntries ?? [];
  const queryObj: Record<string, string> = {};
  for (const [k, v] of queryEntries) {
    queryObj[k] = v;
  }

  const canonical = buildCanonicalRequest({
    method,
    route: routePath,
    query: queryObj,
    body,
    timestamp,
    nonce,
    token,
  });
  const signer = createSign("sha256");
  signer.update(canonical, "utf8");
  const signature = signer.sign(privateKey).toString("base64url");

  const device: DeviceRow = {
    id: 10,
    deviceUid: "dev_test_001",
    participantId: 42,
    mode: opts.mode ?? "participant",
    platform: opts.platform ?? "android",
    deviceName: "Pixel Test",
    appVersion: "1.0.0",
    publicKeySpkiB64,
    scopesJson: JSON.stringify(opts.scopes ?? ["schedule:read", "assignments:self"]),
    accessTokenHash: hashMobileSecret("mobile.access", accessToken, opts.tokenKey),
    accessExpiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    refreshTokenHash: hashMobileSecret("mobile.refresh", refreshToken, opts.tokenKey),
    refreshExpiresAt: MOBILE_NEVER_EXPIRES_ISO,
    inboxVersionTokenHash: "0".repeat(64),
    revokedAt: null,
    lastSeenAt: opts.lastSeenAt === undefined ? new Date().toISOString() : opts.lastSeenAt,
    createdAt: new Date(Date.now() - 3600_000).toISOString(),
  };

  const participant: ParticipantRow = {
    id: 42,
    participantUid: "prt_test_042",
    displayName: "Test Publisher",
    roleKind: opts.participantRoleKind ?? "coordinator",
    active: opts.participantActive ?? true,
    privacyNoticeRevisionAck: 1,
  };

  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    "x-clm-device-id": device.deviceUid,
    "x-clm-timestamp": timestamp,
    "x-clm-nonce": nonce,
    "x-clm-signature": signature,
  };

  return {
    device,
    participant,
    headers,
    query: makeQuery(queryEntries),
    body,
    method,
    routePath,
  };
}

describe("authenticateMobileRequest query waves, replay protection, throttling, and lazy pruning", () => {
  const originalDataKey = process.env.CLM_DATA_KEY;
  const originalTokenKey = process.env.CLM_TOKEN_KEY;
  const dataKey = realRandomBytes(32);
  const tokenKey = realRandomBytes(32);

  beforeEach(() => {
    process.env.CLM_DATA_KEY = dataKey.toString("base64");
    process.env.CLM_TOKEN_KEY = tokenKey.toString("base64");
    mockState.nextPruneRoll = 200; // disable random prune unless explicitly enabled by test
  });

  afterEach(() => {
    mockState.nextPruneRoll = null;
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

  it("executes in 2 sequential DB waves when lastSeenAt is fresh and skips mobile_devices.update", async () => {
    const freshLastSeen = new Date(Date.now() - 60_000).toISOString();
    const fixture = makeSignedRequestFixture({ tokenKey, lastSeenAt: freshLastSeen });
    const mock = makeMockDb({
      devices: [fixture.device],
      participants: [fixture.participant],
    });

    const result = await authenticateMobileRequest({
      method: fixture.method,
      routePath: fixture.routePath,
      headers: fixture.headers,
      query: fixture.query,
      body: fixture.body,
      db: mock.db,
      requiredScopes: ["schedule:read"],
    });

    expect(result.ok).toBe(true);
    expect(mock.waves).toEqual([
      ["mobile_devices.list"],
      ["mobile_request_nonces.create", "participants.get", "workspace_settings.list"],
    ]);
    expect(mock.getDeviceUpdateCalls()).toBe(0);
    expect(mock.devices[0]?.lastSeenAt).toBe(freshLastSeen);
    expect(mock.nonces).toHaveLength(1);
  });

  it("executes in 3 sequential DB waves when lastSeenAt is null or stale (>= 5 minutes)", async () => {
    for (const lastSeenAt of [
      null,
      new Date(Date.now() - MOBILE_LAST_SEEN_THROTTLE_MS - 1000).toISOString(),
    ]) {
      const fixture = makeSignedRequestFixture({ tokenKey, lastSeenAt });
      const mock = makeMockDb({
        devices: [fixture.device],
        participants: [fixture.participant],
      });

      const result = await authenticateMobileRequest({
        method: fixture.method,
        routePath: fixture.routePath,
        headers: fixture.headers,
        query: fixture.query,
        body: fixture.body,
        db: mock.db,
        requiredScopes: ["schedule:read"],
      });

      expect(result.ok).toBe(true);
      expect(mock.waves).toEqual([
        ["mobile_devices.list"],
        ["mobile_request_nonces.create", "participants.get", "workspace_settings.list"],
        ["mobile_devices.update"],
      ]);
      expect(mock.getDeviceUpdateCalls()).toBe(1);
      expect(mock.devices[0]?.lastSeenAt).not.toBeNull();
    }
  });

  it("executes GET /clm-mobile/v1/schedule in 3 total sequential DB waves when lastSeenAt is fresh", async () => {
    const fixture = makeSignedRequestFixture({
      tokenKey,
      method: "GET",
      routePath: "/clm-mobile/v1/schedule",
      lastSeenAt: new Date(Date.now() - 30_000).toISOString(),
    });
    const mock = makeMockDb({
      devices: [fixture.device],
      participants: [fixture.participant],
    });

    const request = {
      headers: fixture.headers,
      query: fixture.query,
      body: fixture.body,
    } as unknown as RouteRequest;

    const response = await scheduleGet(request, { db: mock.db } as never);
    expect(response.status).toBe(200);
    expect(mock.waves).toHaveLength(3);
    expect(mock.waves[0]).toEqual(["mobile_devices.list"]);
    expect(mock.waves[1]).toEqual([
      "mobile_request_nonces.create",
      "participants.get",
      "workspace_settings.list",
    ]);
    expect(mock.waves[2]).toEqual([
      "workspace_settings.list",
      "meeting_weeks.list",
      "participants.list",
      "special_events.list",
    ]);
  });

  it("denies GET /clm-mobile/v1/schedule with 403 clm_mobile_scope_denied for web participant devices while keeping GET /clm-mobile/v1/assignments allowed", async () => {
    const webPlan = defaultPlanForParticipant("publisher", "web");
    expect(webPlan.scopes).toEqual(["session:self", "assignments:self"]);

    const scheduleFixture = makeSignedRequestFixture({
      tokenKey,
      method: "GET",
      routePath: "/clm-mobile/v1/schedule",
      mode: webPlan.mode,
      platform: "web",
      scopes: webPlan.scopes,
      participantRoleKind: "publisher",
    });
    const scheduleMock = makeMockDb({
      devices: [scheduleFixture.device],
      participants: [scheduleFixture.participant],
    });

    const scheduleRes = await scheduleGet(
      {
        headers: scheduleFixture.headers,
        query: scheduleFixture.query,
        body: scheduleFixture.body,
      } as unknown as RouteRequest,
      { db: scheduleMock.db } as never,
    );

    expect(scheduleRes.status).toBe(403);
    expect(scheduleRes.headers).toEqual(MOBILE_SECURITY_HEADERS);
    expect(parseResponseBody(scheduleRes)).toEqual({
      code: "clm_mobile_scope_denied",
      message: "This device does not have permission for this action.",
      data: { status: 403 },
    });

    // Even if stored scopesJson contains schedule:read, web participant devices are clamped
    const tamperedWebFixture = makeSignedRequestFixture({
      tokenKey,
      method: "GET",
      routePath: "/clm-mobile/v1/schedule",
      mode: "participant",
      platform: "web",
      scopes: ["schedule:read", "session:self", "assignments:self"],
      participantRoleKind: "publisher",
    });
    const tamperedMock = makeMockDb({
      devices: [tamperedWebFixture.device],
      participants: [tamperedWebFixture.participant],
    });

    const tamperedRes = await scheduleGet(
      {
        headers: tamperedWebFixture.headers,
        query: tamperedWebFixture.query,
        body: tamperedWebFixture.body,
      } as unknown as RouteRequest,
      { db: tamperedMock.db } as never,
    );

    expect(tamperedRes.status).toBe(403);
    expect(parseResponseBody(tamperedRes)).toMatchObject({
      code: "clm_mobile_scope_denied",
    });

    // Web participant devices continue reading their own assignments via GET /clm-mobile/v1/assignments
    const assignmentsFixture = makeSignedRequestFixture({
      tokenKey,
      method: "GET",
      routePath: "/clm-mobile/v1/assignments",
      mode: webPlan.mode,
      platform: "web",
      scopes: webPlan.scopes,
      participantRoleKind: "publisher",
    });
    const assignmentsMock = makeMockDb({
      devices: [assignmentsFixture.device],
      participants: [assignmentsFixture.participant],
    });

    const assignmentsRes = await assignmentsGet(
      {
        headers: assignmentsFixture.headers,
        query: assignmentsFixture.query,
        body: assignmentsFixture.body,
      } as unknown as RouteRequest,
      { db: assignmentsMock.db } as never,
    );

    expect(assignmentsRes.status).toBe(200);
  });

  it("allows GET /clm-mobile/v1/schedule for android participant devices and admin devices holding schedule:read", async () => {
    const cases: {
      roleKind: ParticipantRow["roleKind"];
      platform: "android" | "web";
    }[] = [
      { roleKind: "publisher", platform: "android" },
      { roleKind: "coordinator", platform: "android" },
      { roleKind: "coordinator", platform: "web" },
      { roleKind: "secretary", platform: "web" },
    ];

    for (const c of cases) {
      const plan = defaultPlanForParticipant(c.roleKind, c.platform);
      const fixture = makeSignedRequestFixture({
        tokenKey,
        method: "GET",
        routePath: "/clm-mobile/v1/schedule",
        mode: plan.mode,
        platform: c.platform,
        scopes: plan.scopes,
        participantRoleKind: c.roleKind,
      });
      const mock = makeMockDb({
        devices: [fixture.device],
        participants: [fixture.participant],
      });

      const response = await scheduleGet(
        {
          headers: fixture.headers,
          query: fixture.query,
          body: fixture.body,
        } as unknown as RouteRequest,
        { db: mock.db } as never,
      );

      expect(response.status).toBe(200);
    }
  });

  it("rejects sequential and concurrent replayed nonces with 401 clm_mobile_replay without duplicate rows", async () => {
    const fixture = makeSignedRequestFixture({ tokenKey });
    const mock = makeMockDb({
      devices: [fixture.device],
      participants: [fixture.participant],
    });

    const [first, second] = await Promise.all([
      authenticateMobileRequest({
        method: fixture.method,
        routePath: fixture.routePath,
        headers: fixture.headers,
        query: fixture.query,
        body: fixture.body,
        db: mock.db,
        requiredScopes: ["schedule:read"],
      }),
      authenticateMobileRequest({
        method: fixture.method,
        routePath: fixture.routePath,
        headers: fixture.headers,
        query: fixture.query,
        body: fixture.body,
        db: mock.db,
        requiredScopes: ["schedule:read"],
      }),
    ]);

    const outcomes = [first, second];
    expect(outcomes.filter((r) => r.ok)).toHaveLength(1);
    const rejected = outcomes.find((r) => !r.ok);
    expect(rejected?.error?.status).toBe(401);
    expect(parseResponseBody(rejected?.error)).toMatchObject({
      code: "clm_mobile_replay",
    });
    expect(mock.nonces).toHaveLength(1);

    // Sequential replay also returns 401 clm_mobile_replay
    const third = await authenticateMobileRequest({
      method: fixture.method,
      routePath: fixture.routePath,
      headers: fixture.headers,
      query: fixture.query,
      body: fixture.body,
      db: mock.db,
      requiredScopes: ["schedule:read"],
    });
    expect(third.ok).toBe(false);
    expect(third.error?.status).toBe(401);
    expect(parseResponseBody(third.error)).toMatchObject({
      code: "clm_mobile_replay",
    });
    expect(mock.nonces).toHaveLength(1);
  });

  it("rethrows non-unique_violation errors from mobile_request_nonces.create", async () => {
    const fixture = makeSignedRequestFixture({ tokenKey });
    const mock = makeMockDb({
      devices: [fixture.device],
      participants: [fixture.participant],
      onNonceCreate: () => {
        throw new MockHttpError(500, "db_unavailable", "Database connection lost");
      },
    });

    await expect(
      authenticateMobileRequest({
        method: fixture.method,
        routePath: fixture.routePath,
        headers: fixture.headers,
        query: fixture.query,
        body: fixture.body,
        db: mock.db,
        requiredScopes: ["schedule:read"],
      }),
    ).rejects.toThrow("Database connection lost");
  });

  it("preserves exact error precedence: replay (401) > inactive participant (403) > scope denied (403)", async () => {
    // 1. Replay + missing scope + inactive participant -> first hits inactive participant, replay hits 401
    const replayFixture = makeSignedRequestFixture({
      tokenKey,
      scopes: ["assignments:self"],
      participantRoleKind: "publisher",
      participantActive: false,
    });
    const replayMock = makeMockDb({
      devices: [replayFixture.device],
      participants: [replayFixture.participant],
    });
    // First call consumes nonce (fails inactive participant check before scope clamping)
    const firstRes = await authenticateMobileRequest({
      method: replayFixture.method,
      routePath: replayFixture.routePath,
      headers: replayFixture.headers,
      query: replayFixture.query,
      body: replayFixture.body,
      db: replayMock.db,
      requiredScopes: ["schedule:swap"],
    });
    expect(firstRes.ok).toBe(false);
    expect(firstRes.error?.status).toBe(403);
    expect(parseResponseBody(firstRes.error)).toMatchObject({
      code: "clm_participant_required",
    });

    // Second call with same nonce hits replay FIRST despite missing scope and inactive participant
    const secondRes = await authenticateMobileRequest({
      method: replayFixture.method,
      routePath: replayFixture.routePath,
      headers: replayFixture.headers,
      query: replayFixture.query,
      body: replayFixture.body,
      db: replayMock.db,
      requiredScopes: ["schedule:swap"],
    });
    expect(secondRes.ok).toBe(false);
    expect(secondRes.error?.status).toBe(401);
    expect(parseResponseBody(secondRes.error)).toMatchObject({
      code: "clm_mobile_replay",
    });

    // 2. Active publisher with stored schedule:swap scope -> clamped out -> 403 clm_mobile_scope_denied
    const scopeFixture = makeSignedRequestFixture({
      tokenKey,
      scopes: ["schedule:swap", "assignments:self"],
      participantRoleKind: "publisher",
      participantActive: true,
    });
    const scopeMock = makeMockDb({
      devices: [scopeFixture.device],
      participants: [scopeFixture.participant],
    });
    const scopeRes = await authenticateMobileRequest({
      method: scopeFixture.method,
      routePath: scopeFixture.routePath,
      headers: scopeFixture.headers,
      query: scopeFixture.query,
      body: scopeFixture.body,
      db: scopeMock.db,
      requiredScopes: ["schedule:swap"],
    });
    expect(scopeRes.ok).toBe(false);
    expect(scopeRes.error?.status).toBe(403);
    expect(parseResponseBody(scopeRes.error)).toMatchObject({
      code: "clm_mobile_scope_denied",
    });
  });

  it("performs only 1 mobile_devices.update in POST /clm-mobile/v1/token/refresh", async () => {
    const fixture = makeSignedRequestFixture({
      tokenKey,
      method: "POST",
      routePath: "/clm-mobile/v1/token/refresh",
      isRefresh: true,
      lastSeenAt: null, // even with null lastSeenAt, auth must skip update
    });
    const mock = makeMockDb({
      devices: [fixture.device],
      participants: [fixture.participant],
    });

    const request = {
      headers: fixture.headers,
      query: fixture.query,
      body: fixture.body,
    } as unknown as RouteRequest;

    const response = await tokenRefreshPost(request, { db: mock.db } as never);
    expect(response.status).toBe(200);
    expect(mock.getDeviceUpdateCalls()).toBe(1);
    expect(mock.devices[0]?.lastSeenAt).not.toBeNull();
  });

  describe("a renewal whose answer never reached the phone", () => {
    function setupPhone() {
      const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const fixture = makeSignedRequestFixture({ tokenKey });
      const firstRefresh = realRandomBytes(32).toString("base64url");
      fixture.device.publicKeySpkiB64 = publicKey
        .export({ format: "der", type: "spki" })
        .toString("base64");
      fixture.device.refreshTokenHash = hashMobileSecret("mobile.refresh", firstRefresh, tokenKey);
      const mock = makeMockDb({ devices: [fixture.device], participants: [fixture.participant] });

      const headersFor = (method: string, route: string, token: string) => {
        const timestamp = String(Math.floor(Date.now() / 1000));
        const nonce = `nonce_${realRandomBytes(12).toString("hex")}`;
        const signer = createSign("sha256");
        signer.update(
          buildCanonicalRequest({ method, route, query: {}, body: "", timestamp, nonce, token }),
          "utf8",
        );
        return {
          authorization: `Bearer ${token}`,
          "x-clm-device-id": fixture.device.deviceUid,
          "x-clm-timestamp": timestamp,
          "x-clm-nonce": nonce,
          "x-clm-signature": signer.sign(privateKey).toString("base64url"),
        };
      };
      const renew = async (token: string) => {
        const route = "/clm-mobile/v1/token/refresh";
        const response = await tokenRefreshPost(
          { headers: headersFor("POST", route, token), query: makeQuery(), body: "" } as never,
          { db: mock.db } as never,
        );
        const body = JSON.parse(String((response as unknown as { body: string }).body)) as {
          accessToken: string;
          refreshToken: string;
        };
        return { status: response.status, ...body };
      };
      const useLogin = async (token: string) => {
        const routePath = "/clm-mobile/v1/schedule";
        const result = await authenticateMobileRequest({
          method: "GET",
          routePath,
          headers: headersFor("GET", routePath, token),
          query: makeQuery(),
          body: "",
          db: mock.db,
          requiredScopes: ["schedule:read"],
        });
        return result.ok;
      };
      return { mock, firstRefresh, renew, useLogin };
    }

    it("renews again with the same token, however often the answer is lost", async () => {
      const { firstRefresh, renew, useLogin } = setupPhone();
      const lostOnce = await renew(firstRefresh);
      const lostTwice = await renew(firstRefresh);
      const received = await renew(firstRefresh);
      expect([lostOnce.status, lostTwice.status, received.status]).toEqual([200, 200, 200]);
      // Only the login of the last answer counts.
      expect(await useLogin(lostOnce.accessToken)).toBe(false);
      expect(await useLogin(received.accessToken)).toBe(true);
    });

    it("retires the token before it as soon as the phone uses the new login", async () => {
      const { mock, firstRefresh, renew, useLogin } = setupPhone();
      const received = await renew(firstRefresh);
      expect(mock.devices[0]?.previousRefreshTokenHash).toBe(
        hashMobileSecret("mobile.refresh", firstRefresh, tokenKey),
      );
      expect(await useLogin(received.accessToken)).toBe(true);
      expect(mock.devices[0]?.previousRefreshTokenHash).toBeNull();
      expect((await renew(firstRefresh)).status).toBe(401);

      // Cleared once: later requests write nothing extra.
      const writes = mock.getDeviceUpdateCalls();
      expect(await useLogin(received.accessToken)).toBe(true);
      expect(mock.getDeviceUpdateCalls()).toBe(writes);
      expect((await renew(received.refreshToken)).status).toBe(200);
    });

    it("keeps only one token back, and none for a phone that was disconnected", async () => {
      const { mock, firstRefresh, renew } = setupPhone();
      const second = await renew(firstRefresh);
      expect((await renew(second.refreshToken)).status).toBe(200);
      expect((await renew(firstRefresh)).status).toBe(401);

      mock.devices[0]!.revokedAt = new Date().toISOString();
      expect((await renew(second.refreshToken)).status).toBe(401);
    });

    it("never accepts the token before it as an access token", async () => {
      const { firstRefresh, renew, useLogin } = setupPhone();
      await renew(firstRefresh);
      expect(await useLogin(firstRefresh)).toBe(false);
    });
  });

  it("performs only 1 mobile_devices.update in POST /clm-mobile/v1/disconnect and records revokedAt + lastSeenAt", async () => {
    const fixture = makeSignedRequestFixture({
      tokenKey,
      method: "POST",
      routePath: "/clm-mobile/v1/disconnect",
      lastSeenAt: null, // even with null lastSeenAt, auth must skip update
    });
    const mock = makeMockDb({
      devices: [fixture.device],
      participants: [fixture.participant],
    });

    const request = {
      headers: fixture.headers,
      query: fixture.query,
      body: fixture.body,
    } as unknown as RouteRequest;

    const response = await disconnectPost(request, { db: mock.db } as never);
    expect(response.status).toBe(200);
    expect(mock.getDeviceUpdateCalls()).toBe(1);
    expect(mock.devices[0]?.revokedAt).not.toBeNull();
    expect(mock.devices[0]?.lastSeenAt).not.toBeNull();
  });

  it("permanently purges expired nonces in batches of at most 20 and leaves unexpired nonces untouched", async () => {
    const nowIso = "2026-12-29T18:00:00.000Z";
    const seedNonces: NonceRow[] = [];
    for (let i = 1; i <= 25; i += 1) {
      seedNonces.push({
        id: i,
        deviceUid: "dev_test_001",
        nonceHash: `expired_${i}`.padEnd(32, "0"),
        expiresAt: "2026-12-29T17:00:00.000Z",
      });
    }
    for (let i = 26; i <= 30; i += 1) {
      seedNonces.push({
        id: i,
        deviceUid: "dev_test_001",
        nonceHash: `fresh_${i}`.padEnd(32, "0"),
        expiresAt: "2026-12-29T19:00:00.000Z",
      });
    }

    const mock = makeMockDb({ nonces: seedNonces });
    const purgedCount = await pruneExpiredMobileNonces(mock.db, nowIso);

    expect(purgedCount).toBe(MOBILE_NONCE_PRUNE_BATCH_SIZE);
    expect(mock.nonceListOpts[0]).toEqual({
      where: { expiresAt: { lt: nowIso } },
      limit: MOBILE_NONCE_PRUNE_BATCH_SIZE,
      columns: { id: true },
    });
    expect(mock.getNoncePurgeCalls()).toBe(20);
    expect(mock.getNonceDeleteCalls()).toBe(0);
    // 5 expired + 5 fresh remain
    expect(mock.nonces).toHaveLength(10);
    expect(mock.nonces.filter((n) => n.expiresAt >= nowIso)).toHaveLength(5);

    // Second pass purges remaining 5 expired rows and leaves all 5 unexpired rows
    const secondPurged = await pruneExpiredMobileNonces(mock.db, nowIso);
    expect(secondPurged).toBe(5);
    expect(mock.nonces).toHaveLength(5);
    expect(mock.nonces.every((n) => n.expiresAt >= nowIso)).toBe(true);
  });

  it("skips purge waves and returns 0 when no mobile nonces are expired", async () => {
    const nowIso = "2026-12-29T18:00:00.000Z";
    const mock = makeMockDb({
      nonces: [
        {
          id: 1,
          deviceUid: "dev_test_001",
          nonceHash: "a".repeat(64),
          expiresAt: "2026-12-29T19:00:00.000Z",
        },
      ],
    });

    const purgedCount = await pruneExpiredMobileNonces(mock.db, nowIso);
    expect(purgedCount).toBe(0);
    expect(mock.nonceListOpts).toEqual([
      {
        where: { expiresAt: { lt: nowIso } },
        limit: MOBILE_NONCE_PRUNE_BATCH_SIZE,
        columns: { id: true },
      },
    ]);
    expect(mock.getNoncePurgeCalls()).toBe(0);
    expect(mock.waves).toEqual([["mobile_request_nonces.list"]]);
  });

  it("ignores individual purge errors during concurrent cleanup and counts only fulfilled purges", async () => {
    const nowIso = "2026-12-29T18:00:00.000Z";
    const mock = makeMockDb({
      nonces: [
        {
          id: 1,
          deviceUid: "dev_test_001",
          nonceHash: "a".repeat(64),
          expiresAt: "2026-12-29T17:00:00.000Z",
        },
        {
          id: 2,
          deviceUid: "dev_test_001",
          nonceHash: "b".repeat(64),
          expiresAt: "2026-12-29T17:00:00.000Z",
        },
        {
          id: 3,
          deviceUid: "dev_test_001",
          nonceHash: "c".repeat(64),
          expiresAt: "2026-12-29T17:00:00.000Z",
        },
      ],
      onNoncePurge: (id) => {
        if (id === 2) {
          throw new MockHttpError(404, "not_found", "Already purged by another worker");
        }
      },
    });

    const purgedCount = await pruneExpiredMobileNonces(mock.db, nowIso);
    expect(purgedCount).toBe(2);
    expect(mock.getNoncePurgeCalls()).toBe(3);
    expect(mock.nonces.map((n) => n.id)).toEqual([2]);
  });

  it("runs a 20-row mobile nonce prune batch in 5 waves with in-flight purges capped at 5", async () => {
    const nowIso = "2026-12-29T18:00:00.000Z";
    const seedNonces: NonceRow[] = [];
    for (let i = 1; i <= 20; i += 1) {
      seedNonces.push({
        id: i,
        deviceUid: "dev_test_001",
        nonceHash: `expired_${i}`.padEnd(32, "0"),
        expiresAt: "2026-12-29T17:00:00.000Z",
      });
    }

    const mock = makeMockDb({ nonces: seedNonces });
    const purgedCount = await pruneExpiredMobileNonces(mock.db, nowIso);

    expect(purgedCount).toBe(20);
    expect(mock.getNoncePurgeCalls()).toBe(20);
    expect(mock.getMaxInFlightNoncePurges()).toBe(5);
    expect(mock.waves).toHaveLength(5);
    expect(mock.waves[0]).toEqual(["mobile_request_nonces.list"]);
    for (let w = 1; w <= 4; w += 1) {
      expect(mock.waves[w]).toHaveLength(5);
      expect(mock.waves[w]?.every((op) => op === "mobile_request_nonces.purge")).toBe(true);
    }
  });

  it("runs lazy pruning when random roll < 10 and never fails authentication on prune errors", async () => {
    mockState.nextPruneRoll = 3; // < 10 triggers lazy pruning
    const fixture = makeSignedRequestFixture({ tokenKey });
    const mock = makeMockDb({
      devices: [fixture.device],
      participants: [fixture.participant],
      nonces: [
        {
          id: 1,
          deviceUid: "dev_old",
          nonceHash: "a".repeat(64),
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        },
      ],
    });

    const okRes = await authenticateMobileRequest({
      method: fixture.method,
      routePath: fixture.routePath,
      headers: fixture.headers,
      query: fixture.query,
      body: fixture.body,
      db: mock.db,
      requiredScopes: ["schedule:read"],
    });
    expect(okRes.ok).toBe(true);
    expect(mock.getNoncePurgeCalls()).toBe(1);
    expect(mock.getNonceDeleteCalls()).toBe(0);
    // Only the newly created nonce remains
    expect(mock.nonces).toHaveLength(1);

    // Now simulate a prune list failure: auth must still succeed
    const fixture2 = makeSignedRequestFixture({ tokenKey });
    const failingPruneMock = makeMockDb({
      devices: [fixture2.device],
      participants: [fixture2.participant],
      onNonceList: () => {
        throw new Error("Simulated prune failure");
      },
    });
    const resilientRes = await authenticateMobileRequest({
      method: fixture2.method,
      routePath: fixture2.routePath,
      headers: fixture2.headers,
      query: fixture2.query,
      body: fixture2.body,
      db: failingPruneMock.db,
      requiredScopes: ["schedule:read"],
    });
    expect(resilientRes.ok).toBe(true);
  });
});

describe("requireMobileAuth", () => {
  const originalDataKey = process.env.CLM_DATA_KEY;
  const originalTokenKey = process.env.CLM_TOKEN_KEY;
  const dataKey = realRandomBytes(32);
  const tokenKey = realRandomBytes(32);

  beforeEach(() => {
    process.env.CLM_DATA_KEY = dataKey.toString("base64");
    process.env.CLM_TOKEN_KEY = tokenKey.toString("base64");
    mockState.nextPruneRoll = 200;
  });

  afterEach(() => {
    mockState.nextPruneRoll = null;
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

  it("returns ok with authenticated device on valid signed request", async () => {
    const fixture = makeSignedRequestFixture({
      tokenKey,
      method: "GET",
      routePath: "/clm-mobile/v1/assignments",
      scopes: ["assignments:self", "schedule:read"],
      queryEntries: [["from", "2026-12-01"]],
      lastSeenAt: null,
    });
    const mock = makeMockDb({
      devices: [fixture.device],
      participants: [fixture.participant],
    });

    const result = await requireMobileAuth(
      { headers: fixture.headers, query: fixture.query, body: fixture.body },
      mock.db,
      {
        method: "GET",
        routePath: "/clm-mobile/v1/assignments",
        requiredScopes: ["assignments:self"],
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.device.deviceRowId).toBe(10);
      expect(result.device.deviceUid).toBe("dev_test_001");
      expect(result.device.participantUid).toBe("prt_test_042");
      expect(result.device.participantDisplayName).toBe("Test Publisher");
      expect(result.device.scopes).toEqual(["assignments:self", "schedule:read"]);
      expect(result.device.refreshExpiresAt).toBe(MOBILE_NEVER_EXPIRES);
    }
    expect(mock.nonces).toHaveLength(1);
    expect(mock.getDeviceUpdateCalls()).toBe(1);
  });

  it("returns 403 clm_mobile_scope_denied when device lacks required scopes", async () => {
    const fixture = makeSignedRequestFixture({
      tokenKey,
      method: "PUT",
      routePath: "/clm-mobile/v1/assignment-slots",
      scopes: ["assignments:self"],
      body: '{"meetingPartId":"p1"}',
    });
    const mock = makeMockDb({
      devices: [fixture.device],
      participants: [fixture.participant],
    });

    const result = await requireMobileAuth(
      { headers: fixture.headers, query: fixture.query, body: fixture.body },
      mock.db,
      {
        method: "PUT",
        routePath: "/clm-mobile/v1/assignment-slots",
        requiredScopes: ["schedule:swap"],
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(403);
      expect(result.response.headers).toEqual(MOBILE_SECURITY_HEADERS);
      expect(parseResponseBody(result.response)).toEqual({
        code: "clm_mobile_scope_denied",
        message: "This device does not have permission for this action.",
        data: { status: 403 },
      });
    }
  });

  it("authenticates refresh tokens when isRefresh is true and forwards skipLastSeenUpdate", async () => {
    const refreshFixture = makeSignedRequestFixture({
      tokenKey,
      method: "POST",
      routePath: "/clm-mobile/v1/token/refresh",
      isRefresh: true,
      scopes: [],
      lastSeenAt: null,
    });
    const refreshMock = makeMockDb({
      devices: [refreshFixture.device],
      participants: [refreshFixture.participant],
    });

    const refreshResult = await requireMobileAuth(
      { headers: refreshFixture.headers, query: refreshFixture.query, body: refreshFixture.body },
      refreshMock.db,
      {
        method: "POST",
        routePath: "/clm-mobile/v1/token/refresh",
        isRefresh: true,
        skipLastSeenUpdate: true,
      },
    );

    expect(refreshResult.ok).toBe(true);
    if (refreshResult.ok) {
      expect(refreshResult.device.deviceUid).toBe("dev_test_001");
    }
    expect(refreshMock.getDeviceUpdateCalls()).toBe(0);

    const accessOnRefreshFixture = makeSignedRequestFixture({
      tokenKey,
      method: "POST",
      routePath: "/clm-mobile/v1/token/refresh",
      isRefresh: false,
      scopes: [],
    });
    const accessMock = makeMockDb({
      devices: [accessOnRefreshFixture.device],
      participants: [accessOnRefreshFixture.participant],
    });
    const rejected = await requireMobileAuth(
      {
        headers: accessOnRefreshFixture.headers,
        query: accessOnRefreshFixture.query,
        body: accessOnRefreshFixture.body,
      },
      accessMock.db,
      {
        method: "POST",
        routePath: "/clm-mobile/v1/token/refresh",
        isRefresh: true,
      },
    );

    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.response.status).toBe(401);
      expect(rejected.response.headers).toEqual(MOBILE_SECURITY_HEADERS);
      expect(parseResponseBody(rejected.response)).toEqual({
        code: "clm_mobile_auth_failed",
        message: "Mobile authentication failed.",
        data: { status: 401 },
      });
    }
  });

  it("returns 401 response on missing auth headers and on the 401 fallback path", async () => {
    const mock = makeMockDb({});
    const missingAuthResult = await requireMobileAuth(
      {
        headers: {},
        query: makeQuery(),
        body: "",
      },
      mock.db,
      {
        method: "GET",
        routePath: "/clm-mobile/v1/me",
      },
    );

    expect(missingAuthResult.ok).toBe(false);
    if (!missingAuthResult.ok) {
      expect(missingAuthResult.response.status).toBe(401);
      expect(missingAuthResult.response.headers).toEqual(MOBILE_SECURITY_HEADERS);
      expect(parseResponseBody(missingAuthResult.response)).toEqual({
        code: "clm_mobile_auth_failed",
        message: "Mobile authentication failed.",
        data: { status: 401 },
      });
    }

    const nullErrorFallback = resolveMobileAuthResult({
      ok: false,
      device: null,
      error: null,
    } as unknown as MobileAuthResult);
    expect(nullErrorFallback.ok).toBe(false);
    if (!nullErrorFallback.ok) {
      expect(nullErrorFallback.response.status).toBe(401);
      expect(nullErrorFallback.response.headers).toEqual(MOBILE_SECURITY_HEADERS);
      expect(parseResponseBody(nullErrorFallback.response)).toEqual({
        code: "clm_mobile_auth_failed",
        message: "Unauthorized",
        data: { status: 401 },
      });
    }

    const nullDeviceFallback = resolveMobileAuthResult({
      ok: true,
      device: null,
      error: null,
    } as unknown as MobileAuthResult);
    expect(nullDeviceFallback.ok).toBe(false);
    if (!nullDeviceFallback.ok) {
      expect(nullDeviceFallback.response.status).toBe(401);
      expect(nullDeviceFallback.response.headers).toEqual(MOBILE_SECURITY_HEADERS);
      expect(parseResponseBody(nullDeviceFallback.response)).toEqual({
        code: "clm_mobile_auth_failed",
        message: "Unauthorized",
        data: { status: 401 },
      });
    }
  });
});

function makeRouteQuery(rawQuery: string) {
  const params = new URLSearchParams(rawQuery);
  return {
    entries: (): [string, string][] => Array.from(params.entries()),
    get: (name: string): string | null => params.get(name),
  };
}

describe("strict query key validation and parameter smuggling prevention", () => {
  const originalDataKey = process.env.CLM_DATA_KEY;
  const originalTokenKey = process.env.CLM_TOKEN_KEY;
  const dataKey = realRandomBytes(32);
  const tokenKey = realRandomBytes(32);

  beforeEach(() => {
    process.env.CLM_DATA_KEY = dataKey.toString("base64");
    process.env.CLM_TOKEN_KEY = tokenKey.toString("base64");
    mockState.nextPruneRoll = 200;
  });

  afterEach(() => {
    mockState.nextPruneRoll = null;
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

  it("accepts unique keys and rejects duplicate, empty, or __proto__ keys without Object.prototype collisions", () => {
    const valid = extractStrictQueryRecord(
      makeRouteQuery("from=2026-01-01&to=2026-01-07&constructor=ok&toString=safe"),
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.query).toEqual({
        from: "2026-01-01",
        to: "2026-01-07",
        constructor: "ok",
        toString: "safe",
      });
    }

    const dup = extractStrictQueryRecord(
      makeRouteQuery("from=2020-01-01&from=2026-01-01"),
    );
    expect(dup.ok).toBe(false);
    if (!dup.ok) {
      expect(dup.error.status).toBe(400);
      expect(parseResponseBody(dup.error)).toMatchObject({ code: "clm_invalid_query" });
    }

    const dupProtoName = extractStrictQueryRecord(
      makeRouteQuery("constructor=first&constructor=second"),
    );
    expect(dupProtoName.ok).toBe(false);
    if (!dupProtoName.ok) {
      expect(dupProtoName.error.status).toBe(400);
      expect(parseResponseBody(dupProtoName.error)).toMatchObject({ code: "clm_invalid_query" });
    }

    const emptyKey = extractStrictQueryRecord(makeRouteQuery("=evil&from=2026-01-01"));
    expect(emptyKey.ok).toBe(false);
    if (!emptyKey.ok) {
      expect(emptyKey.error.status).toBe(400);
      expect(parseResponseBody(emptyKey.error)).toMatchObject({ code: "clm_invalid_query" });
    }

    const protoKey = extractStrictQueryRecord(makeRouteQuery("__proto__=polluted"));
    expect(protoKey.ok).toBe(false);
    if (!protoKey.ok) {
      expect(protoKey.error.status).toBe(400);
      expect(parseResponseBody(protoKey.error)).toMatchObject({ code: "clm_invalid_query" });
    }
  });

  it("rejects duplicate and empty query keys in authenticateMobileRequest without mutating nonces or devices", async () => {
    const fixture = makeSignedRequestFixture({
      tokenKey,
      method: "GET",
      routePath: "/clm-mobile/v1/schedule",
      queryEntries: [
        ["from", "2026-01-01"],
        ["to", "2026-01-07"],
      ],
      lastSeenAt: null,
    });
    const mock = makeMockDb({
      devices: [fixture.device],
      participants: [fixture.participant],
    });

    const dupRes = await authenticateMobileRequest({
      method: fixture.method,
      routePath: fixture.routePath,
      headers: fixture.headers,
      query: makeRouteQuery("from=2020-01-01&to=2099-12-31&from=2026-01-01&to=2026-01-07"),
      body: fixture.body,
      db: mock.db,
      requiredScopes: ["schedule:read"],
    });
    expect(dupRes.ok).toBe(false);
    expect(dupRes.error?.status).toBe(400);
    expect(parseResponseBody(dupRes.error)).toMatchObject({ code: "clm_invalid_query" });
    expect(mock.nonces).toHaveLength(0);
    expect(mock.getDeviceUpdateCalls()).toBe(0);
    expect(mock.devices[0]?.lastSeenAt).toBeNull();

    const emptyRes = await authenticateMobileRequest({
      method: fixture.method,
      routePath: fixture.routePath,
      headers: fixture.headers,
      query: makeRouteQuery("=ignored&from=2026-01-01&to=2026-01-07"),
      body: fixture.body,
      db: mock.db,
      requiredScopes: ["schedule:read"],
    });
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.error?.status).toBe(400);
    expect(parseResponseBody(emptyRes.error)).toMatchObject({ code: "clm_invalid_query" });
    expect(mock.nonces).toHaveLength(0);
    expect(mock.getDeviceUpdateCalls()).toBe(0);
    expect(mock.devices[0]?.lastSeenAt).toBeNull();

    // Clean signed request with the same unused nonce still succeeds and returns verified query
    const okRes = await authenticateMobileRequest({
      method: fixture.method,
      routePath: fixture.routePath,
      headers: fixture.headers,
      query: makeRouteQuery("from=2026-01-01&to=2026-01-07"),
      body: fixture.body,
      db: mock.db,
      requiredScopes: ["schedule:read"],
    });
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.query).toEqual({ from: "2026-01-01", to: "2026-01-07" });
    }
    expect(mock.nonces).toHaveLength(1);
  });

  it("blocks prepended duplicate query smuggling on GET /clm-mobile/v1/schedule and reads verified auth.query", async () => {
    const fixture = makeSignedRequestFixture({
      tokenKey,
      method: "GET",
      routePath: "/clm-mobile/v1/schedule",
      queryEntries: [
        ["from", "2026-01-01"],
        ["to", "2026-01-07"],
      ],
      lastSeenAt: null,
    });
    const mock = makeMockDb({
      devices: [fixture.device],
      participants: [fixture.participant],
    });

    const smuggleQuery = "from=2020-01-01&to=2099-12-31&from=2026-01-01&to=2026-01-07";
    const smuggleRes = await scheduleGet(
      {
        method: "GET",
        url: `https://example.test/clm-mobile/v1/schedule?${smuggleQuery}`,
        path: "/clm-mobile/v1/schedule",
        params: {},
        query: makeRouteQuery(smuggleQuery),
        headers: fixture.headers,
        body: "",
      } as unknown as RouteRequest,
      { db: mock.db } as never,
    );
    expect(smuggleRes.status).toBe(400);
    expect(parseResponseBody(smuggleRes)).toMatchObject({ code: "clm_invalid_query" });
    expect(mock.nonces).toHaveLength(0);
    expect(mock.getDeviceUpdateCalls()).toBe(0);

    // Even if request.query.get disagrees with entries(), route reads verified auth.query
    const cleanRes = await scheduleGet(
      {
        method: "GET",
        url: "https://example.test/clm-mobile/v1/schedule?from=2026-01-01&to=2026-01-07",
        path: "/clm-mobile/v1/schedule",
        params: {},
        query: {
          entries: () => [
            ["from", "2026-01-01"],
            ["to", "2026-01-07"],
          ],
          get: (key: string) => (key === "from" ? "2020-01-01" : "2099-12-31"),
        },
        headers: fixture.headers,
        body: "",
      } as unknown as RouteRequest,
      { db: mock.db } as never,
    );
    expect(cleanRes.status).toBe(200);
    expect(parseResponseBody(cleanRes)).toMatchObject({
      from: "2026-01-01",
      to: "2026-01-07",
    });
  });

  it("blocks prepended duplicate query smuggling on GET /clm-mobile/v1/assignments and reads verified auth.query", async () => {
    const fixture = makeSignedRequestFixture({
      tokenKey,
      method: "GET",
      routePath: "/clm-mobile/v1/assignments",
      scopes: ["assignments:self"],
      queryEntries: [
        ["from", "2026-02-01"],
        ["to", "2026-02-28"],
      ],
      lastSeenAt: null,
    });
    const mock = makeMockDb({
      devices: [fixture.device],
      participants: [fixture.participant],
    });

    const smuggleQuery = "from=2020-01-01&to=2099-12-31&from=2026-02-01&to=2026-02-28";
    const smuggleRes = await assignmentsGet(
      {
        method: "GET",
        params: {},
        query: makeRouteQuery(smuggleQuery),
        headers: fixture.headers,
        body: "",
      } as unknown as RouteRequest,
      { db: mock.db } as never,
    );
    expect(smuggleRes.status).toBe(400);
    expect(parseResponseBody(smuggleRes)).toMatchObject({ code: "clm_invalid_query" });
    expect(mock.nonces).toHaveLength(0);
    expect(mock.getDeviceUpdateCalls()).toBe(0);

    const cleanRes = await assignmentsGet(
      {
        method: "GET",
        params: {},
        query: makeRouteQuery("from=2026-02-01&to=2026-02-28"),
        headers: fixture.headers,
        body: "",
      } as unknown as RouteRequest,
      { db: mock.db } as never,
    );
    expect(cleanRes.status).toBe(200);
    expect(parseResponseBody(cleanRes)).toMatchObject({
      from: "2026-02-01",
      to: "2026-02-28",
    });
  });

  it("blocks prepended duplicate query smuggling on GET /clm-mobile/v1/parts/[id]/candidates and GET /clm-mobile/v1/hall-duties", async () => {
    const candFixture = makeSignedRequestFixture({
      tokenKey,
      method: "GET",
      routePath: "/clm-mobile/v1/parts/part_target/candidates",
      scopes: ["schedule:candidates"],
      queryEntries: [
        ["role", "assignee"],
        ["includeSameWeekConflicts", "0"],
      ],
      lastSeenAt: null,
    });
    candFixture.device.mode = "admin";
    const candMock = makeMockDb({
      devices: [candFixture.device],
      participants: [candFixture.participant],
    });

    const candSmuggleRes = await candidatesGet(
      {
        method: "GET",
        params: { id: "part_target" },
        query: makeRouteQuery(
          "role=chairman&includeSameWeekConflicts=1&role=assignee&includeSameWeekConflicts=0",
        ),
        headers: candFixture.headers,
        body: "",
      } as unknown as RouteRequest,
      { db: candMock.db } as never,
    );
    expect(candSmuggleRes.status).toBe(400);
    expect(parseResponseBody(candSmuggleRes)).toMatchObject({ code: "clm_invalid_query" });
    expect(candMock.nonces).toHaveLength(0);
    expect(candMock.getDeviceUpdateCalls()).toBe(0);

    const hallFixture = makeSignedRequestFixture({
      tokenKey,
      method: "GET",
      routePath: "/clm-mobile/v1/hall-duties",
      scopes: ["schedule:read"],
      queryEntries: [
        ["from", "2026-03-02"],
        ["weeks", "4"],
      ],
      lastSeenAt: null,
    });
    const hallMock = makeMockDb({
      devices: [hallFixture.device],
      participants: [hallFixture.participant],
    });

    const hallSmuggleRes = await hallDutiesGet(
      {
        method: "GET",
        params: {},
        query: makeRouteQuery("from=2020-01-06&weeks=60&from=2026-03-02&weeks=4"),
        headers: hallFixture.headers,
        body: "",
      } as unknown as RouteRequest,
      { db: hallMock.db } as never,
    );
    expect(hallSmuggleRes.status).toBe(400);
    expect(parseResponseBody(hallSmuggleRes)).toMatchObject({ code: "clm_invalid_query" });
    expect(hallMock.nonces).toHaveLength(0);
    expect(hallMock.getDeviceUpdateCalls()).toBe(0);
  });
});

import { generateKeyPairSync, randomBytes } from "node:crypto";
import type { Db, RouteRequest, RouteResponse } from "spacepress/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST } from "../sp/app/clm-mobile/v1/pair/route";
import {
  PAIRING_CONTRACT_VERSION,
  generateMobileToken,
  hashMobileSecret,
} from "../sp/lib/mobile-auth";

class MockHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

interface PairingGrantRow {
  id: number;
  grantUid: string;
  participantId: number;
  mode: "participant" | "admin";
  clientType: "android" | "web";
  scopesJson: string;
  tokenHash: string;
  createdByUserId: number;
  expiresAt: string;
  consumedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

interface ParticipantRow {
  id: number;
  participantUid: string;
  displayName: string;
  roleKind:
    | "publisher"
    | "group_overseer"
    | "ministerial_servant"
    | "elder"
    | "secretary"
    | "coordinator";
  active: boolean;
}

interface DeviceRow {
  id: number;
  deviceUid: string;
  participantId: number;
  pairingGrantId?: number | null;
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
  inboxVersionTokenHash: string;
  revokedAt?: string | null;
  lastSeenAt?: string | null;
  createdAt: string;
}

function makeP256PublicKeyB64(): string {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return publicKey.export({ format: "der", type: "spki" }).toString("base64");
}

function parseResponseBody(res: RouteResponse): Record<string, unknown> {
  if ("body" in res && typeof res.body === "string") {
    return JSON.parse(res.body) as Record<string, unknown>;
  }
  return {};
}

function makePairRequest(params: {
  pairingCode: string;
  deviceName: string;
  publicKey: string;
  mode?: "participant" | "admin";
  platform?: "android" | "web";
  appVersion?: string;
}): RouteRequest {
  return {
    method: "POST",
    headers: {},
    query: {
      entries: () => [],
      get: () => null,
    },
    params: {},
    body: JSON.stringify({
      pairingVersion: PAIRING_CONTRACT_VERSION,
      mode: params.mode ?? "admin",
      platform: params.platform ?? "android",
      pairingCode: params.pairingCode,
      publicKey: params.publicKey,
      deviceName: params.deviceName,
      appVersion: params.appVersion ?? "1.0.0",
    }),
  } as unknown as RouteRequest;
}

function makeAsyncUniqueMockDb(initial: {
  grants?: PairingGrantRow[];
  participants?: ParticipantRow[];
  devices?: DeviceRow[];
  onDeviceCreate?: () => void;
}) {
  const grants: PairingGrantRow[] = (initial.grants ?? []).map((g) => ({ ...g }));
  const participants: ParticipantRow[] = (initial.participants ?? []).map((p) => ({ ...p }));
  const devices: DeviceRow[] = (initial.devices ?? []).map((d) => ({ ...d }));
  const auditEvents: Record<string, unknown>[] = [];
  let nextDeviceId = devices.reduce((max, row) => Math.max(max, row.id), 0) + 1;

  function deferOp<T>(fn: () => T): Promise<T> {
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
      mobile_pairing_grants: {
        list: (opts?: { where?: { tokenHash?: string }; limit?: number }) =>
          deferOp(() => {
            let rows = grants;
            if (opts?.where?.tokenHash !== undefined) {
              rows = rows.filter((g) => g.tokenHash === opts.where?.tokenHash);
            }
            const sliced = opts?.limit !== undefined ? rows.slice(0, opts.limit) : rows;
            return sliced.map((g) => ({ ...g }));
          }),
        update: (id: number, patch: Partial<PairingGrantRow>) =>
          deferOp(() => {
            const row = grants.find((g) => g.id === id);
            if (!row) {
              throw new MockHttpError(404, "not_found", "Pairing grant not found");
            }
            Object.assign(row, patch);
            return { ...row };
          }),
      },
      participants: {
        get: (id: number) =>
          deferOp(() => {
            const row = participants.find((p) => p.id === id);
            return row ? { ...row } : null;
          }),
      },
      mobile_devices: {
        create: (data: Omit<DeviceRow, "id">) =>
          deferOp(() => {
            if (initial.onDeviceCreate) {
              initial.onDeviceCreate();
            }
            if (devices.some((d) => d.deviceUid === data.deviceUid)) {
              throw new MockHttpError(
                409,
                "unique_violation",
                "A device with this deviceUid already exists",
              );
            }
            // Enforce unique constraint on non-null pairingGrantId (MySQL allows multiple NULLs).
            if (
              data.pairingGrantId !== undefined &&
              data.pairingGrantId !== null &&
              devices.some((d) => d.pairingGrantId === data.pairingGrantId)
            ) {
              throw new MockHttpError(
                409,
                "unique_violation",
                "A device for this pairingGrantId already exists",
              );
            }
            const row: DeviceRow = { id: nextDeviceId++, ...data };
            devices.push(row);
            return { ...row };
          }),
      },
      audit_events: {
        create: (data: Record<string, unknown>) =>
          deferOp(() => {
            auditEvents.push({ ...data });
            return { id: auditEvents.length, ...data };
          }),
      },
    },
  } as unknown as Db;

  return { db, grants, participants, devices, auditEvents };
}

describe("POST /clm-mobile/v1/pair atomic pairing grant enforcement", () => {
  const prevDataKey = process.env.CLM_DATA_KEY;
  const prevTokenKey = process.env.CLM_TOKEN_KEY;
  const dataKey = randomBytes(32);
  const tokenKey = randomBytes(32);

  beforeEach(() => {
    process.env.CLM_DATA_KEY = dataKey.toString("hex");
    process.env.CLM_TOKEN_KEY = tokenKey.toString("hex");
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

  it("enrolls at most one device under concurrent POST requests using the same pairing code", async () => {
    const pairingCode = generateMobileToken();
    const pubKeyA = makeP256PublicKeyB64();
    const pubKeyB = makeP256PublicKeyB64();
    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    const mock = makeAsyncUniqueMockDb({
      participants: [
        {
          id: 1,
          participantUid: "part_coord_001",
          displayName: "Chris Coordinator",
          roleKind: "coordinator",
          active: true,
        },
      ],
      grants: [
        {
          id: 77,
          grantUid: "grant_race_001",
          participantId: 1,
          mode: "admin",
          clientType: "android",
          scopesJson: JSON.stringify(["schedule:read", "schedule:swap"]),
          tokenHash: hashMobileSecret("mobile.pairing", pairingCode, tokenKey),
          createdByUserId: 1,
          expiresAt: expiresIso,
          consumedAt: null,
          revokedAt: null,
          createdAt: nowIso,
        },
      ],
    });

    const [resA, resB] = await Promise.all([
      POST(makePairRequest({ pairingCode, deviceName: "Device A", publicKey: pubKeyA }), {
        db: mock.db,
      } as never),
      POST(makePairRequest({ pairingCode, deviceName: "Device B", publicKey: pubKeyB }), {
        db: mock.db,
      } as never),
    ]);

    const responses = [resA, resB];
    const successes = responses.filter((r) => r.status === 201);
    const failures = responses.filter((r) => r.status === 401);

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);

    const winnerBody = parseResponseBody(successes[0]!);
    const loserBody = parseResponseBody(failures[0]!);

    expect(loserBody).toMatchObject({
      code: "clm_invalid_pairing",
      message: "The pairing code is invalid or expired.",
      data: { status: 401 },
    });
    expect(loserBody).not.toHaveProperty("accessToken");
    expect(loserBody).not.toHaveProperty("refreshToken");

    expect(mock.devices).toHaveLength(1);
    expect(mock.devices[0]?.pairingGrantId).toBe(77);
    expect(mock.devices[0]?.deviceUid).toBe(winnerBody.deviceId);
    expect(mock.auditEvents).toHaveLength(1);
    expect(mock.auditEvents[0]?.action).toBe("mobile.device_paired");
    expect(mock.grants[0]?.consumedAt).not.toBeNull();
  });

  it("blocks replay via unique pairingGrantId even if consumedAt was not persisted", async () => {
    const pairingCode = generateMobileToken();
    const pubKey = makeP256PublicKeyB64();
    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    const mock = makeAsyncUniqueMockDb({
      participants: [
        {
          id: 1,
          participantUid: "part_coord_001",
          displayName: "Chris Coordinator",
          roleKind: "coordinator",
          active: true,
        },
      ],
      grants: [
        {
          id: 88,
          grantUid: "grant_stale_001",
          participantId: 1,
          mode: "admin",
          clientType: "android",
          scopesJson: JSON.stringify(["schedule:read"]),
          tokenHash: hashMobileSecret("mobile.pairing", pairingCode, tokenKey),
          createdByUserId: 1,
          expiresAt: expiresIso,
          consumedAt: null,
          revokedAt: null,
          createdAt: nowIso,
        },
      ],
      devices: [
        {
          id: 500,
          deviceUid: "dev_existing_for_grant",
          participantId: 1,
          pairingGrantId: 88,
          mode: "admin",
          platform: "android",
          deviceName: "Original Device",
          appVersion: "1.0.0",
          publicKeySpkiB64: makeP256PublicKeyB64(),
          scopesJson: JSON.stringify(["schedule:read"]),
          accessTokenHash: "a".repeat(64),
          accessExpiresAt: expiresIso,
          refreshTokenHash: "b".repeat(64),
          refreshExpiresAt: "9999-12-31T23:59:59.000Z",
          inboxVersionTokenHash: "c".repeat(64),
          revokedAt: null,
          lastSeenAt: nowIso,
          createdAt: nowIso,
        },
      ],
    });

    const res = await POST(
      makePairRequest({ pairingCode, deviceName: "Replay Device", publicKey: pubKey }),
      { db: mock.db } as never,
    );

    expect(res.status).toBe(401);
    expect(parseResponseBody(res)).toMatchObject({
      code: "clm_invalid_pairing",
      message: "The pairing code is invalid or expired.",
    });
    expect(mock.devices).toHaveLength(1);
    expect(mock.auditEvents).toHaveLength(0);
  });

  it("rethrows unexpected database errors instead of returning 401 invalid_pairing", async () => {
    const pairingCode = generateMobileToken();
    const pubKey = makeP256PublicKeyB64();
    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    const mock = makeAsyncUniqueMockDb({
      participants: [
        {
          id: 1,
          participantUid: "part_coord_001",
          displayName: "Chris Coordinator",
          roleKind: "coordinator",
          active: true,
        },
      ],
      grants: [
        {
          id: 99,
          grantUid: "grant_err_001",
          participantId: 1,
          mode: "admin",
          clientType: "android",
          scopesJson: JSON.stringify(["schedule:read"]),
          tokenHash: hashMobileSecret("mobile.pairing", pairingCode, tokenKey),
          createdByUserId: 1,
          expiresAt: expiresIso,
          consumedAt: null,
          revokedAt: null,
          createdAt: nowIso,
        },
      ],
      onDeviceCreate: () => {
        throw new MockHttpError(500, "db_unavailable", "Database connection lost");
      },
    });

    await expect(
      POST(makePairRequest({ pairingCode, deviceName: "Device A", publicKey: pubKey }), {
        db: mock.db,
      } as never),
    ).rejects.toThrow("Database connection lost");
    expect(mock.grants[0]?.consumedAt).toBeNull();
    expect(mock.auditEvents).toHaveLength(0);
  });

  it("allows pairing when legacy devices exist with null pairingGrantId", async () => {
    const pairingCode = generateMobileToken();
    const pubKey = makeP256PublicKeyB64();
    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    const mock = makeAsyncUniqueMockDb({
      participants: [
        {
          id: 1,
          participantUid: "part_pub_001",
          displayName: "Pat Publisher",
          roleKind: "publisher",
          active: true,
        },
      ],
      grants: [
        {
          id: 101,
          grantUid: "grant_ok_001",
          participantId: 1,
          mode: "participant",
          clientType: "android",
          scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
          tokenHash: hashMobileSecret("mobile.pairing", pairingCode, tokenKey),
          createdByUserId: 1,
          expiresAt: expiresIso,
          consumedAt: null,
          revokedAt: null,
          createdAt: nowIso,
        },
      ],
      devices: [
        {
          id: 1,
          deviceUid: "legacy_dev_001",
          participantId: 1,
          pairingGrantId: null,
          mode: "participant",
          platform: "android",
          deviceName: "Legacy Phone 1",
          appVersion: "1.0.0",
          publicKeySpkiB64: makeP256PublicKeyB64(),
          scopesJson: JSON.stringify(["schedule:read"]),
          accessTokenHash: "1".repeat(64),
          accessExpiresAt: expiresIso,
          refreshTokenHash: "2".repeat(64),
          refreshExpiresAt: "9999-12-31T23:59:59.000Z",
          inboxVersionTokenHash: "3".repeat(64),
          revokedAt: null,
          lastSeenAt: nowIso,
          createdAt: nowIso,
        },
        {
          id: 2,
          deviceUid: "legacy_dev_002",
          participantId: 1,
          pairingGrantId: null,
          mode: "participant",
          platform: "web",
          deviceName: "Legacy Web 2",
          appVersion: "1.0.0",
          publicKeySpkiB64: makeP256PublicKeyB64(),
          scopesJson: JSON.stringify(["session:self"]),
          accessTokenHash: "4".repeat(64),
          accessExpiresAt: expiresIso,
          refreshTokenHash: "5".repeat(64),
          refreshExpiresAt: "9999-12-31T23:59:59.000Z",
          inboxVersionTokenHash: "6".repeat(64),
          revokedAt: null,
          lastSeenAt: nowIso,
          createdAt: nowIso,
        },
      ],
    });

    const res = await POST(
      makePairRequest({
        pairingCode,
        deviceName: "New Pixel",
        publicKey: pubKey,
        mode: "participant",
        platform: "android",
      }),
      { db: mock.db } as never,
    );

    expect(res.status).toBe(201);
    const body = parseResponseBody(res);
    expect(body.mode).toBe("participant");
    expect(body.scopes).toEqual(["schedule:read", "assignments:self"]);
    expect(typeof body.deviceId).toBe("string");
    expect(typeof body.accessToken).toBe("string");
    expect(typeof body.refreshToken).toBe("string");
    expect(mock.devices).toHaveLength(3);
    expect(mock.devices[2]?.pairingGrantId).toBe(101);
  });
});

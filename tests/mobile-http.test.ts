import { createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import type { Db, RouteResponse } from "spacepress/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MOBILE_NEVER_EXPIRES,
  MOBILE_NEVER_EXPIRES_ISO,
  buildCanonicalRequest,
  generateMobileToken,
  hashMobileSecret,
} from "../sp/lib/mobile-auth";
import {
  MOBILE_SECURITY_HEADERS,
  type MobileAuthRequest,
  type MobileAuthResult,
  requireMobileAuth,
  resolveMobileAuthResult,
} from "../sp/lib/mobile-http";

function readJsonBody(response: RouteResponse): unknown {
  if ("body" in response && typeof response.body === "string") {
    return JSON.parse(response.body);
  }
  throw new Error("Expected RouteResponse with string body");
}

interface TestDeviceFixture {
  deviceRow: {
    id: number;
    deviceUid: string;
    participantId: number;
    mode: string;
    platform: string;
    scopesJson: string;
    publicKeySpkiB64: string;
    accessTokenHash: string;
    accessExpiresAt: string;
    refreshTokenHash: string;
    refreshExpiresAt: string;
    revokedAt: string | null;
    lastSeenAt: string | null;
  };
  participantRow: {
    id: number;
    participantUid: string;
    displayName: string;
    privacyNoticeRevisionAck: number;
    active: boolean;
  };
  accessToken: string;
  refreshToken: string;
  signRequest: (params: {
    method: string;
    routePath: string;
    token: string;
    query?: [string, string][];
    body?: string;
    nonce?: string;
    timestamp?: string;
  }) => MobileAuthRequest;
  db: Db;
  noncesCreated: { deviceUid: string; nonceHash: string; expiresAt: string }[];
  deviceUpdates: { id: number; data: Record<string, unknown> }[];
}

function makeFixture(tokenKey: Buffer, scopes: string[] = ["assignments:self"]): TestDeviceFixture {
  const keyPair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicKeySpkiB64 = keyPair.publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
  const accessToken = generateMobileToken();
  const refreshToken = generateMobileToken();
  const deviceUid = "dev_test_001";

  const deviceRow = {
    id: 42,
    deviceUid,
    participantId: 7,
    mode: "participant",
    platform: "android",
    scopesJson: JSON.stringify(scopes),
    publicKeySpkiB64,
    accessTokenHash: hashMobileSecret("mobile.access", accessToken, tokenKey),
    accessExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    refreshTokenHash: hashMobileSecret("mobile.refresh", refreshToken, tokenKey),
    refreshExpiresAt: MOBILE_NEVER_EXPIRES_ISO,
    revokedAt: null,
    lastSeenAt: null,
  };

  const participantRow = {
    id: 7,
    participantUid: "prt_test_007",
    displayName: "Jane Doe",
    privacyNoticeRevisionAck: 2,
    active: true,
  };

  const noncesCreated: { deviceUid: string; nonceHash: string; expiresAt: string }[] = [];
  const deviceUpdates: { id: number; data: Record<string, unknown> }[] = [];

  const mockDb = {
    system: {
      mobile_devices: {
        list: vi.fn(async ({ where }: { where?: { deviceUid?: string } }) =>
          where?.deviceUid === deviceRow.deviceUid ? [deviceRow] : [],
        ),
        update: vi.fn(async (id: number, data: Record<string, unknown>) => {
          deviceUpdates.push({ id, data });
        }),
      },
      mobile_request_nonces: {
        list: vi.fn(async ({ where }: { where?: { deviceUid?: string; nonceHash?: string } }) =>
          noncesCreated.filter(
            (n) => n.deviceUid === where?.deviceUid && n.nonceHash === where?.nonceHash,
          ),
        ),
        create: vi.fn(async (record: { deviceUid: string; nonceHash: string; expiresAt: string }) => {
          noncesCreated.push(record);
        }),
      },
      participants: {
        get: vi.fn(async (id: number) => (id === participantRow.id ? participantRow : null)),
      },
    },
  } as unknown as Db;

  const signRequest: TestDeviceFixture["signRequest"] = ({
    method,
    routePath,
    token,
    query = [],
    body = "",
    nonce = randomBytes(16).toString("hex"),
    timestamp = String(Math.floor(Date.now() / 1000)),
  }) => {
    const queryRecord: Record<string, string> = {};
    for (const [k, v] of query) {
      if (k !== "") {
        queryRecord[k] = v;
      }
    }
    const canonical = buildCanonicalRequest({
      method,
      route: routePath,
      query: queryRecord,
      body,
      timestamp,
      nonce,
      token,
    });
    const signer = createSign("sha256");
    signer.update(canonical, "utf8");
    const signature = signer.sign(keyPair.privateKey).toString("base64url");

    return {
      headers: {
        authorization: `Bearer ${token}`,
        "x-clm-device-id": deviceUid,
        "x-clm-timestamp": timestamp,
        "x-clm-nonce": nonce,
        "x-clm-signature": signature,
      },
      query: { entries: () => query },
      body,
    };
  };

  return {
    deviceRow,
    participantRow,
    accessToken,
    refreshToken,
    signRequest,
    db: mockDb,
    noncesCreated,
    deviceUpdates,
  };
}

describe("requireMobileAuth", () => {
  const prevDataKey = process.env.CLM_DATA_KEY;
  const prevTokenKey = process.env.CLM_TOKEN_KEY;
  let tokenKey: Buffer;

  beforeEach(() => {
    const dataKey = randomBytes(32);
    tokenKey = randomBytes(32);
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

  it("returns ok with authenticated device on valid signed request", async () => {
    const fixture = makeFixture(tokenKey, ["assignments:self", "schedule:read"]);
    const request = fixture.signRequest({
      method: "GET",
      routePath: "/clm-mobile/v1/assignments",
      token: fixture.accessToken,
      query: [["from", "2026-12-01"]],
    });

    const result = await requireMobileAuth(request, fixture.db, {
      method: "GET",
      routePath: "/clm-mobile/v1/assignments",
      requiredScopes: ["assignments:self"],
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.device.deviceRowId).toBe(42);
      expect(result.device.deviceUid).toBe("dev_test_001");
      expect(result.device.participantUid).toBe("prt_test_007");
      expect(result.device.participantDisplayName).toBe("Jane Doe");
      expect(result.device.scopes).toEqual(["assignments:self", "schedule:read"]);
      expect(result.device.refreshExpiresAt).toBe(MOBILE_NEVER_EXPIRES);
    }
    expect(fixture.noncesCreated).toHaveLength(1);
    expect(fixture.deviceUpdates).toHaveLength(1);
  });

  it("returns 403 clm_mobile_scope_denied when device lacks required scopes", async () => {
    const fixture = makeFixture(tokenKey, ["assignments:self"]);
    const request = fixture.signRequest({
      method: "PUT",
      routePath: "/clm-mobile/v1/assignment-slots",
      token: fixture.accessToken,
      body: '{"meetingPartId":"p1"}',
    });

    const result = await requireMobileAuth(request, fixture.db, {
      method: "PUT",
      routePath: "/clm-mobile/v1/assignment-slots",
      requiredScopes: ["schedule:swap"],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(403);
      expect(result.response.headers).toEqual(MOBILE_SECURITY_HEADERS);
      expect(readJsonBody(result.response)).toEqual({
        code: "clm_mobile_scope_denied",
        message: "This device does not have permission for this action.",
        data: { status: 403 },
      });
    }
  });

  it("authenticates refresh tokens when isRefresh is true and requiredScopes is omitted", async () => {
    const fixture = makeFixture(tokenKey, []);
    const refreshReq = fixture.signRequest({
      method: "POST",
      routePath: "/clm-mobile/v1/token/refresh",
      token: fixture.refreshToken,
    });

    const refreshResult = await requireMobileAuth(refreshReq, fixture.db, {
      method: "POST",
      routePath: "/clm-mobile/v1/token/refresh",
      isRefresh: true,
    });

    expect(refreshResult.ok).toBe(true);
    if (refreshResult.ok) {
      expect(refreshResult.device.deviceUid).toBe("dev_test_001");
    }

    const accessOnRefreshReq = fixture.signRequest({
      method: "POST",
      routePath: "/clm-mobile/v1/token/refresh",
      token: fixture.accessToken,
    });
    const rejected = await requireMobileAuth(accessOnRefreshReq, fixture.db, {
      method: "POST",
      routePath: "/clm-mobile/v1/token/refresh",
      isRefresh: true,
    });

    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.response.status).toBe(401);
      expect(rejected.response.headers).toEqual(MOBILE_SECURITY_HEADERS);
      expect(readJsonBody(rejected.response)).toEqual({
        code: "clm_mobile_auth_failed",
        message: "Mobile authentication failed.",
        data: { status: 401 },
      });
    }
  });

  it("returns 401 response on missing auth headers and on the 401 fallback path", async () => {
    const fixture = makeFixture(tokenKey);
    const missingAuthResult = await requireMobileAuth(
      {
        headers: {},
        query: { entries: () => [] },
        body: "",
      },
      fixture.db,
      {
        method: "GET",
        routePath: "/clm-mobile/v1/me",
      },
    );

    expect(missingAuthResult.ok).toBe(false);
    if (!missingAuthResult.ok) {
      expect(missingAuthResult.response.status).toBe(401);
      expect(missingAuthResult.response.headers).toEqual(MOBILE_SECURITY_HEADERS);
      expect(readJsonBody(missingAuthResult.response)).toEqual({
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
      expect(readJsonBody(nullErrorFallback.response)).toEqual({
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
      expect(readJsonBody(nullDeviceFallback.response)).toEqual({
        code: "clm_mobile_auth_failed",
        message: "Unauthorized",
        data: { status: 401 },
      });
    }
  });
});

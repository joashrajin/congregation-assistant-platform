import { createHmac, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import type { Db, RouteRequest } from "spacepress/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PUT as putAssignmentSlots } from "../sp/app/clm-mobile/v1/assignment-slots/route";
import { GET as getDevices } from "../sp/app/clm-mobile/v1/devices/route";
import { GET as getPartCandidates } from "../sp/app/clm-mobile/v1/parts/[id]/candidates/route";
import {
  MOBILE_TOKEN_PATTERN,
  buildCanonicalRequest,
  canonicalJsonEncode,
  computeInboxVersion,
  computeSameWeekConflictToken,
  defaultPlanForParticipant,
  deriveInboxVersionToken,
  formatMobileDateTime,
  generateMobileToken,
  hashInboxVersionToken,
  hashMobileSecret,
  parseScopesJson,
  roleLabelForRole,
  sha256Hex,
  validateCanonicalP256PublicKey,
  verifyMobileSignature,
} from "../sp/lib/mobile-auth";
import { authenticateMobileRequest } from "../sp/lib/mobile-http";

function makeP256KeyPair() {
  return generateKeyPairSync("ec", { namedCurve: "prime256v1" });
}

describe("mobile-auth protocol helpers", () => {
  it("encodes canonical JSON with sorted keys and standard escaping", () => {
    expect(canonicalJsonEncode({})).toBe("{}");
    expect(
      canonicalJsonEncode({
        z: true,
        a: 'hi\n"there"',
        b: [1, null, false],
      }),
    ).toBe('{"a":"hi\\n\\"there\\"","b":[1,null,false],"z":true}');
  });

  it("builds exact 8-line CLM-MOBILE-V1 canonical request string", () => {
    const body = '{"revision":3}';
    const token = "example-access-token";
    const canonical = buildCanonicalRequest({
      method: "post",
      route: "/clm-mobile/v1/privacy-notice/acknowledgement",
      query: { to: "2030-01-31", from: "2030-01-01" },
      body,
      timestamp: "1700000000",
      nonce: "nonce_value_1234567890",
      token,
    });
    const lines = canonical.split("\n");
    expect(lines).toHaveLength(8);
    expect(lines[0]).toBe("CLM-MOBILE-V1");
    expect(lines[1]).toBe("POST");
    expect(lines[2]).toBe("/clm-mobile/v1/privacy-notice/acknowledgement");
    expect(lines[3]).toBe('{"from":"2030-01-01","to":"2030-01-31"}');
    expect(lines[4]).toBe(sha256Hex(body));
    expect(lines[5]).toBe("1700000000");
    expect(lines[6]).toBe("nonce_value_1234567890");
    expect(lines[7]).toBe(sha256Hex(token));
  });

  it("accepts canonical P-256 SPKI keys and rejects trailing bytes or other curves", () => {
    const p256 = makeP256KeyPair();
    const der = p256.publicKey.export({ format: "der", type: "spki" });
    const b64 = der.toString("base64");
    expect(validateCanonicalP256PublicKey(b64)).toBe(b64);

    const withTrailing = Buffer.concat([der, Buffer.from([0x00])]).toString("base64");
    expect(validateCanonicalP256PublicKey(withTrailing)).toBeNull();

    const p384 = generateKeyPairSync("ec", { namedCurve: "secp384r1" });
    expect(
      validateCanonicalP256PublicKey(
        p384.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
      ),
    ).toBeNull();

    const ed = generateKeyPairSync("ed25519");
    expect(
      validateCanonicalP256PublicKey(
        ed.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
      ),
    ).toBeNull();
  });

  it("verifies ECDSA-SHA256 signatures and rejects modified payloads", () => {
    const p256 = makeP256KeyPair();
    const pubB64 = p256.publicKey.export({ format: "der", type: "spki" }).toString("base64");
    const canonical = buildCanonicalRequest({
      method: "GET",
      route: "/clm-mobile/v1/me",
      query: {},
      body: "",
      timestamp: "1700000000",
      nonce: "1234567890abcdef",
      token: "tok-abc",
    });

    const signer = createSign("sha256");
    signer.update(canonical, "utf8");
    const sigB64Url = signer.sign(p256.privateKey).toString("base64url");

    expect(verifyMobileSignature(pubB64, canonical, sigB64Url)).toBe(true);
    expect(verifyMobileSignature(pubB64, `${canonical}x`, sigB64Url)).toBe(false);
    expect(verifyMobileSignature(pubB64, canonical, sigB64Url.slice(0, -1))).toBe(false);
  });

  it("generates 43-char tokens matching Android PairingPayloadParser regex", () => {
    for (let i = 0; i < 5; i += 1) {
      expect(generateMobileToken()).toMatch(MOBILE_TOKEN_PATTERN);
    }
  });

  it("separates HMAC secrets with NUL matching legacy WP Crypto::token_hash", () => {
    const key = randomBytes(32);
    const raw = generateMobileToken();
    const a = hashMobileSecret("mobile.access", raw, key);
    const expectedWp = createHmac("sha256", key)
      .update(`mobile.access\0${raw}`, "utf8")
      .digest("hex");
    expect(a).toBe(expectedWp);

    const r = hashMobileSecret("mobile.refresh", raw, key);
    expect(a).not.toBe(r);

    const vt = deriveInboxVersionToken("dev-123", key);
    expect(vt).toMatch(/^[0-9a-f]{64}$/);
    expect(deriveInboxVersionToken("dev-123", key)).toBe(vt);
    expect(hashInboxVersionToken(vt, key)).toBe(
      createHmac("sha256", key).update(`mobile.inbox-check\0${vt}`, "utf8").digest("hex"),
    );

    const c1 = computeSameWeekConflictToken("w1", "p1", "u1", "rv1", key);
    const c2 = computeSameWeekConflictToken("w1", "p1", "u1", "rv2", key);
    expect(c1).toMatch(/^[0-9a-f]{64}$/);
    expect(c1).not.toBe(c2);

    const v1 = computeInboxVersion([{ notificationUid: "n1", readAt: null }]);
    const v2 = computeInboxVersion([{ notificationUid: "n1", readAt: "2026-12-25T10:00:00.000Z" }]);
    expect(v1).toHaveLength(32);
    expect(v1).not.toBe(v2);
  });

  it("formats UTC datetimes, role labels, and scopes matching existing fixtures", () => {
    expect(formatMobileDateTime(new Date("2026-11-15T12:15:00.000Z"))).toBe("2026-11-15 12:15:00");
    expect(roleLabelForRole("chairman")).toBe("Chairman");
    expect(roleLabelForRole("assistant")).toBe("Assistant");
    expect(roleLabelForRole("assignee")).toBe("Assigned");
    expect(defaultPlanForParticipant("publisher", "android")).toEqual({
      mode: "participant",
      scopes: ["schedule:read", "assignments:self"],
    });
    expect(defaultPlanForParticipant("publisher", "web")).toEqual({
      mode: "participant",
      scopes: ["session:self", "assignments:self"],
    });
    const coord = defaultPlanForParticipant("coordinator", "android");
    expect(coord.mode).toBe("admin");
    expect(coord.scopes).toContain("public-talks:candidates");
    expect(coord.scopes).toContain("schedule:swap");
  });

  it("parses scopes JSON arrays while dropping empty strings, non-strings, and invalid JSON", () => {
    expect(parseScopesJson('["schedule:read", "", "assignments:self", 123, null, true]')).toEqual([
      "schedule:read",
      "assignments:self",
    ]);
    expect(parseScopesJson("[]")).toEqual([]);
    expect(parseScopesJson("{bad-json")).toEqual([]);
    expect(parseScopesJson('{"scope":"schedule:read"}')).toEqual([]);
    expect(parseScopesJson("null")).toEqual([]);
  });
});

interface MockTableRow {
  id: number;
  [key: string]: unknown;
}

function makeMockTable(initialRows: MockTableRow[] = []) {
  const rows: MockTableRow[] = initialRows.map((r) => ({ ...r }));
  let nextId = rows.reduce((max, r) => Math.max(max, r.id), 0) + 1;
  return {
    rows,
    async list(opts?: { where?: Record<string, unknown>; limit?: number }) {
      const where = opts?.where ?? {};
      const filtered = rows.filter((row) => Object.entries(where).every(([k, v]) => row[k] === v));
      return opts?.limit !== undefined ? filtered.slice(0, opts.limit) : filtered;
    },
    async get(id: number) {
      return rows.find((r) => r.id === id) ?? null;
    },
    async create(data: Record<string, unknown>) {
      const row: MockTableRow = { id: nextId++, ...data };
      rows.push(row);
      return row;
    },
    async update(id: number, data: Record<string, unknown>) {
      const row = rows.find((r) => r.id === id);
      if (!row) return null;
      Object.assign(row, data);
      return row;
    },
  };
}

function makeMockDb(seed?: {
  participants?: MockTableRow[];
  mobile_devices?: MockTableRow[];
  meeting_weeks?: MockTableRow[];
  meeting_parts?: MockTableRow[];
}) {
  const tables = {
    participants: makeMockTable(seed?.participants),
    mobile_devices: makeMockTable(seed?.mobile_devices),
    mobile_request_nonces: makeMockTable(),
    meeting_weeks: makeMockTable(seed?.meeting_weeks),
    meeting_parts: makeMockTable(seed?.meeting_parts),
    mobile_notifications: makeMockTable(),
    audit_events: makeMockTable(),
    workspace_settings: makeMockTable(),
  };
  return {
    db: { system: tables } as unknown as Db,
    tables,
  };
}

function buildSignedMobileRequest(params: {
  method: string;
  routePath: string;
  deviceUid: string;
  query?: Record<string, string>;
  body?: string;
  token: string;
  privateKey: ReturnType<typeof makeP256KeyPair>["privateKey"];
  routeParams?: Record<string, string>;
}): RouteRequest {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString("hex");
  const body = params.body ?? "";
  const queryEntries = Object.entries(params.query ?? {});
  const queryRecord = Object.fromEntries(queryEntries);
  const canonical = buildCanonicalRequest({
    method: params.method,
    route: params.routePath,
    query: queryRecord,
    body,
    timestamp,
    nonce,
    token: params.token,
  });
  const signer = createSign("sha256");
  signer.update(canonical, "utf8");
  const signature = signer.sign(params.privateKey).toString("base64url");

  return {
    method: params.method,
    headers: {
      authorization: `Bearer ${params.token}`,
      "x-clm-device-id": params.deviceUid,
      "x-clm-timestamp": timestamp,
      "x-clm-nonce": nonce,
      "x-clm-signature": signature,
    },
    query: {
      entries: () => queryEntries,
      get: (key: string) => queryRecord[key] ?? null,
    },
    params: params.routeParams ?? {},
    body,
  } as unknown as RouteRequest;
}

describe("mobile device role limits defense-in-depth", () => {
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

  it("caps stored admin mode and strips disallowed scopes at runtime for non-admin participants", async () => {
    const keyPair = makeP256KeyPair();
    const pubB64 = keyPair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
    const accessToken = generateMobileToken();
    const refreshToken = generateMobileToken();
    const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    const { db } = makeMockDb({
      participants: [
        {
          id: 1,
          participantUid: "part_pub_0001",
          displayName: "Pat Publisher",
          roleKind: "publisher",
          active: true,
          privacyNoticeRevisionAck: 1,
        },
      ],
      mobile_devices: [
        {
          id: 10,
          deviceUid: "dev_pub_esc_01",
          participantId: 1,
          mode: "admin",
          platform: "android",
          deviceName: "Pixel 8",
          appVersion: "1.0.0",
          publicKeySpkiB64: pubB64,
          scopesJson: JSON.stringify(["schedule:read", "schedule:candidates", "schedule:swap"]),
          accessTokenHash: hashMobileSecret("mobile.access", accessToken, tokenKey),
          accessExpiresAt: futureIso,
          refreshTokenHash: hashMobileSecret("mobile.refresh", refreshToken, tokenKey),
          refreshExpiresAt: "9999-12-31T23:59:59.000Z",
          revokedAt: null,
          lastSeenAt: null,
        },
      ],
      meeting_weeks: [
        {
          id: 100,
          weekUid: "week_2027_01_04",
          meetingDate: "2027-01-07",
          weekendDate: "2027-01-10",
          cancelled: false,
          archived: false,
          rowVersion: "rv_initial_0001",
        },
      ],
      meeting_parts: [
        {
          id: 200,
          partUid: "mpart_open_01",
          weekId: 100,
          section: "treasures",
          title: "Opening Comments",
          partType: "openingComments",
          requiresAssistant: false,
          assignedParticipantId: null,
          assistantParticipantId: null,
        },
      ],
    });

    const authReq = buildSignedMobileRequest({
      method: "GET",
      routePath: "/clm-mobile/v1/me",
      deviceUid: "dev_pub_esc_01",
      token: accessToken,
      privateKey: keyPair.privateKey,
    });
    const authRes = await authenticateMobileRequest({
      method: "GET",
      routePath: "/clm-mobile/v1/me",
      headers: authReq.headers,
      query: authReq.query,
      body: authReq.body,
      db,
      requiredScopes: ["schedule:read"],
    });
    expect(authRes.ok).toBe(true);
    expect(authRes.device?.mode).toBe("participant");
    expect(authRes.device?.scopes).toEqual(["schedule:read"]);

    const devicesReq = buildSignedMobileRequest({
      method: "GET",
      routePath: "/clm-mobile/v1/devices",
      deviceUid: "dev_pub_esc_01",
      token: accessToken,
      privateKey: keyPair.privateKey,
    });
    const devicesRes = await getDevices(devicesReq, { db } as never);
    expect(devicesRes.status).toBe(403);

    const swapReq = buildSignedMobileRequest({
      method: "PUT",
      routePath: "/clm-mobile/v1/assignment-slots",
      deviceUid: "dev_pub_esc_01",
      body: JSON.stringify({
        meetingPartId: "mpart_open_01",
        role: "assignee",
        participantId: "part_pub_0001",
      }),
      token: accessToken,
      privateKey: keyPair.privateKey,
    });
    const swapRes = await putAssignmentSlots(swapReq, { db } as never);
    expect(swapRes.status).toBe(403);

    const candReq = buildSignedMobileRequest({
      method: "GET",
      routePath: "/clm-mobile/v1/parts/mpart_open_01/candidates",
      deviceUid: "dev_pub_esc_01",
      routeParams: { id: "mpart_open_01" },
      token: accessToken,
      privateKey: keyPair.privateKey,
    });
    const candRes = await getPartCandidates(candReq, { db } as never);
    expect(candRes.status).toBe(403);
  });

  it("requires admin mode on assignment-slots and candidates routes while allowing coordinator and secretary admins", async () => {
    const coordKeys = makeP256KeyPair();
    const coordPartModeKeys = makeP256KeyPair();
    const secKeys = makeP256KeyPair();
    const coordToken = generateMobileToken();
    const coordPartModeToken = generateMobileToken();
    const secToken = generateMobileToken();
    const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    const { db } = makeMockDb({
      participants: [
        {
          id: 1,
          participantUid: "part_coord_01",
          displayName: "Chris Coordinator",
          roleKind: "coordinator",
          active: true,
          privacyNoticeRevisionAck: 1,
        },
        {
          id: 2,
          participantUid: "part_sec_01",
          displayName: "Sam Secretary",
          roleKind: "secretary",
          active: true,
          privacyNoticeRevisionAck: 1,
        },
      ],
      mobile_devices: [
        {
          id: 11,
          deviceUid: "dev_coord_adm_01",
          participantId: 1,
          mode: "admin",
          platform: "android",
          deviceName: "Pixel 8",
          appVersion: "1.0.0",
          publicKeySpkiB64: coordKeys.publicKey
            .export({ format: "der", type: "spki" })
            .toString("base64"),
          scopesJson: JSON.stringify(defaultPlanForParticipant("coordinator", "android").scopes),
          accessTokenHash: hashMobileSecret("mobile.access", coordToken, tokenKey),
          accessExpiresAt: futureIso,
          refreshTokenHash: "a".repeat(64),
          refreshExpiresAt: "9999-12-31T23:59:59.000Z",
          revokedAt: null,
          lastSeenAt: null,
        },
        {
          id: 12,
          deviceUid: "dev_coord_part_01",
          participantId: 1,
          mode: "participant",
          platform: "android",
          deviceName: "Pixel 7",
          appVersion: "1.0.0",
          publicKeySpkiB64: coordPartModeKeys.publicKey
            .export({ format: "der", type: "spki" })
            .toString("base64"),
          scopesJson: JSON.stringify(["schedule:read", "schedule:candidates", "schedule:swap"]),
          accessTokenHash: hashMobileSecret("mobile.access", coordPartModeToken, tokenKey),
          accessExpiresAt: futureIso,
          refreshTokenHash: "b".repeat(64),
          refreshExpiresAt: "9999-12-31T23:59:59.000Z",
          revokedAt: null,
          lastSeenAt: null,
        },
        {
          id: 13,
          deviceUid: "dev_sec_adm_01",
          participantId: 2,
          mode: "admin",
          platform: "android",
          deviceName: "Galaxy S24",
          appVersion: "1.0.0",
          publicKeySpkiB64: secKeys.publicKey
            .export({ format: "der", type: "spki" })
            .toString("base64"),
          scopesJson: JSON.stringify([
            "schedule:read",
            "schedule:candidates",
            "schedule:swap",
            "public-talks:swap",
          ]),
          accessTokenHash: hashMobileSecret("mobile.access", secToken, tokenKey),
          accessExpiresAt: futureIso,
          refreshTokenHash: "c".repeat(64),
          refreshExpiresAt: "9999-12-31T23:59:59.000Z",
          revokedAt: null,
          lastSeenAt: null,
        },
      ],
      meeting_weeks: [
        {
          id: 100,
          weekUid: "week_2027_01_04",
          meetingDate: "2027-01-07",
          weekendDate: "2027-01-10",
          cancelled: false,
          archived: false,
          rowVersion: "rv_initial_0001",
        },
      ],
      meeting_parts: [
        {
          id: 200,
          partUid: "mpart_open_01",
          weekId: 100,
          section: "treasures",
          title: "Opening Comments",
          partType: "openingComments",
          requiresAssistant: false,
          assignedParticipantId: null,
          assistantParticipantId: null,
        },
      ],
    });

    const partModeSwapReq = buildSignedMobileRequest({
      method: "PUT",
      routePath: "/clm-mobile/v1/assignment-slots",
      deviceUid: "dev_coord_part_01",
      body: JSON.stringify({
        meetingPartId: "mpart_open_01",
        role: "assignee",
        participantId: "part_coord_01",
      }),
      token: coordPartModeToken,
      privateKey: coordPartModeKeys.privateKey,
    });
    const partModeSwapRes = await putAssignmentSlots(partModeSwapReq, { db } as never);
    expect(partModeSwapRes.status).toBe(403);
    expect("body" in partModeSwapRes ? partModeSwapRes.body : "").toContain("clm_forbidden");

    const partModeCandReq = buildSignedMobileRequest({
      method: "GET",
      routePath: "/clm-mobile/v1/parts/mpart_open_01/candidates",
      deviceUid: "dev_coord_part_01",
      routeParams: { id: "mpart_open_01" },
      token: coordPartModeToken,
      privateKey: coordPartModeKeys.privateKey,
    });
    const partModeCandRes = await getPartCandidates(partModeCandReq, { db } as never);
    expect(partModeCandRes.status).toBe(403);
    expect("body" in partModeCandRes ? partModeCandRes.body : "").toContain("clm_forbidden");

    const secAuthReq = buildSignedMobileRequest({
      method: "GET",
      routePath: "/clm-mobile/v1/me",
      deviceUid: "dev_sec_adm_01",
      token: secToken,
      privateKey: secKeys.privateKey,
    });
    const secAuth = await authenticateMobileRequest({
      method: "GET",
      routePath: "/clm-mobile/v1/me",
      headers: secAuthReq.headers,
      query: secAuthReq.query,
      body: secAuthReq.body,
      db,
      requiredScopes: ["schedule:swap"],
    });
    expect(secAuth.ok).toBe(true);
    expect(secAuth.device?.mode).toBe("admin");
    expect(secAuth.device?.scopes).not.toContain("public-talks:swap");

    const coordCandReq = buildSignedMobileRequest({
      method: "GET",
      routePath: "/clm-mobile/v1/parts/mpart_open_01/candidates",
      deviceUid: "dev_coord_adm_01",
      routeParams: { id: "mpart_open_01" },
      token: coordToken,
      privateKey: coordKeys.privateKey,
    });
    const coordCandRes = await getPartCandidates(coordCandReq, { db } as never);
    expect(coordCandRes.status).toBe(200);

    const coordSwapReq = buildSignedMobileRequest({
      method: "PUT",
      routePath: "/clm-mobile/v1/assignment-slots",
      deviceUid: "dev_coord_adm_01",
      body: JSON.stringify({
        meetingPartId: "mpart_open_01",
        role: "assignee",
        participantId: "part_sec_01",
      }),
      token: coordToken,
      privateKey: coordKeys.privateKey,
    });
    const coordSwapRes = await putAssignmentSlots(coordSwapReq, { db } as never);
    expect(coordSwapRes.status).toBe(200);
  });
});

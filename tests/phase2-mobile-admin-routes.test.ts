import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCanonicalRequest, hashMobileSecret } from "../sp/lib/mobile-auth";
import { POST as postHallRota } from "../sp/app/clm-mobile/v1/hall-rota/route";
import { GET as getMobileParticipants } from "../sp/app/clm-mobile/v1/mobile/participants/route";
import { GET as getMobileDevices } from "../sp/app/clm-mobile/v1/mobile/devices/route";
import { DELETE as deleteMobileDevice } from "../sp/app/clm-mobile/v1/mobile/devices/[id]/route";
import { GET as getLegacyDevices } from "../sp/app/clm-mobile/v1/devices/route";
import { POST as postLegacyRevoke } from "../sp/app/clm-mobile/v1/devices/[id]/revoke/route";
import { POST as postClearDisconnected } from "../sp/app/clm-mobile/v1/mobile/devices/clear-disconnected/route";
import { GET as getPairingPeople } from "../sp/app/clm-mobile/v1/mobile/pairing-people/route";
import { GET as getPairingTargets } from "../sp/app/clm-mobile/v1/mobile/pairing-targets/route";
import {
  GET as getMobilePairings,
  POST as postMobilePairing,
} from "../sp/app/clm-mobile/v1/mobile/pairings/route";
import { DELETE as deleteMobilePairing } from "../sp/app/clm-mobile/v1/mobile/pairings/[id]/route";
import {
  GET as getMobileConnectLinks,
  POST as postMobileConnectLink,
} from "../sp/app/clm-mobile/v1/mobile/connect-links/route";
import { DELETE as deleteMobileConnectLink } from "../sp/app/clm-mobile/v1/mobile/connect-links/[id]/route";
import {
  GET as getDeviceConnectLinks,
  POST as postDeviceConnectLink,
} from "../sp/app/clm-mobile/v1/connect-links/route";
import { POST as postDeviceRevokeConnectLink } from "../sp/app/clm-mobile/v1/connect-links/[id]/revoke/route";
import { POST as postPair } from "../sp/app/clm-mobile/v1/pair/route";

type Row = Record<string, unknown> & { id: number };

interface ListOpts {
  where?: Record<string, unknown>;
  orderBy?: Record<string, "asc" | "desc">;
  limit?: number;
  columns?: Record<string, boolean>;
}

function readJson(res: unknown): Record<string, unknown> {
  return JSON.parse((res as { body: string }).body) as Record<string, unknown>;
}

function readJsonAny(res: unknown): unknown {
  return JSON.parse((res as { body: string }).body) as unknown;
}

function createMockDb(seed?: Partial<Record<string, Row[]>>) {
  const tables: Record<string, Row[]> = {
    workspace_settings: [...(seed?.workspace_settings ?? [])],
    participants: [...(seed?.participants ?? [])],
    mobile_pairing_grants: [...(seed?.mobile_pairing_grants ?? [])],
    mobile_devices: [...(seed?.mobile_devices ?? [])],
    mobile_request_nonces: [...(seed?.mobile_request_nonces ?? [])],
    audit_events: [...(seed?.audit_events ?? [])],
    push_subscriptions: [...(seed?.push_subscriptions ?? [])],
    hall_bridge_peers: [...(seed?.hall_bridge_peers ?? [])],
    hall_bridge_duties: [...(seed?.hall_bridge_duties ?? [])],
    hall_rota_links: [...(seed?.hall_rota_links ?? [])],
  };
  let nextId = 5000;

  function matchesWhere(r: Row, where?: Record<string, unknown>): boolean {
    if (!where) return true;
    return Object.entries(where).every(([k, v]) => {
      if (v !== null && typeof v === "object" && !Array.isArray(v)) {
        const ops = v as Record<string, unknown>;
        if ("isNull" in ops) {
          const isMissing = r[k] === null || r[k] === undefined;
          if (ops.isNull === true && !isMissing) return false;
          if (ops.isNull === false && isMissing) return false;
        }
        if ("in" in ops && Array.isArray(ops.in)) {
          if (!ops.in.includes(r[k])) return false;
        }
        const val = String(r[k] ?? "");
        if ("gte" in ops && typeof ops.gte === "string" && val < ops.gte) return false;
        if ("lte" in ops && typeof ops.lte === "string" && val > ops.lte) return false;
        if ("lt" in ops && typeof ops.lt === "string" && !(val < ops.lt)) return false;
        return true;
      }
      return r[k] === v;
    });
  }

  function projectRow(r: Row, columns?: Record<string, boolean>): Row {
    if (!columns) return r;
    const selectedKeys = Object.entries(columns)
      .filter(([, include]) => include)
      .map(([key]) => key);
    const projected: Record<string, unknown> = {};
    for (const key of selectedKeys) {
      if (key in r) {
        projected[key] = r[key];
      }
    }
    return projected as Row;
  }

  function makeTable(name: string) {
    return {
      list: async (opts?: ListOpts) => {
        let rows = (tables[name] ?? []).filter((r) => matchesWhere(r, opts?.where));
        if (opts?.orderBy) {
          const entries = Object.entries(opts.orderBy);
          rows = [...rows].sort((a, b) => {
            for (const [field, dir] of entries) {
              const av = String(a[field] ?? "");
              const bv = String(b[field] ?? "");
              if (av < bv) return dir === "desc" ? 1 : -1;
              if (av > bv) return dir === "desc" ? -1 : 1;
            }
            return 0;
          });
        }
        const sliced = rows.slice(0, opts?.limit ?? rows.length);
        if (opts?.columns) {
          return sliced.map((r) => projectRow(r, opts.columns));
        }
        return sliced;
      },
      count: async (opts?: { where?: Record<string, unknown> }) =>
        (tables[name] ?? []).filter((r) => matchesWhere(r, opts?.where)).length,
      get: async (id: number, opts?: { columns?: Record<string, boolean> }) => {
        const found = (tables[name] ?? []).find((r) => r.id === id) ?? null;
        if (!found) return null;
        return projectRow(found, opts?.columns);
      },
      create: async (data: Record<string, unknown>) => {
        const row: Row = { id: ++nextId, ...data };
        if (!tables[name]) tables[name] = [];
        tables[name].push(row);
        return row;
      },
      update: async (id: number, patch: Record<string, unknown>) => {
        const list = tables[name] ?? [];
        const idx = list.findIndex((r) => r.id === id);
        if (idx < 0) throw new Error(`Missing row ${name}#${id}`);
        const updated = { ...list[idx], ...patch } as Row;
        list[idx] = updated;
        return updated;
      },
      purge: async (id: number) => {
        const list = tables[name] ?? [];
        const idx = list.findIndex((r) => r.id === id);
        if (idx >= 0) list.splice(idx, 1);
      },
    };
  }

  const system: Record<string, ReturnType<typeof makeTable>> = {};
  for (const key of Object.keys(tables)) {
    system[key] = makeTable(key);
  }
  return { tables, db: { system } };
}

function makeKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spkiB64 = Buffer.from(publicKey.export({ format: "der", type: "spki" })).toString("base64") as string;
  return { publicKey, privateKey, spkiB64 };
}

function makeQuery(params?: Record<string, string>) {
  const map = params ?? {};
  return {
    get: (name: string) => (Object.hasOwn(map, name) ? map[name] ?? null : null),
    getAll: (name: string) => (Object.hasOwn(map, name) ? [map[name] ?? ""] : []),
    has: (name: string) => Object.hasOwn(map, name),
    entries: (): [string, string][] => Object.entries(map),
  };
}

function makeSignedRequest(params: {
  method: string;
  routePath: string;
  body?: string;
  query?: Record<string, string>;
  routeParams?: Record<string, string>;
  deviceUid: string;
  accessToken: string;
  privateKey: KeyObject;
}) {
  const body = params.body ?? "";
  const queryMap = params.query ?? {};
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString("base64url") as string;
  const canonical = buildCanonicalRequest({
    method: params.method,
    route: params.routePath,
    query: queryMap,
    body,
    timestamp,
    nonce,
    token: params.accessToken,
  });
  const signer = createSign("sha256");
  signer.update(canonical, "utf8");
  const signature = signer.sign(params.privateKey).toString("base64url") as string;

  return {
    method: params.method,
    url: `https://example.test${params.routePath}`,
    path: params.routePath,
    params: params.routeParams ?? {},
    query: makeQuery(queryMap),
    headers: {
      authorization: `Bearer ${params.accessToken}`,
      "x-clm-device-id": params.deviceUid,
      "x-clm-timestamp": timestamp,
      "x-clm-nonce": nonce,
      "x-clm-signature": signature,
    },
    body,
  };
}

function makeUnsignedRequest(method: string, routePath: string, body: string) {
  return {
    method,
    url: `https://example.test${routePath}`,
    path: routePath,
    params: {},
    query: makeQuery(),
    headers: {},
    body,
  };
}

function assertNoSecretsLeak(payloadText: string) {
  expect(payloadText).not.toContain("tokenHash");
  expect(payloadText).not.toContain("accessTokenHash");
  expect(payloadText).not.toContain("refreshTokenHash");
  expect(payloadText).not.toContain("inboxVersionTokenHash");
  expect(payloadText).not.toContain("publicKeySpkiB64");
  expect(payloadText).not.toContain("secretEncrypted");
}

describe("Phase 2 mobile admin/pairing parity routes and /hall-rota", () => {
  const origDataKey = process.env.CLM_DATA_KEY;
  const origTokenKey = process.env.CLM_TOKEN_KEY;
  let tokenKeyBuf: Buffer;

  let coordKey: ReturnType<typeof makeKeyPair>;
  let secKey: ReturnType<typeof makeKeyPair>;
  let secWebKey: ReturnType<typeof makeKeyPair>;
  let pubKey: ReturnType<typeof makeKeyPair>;

  let coordToken: string;
  let secToken: string;
  let secWebToken: string;
  let pubToken: string;

  beforeEach(() => {
    const dataKeyBuf = randomBytes(32);
    tokenKeyBuf = randomBytes(32);
    process.env.CLM_DATA_KEY = dataKeyBuf.toString("hex") as string;
    process.env.CLM_TOKEN_KEY = tokenKeyBuf.toString("hex") as string;

    coordKey = makeKeyPair();
    secKey = makeKeyPair();
    secWebKey = makeKeyPair();
    pubKey = makeKeyPair();

    coordToken = randomBytes(32).toString("base64url") as string;
    secToken = randomBytes(32).toString("base64url") as string;
    secWebToken = randomBytes(32).toString("base64url") as string;
    pubToken = randomBytes(32).toString("base64url") as string;
  });

  afterEach(() => {
    process.env.CLM_DATA_KEY = origDataKey;
    process.env.CLM_TOKEN_KEY = origTokenKey;
  });

  function seedBase(extra?: Partial<Record<string, Row[]>>) {
    const nowIso = new Date().toISOString();
    const futureAccessIso = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const neverRefreshIso = "9999-12-31T23:59:59.000Z";

    const coordScopes = [
      "schedule:read",
      "assignments:self",
      "schedule:candidates",
      "schedule:swap",
      "service-schedule:candidates",
      "service-schedule:swap",
      "public-talks:candidates",
      "public-talks:swap",
      "support-roster:candidates",
      "support-roster:swap",
      "field-service:read",
      "field-service:write",
      "attendance:read",
      "attendance:write",
      "participants:read",
      "participants:write",
    ];
    const secScopes = [
      "schedule:read",
      "assignments:self",
      "schedule:candidates",
      "schedule:swap",
      "service-schedule:candidates",
      "service-schedule:swap",
      "field-service:read",
      "field-service:write",
      "attendance:read",
      "attendance:write",
      "participants:read",
      "participants:write",
    ];
    const pubScopes = ["schedule:read", "assignments:self"];

    return createMockDb({
      workspace_settings: [
        {
          id: 1,
          singletonKey: "default",
          congregationName: "Riverside",
          timezone: "UTC",
          midweekMeetingDay: "thursday",
          weekendMeetingDay: "sunday",
          publicTalkLabel: "Public talk",
          privacyNoticeEnabled: false,
          privacyNoticeRevision: 1,
          privacyNoticeText: null,
          privacyNoticeButtonLabel: "I have read and understand",
        },
        ...(extra?.workspace_settings ?? []),
      ],
      participants: [
        {
          id: 1,
          participantUid: "part_coord_01",
          displayName: "Chris Coordinator",
          groupLabel: "Group 1",
          roleKind: "coordinator",
          active: true,
          privacyNoticeRevisionAck: 1,
        },
        {
          id: 2,
          participantUid: "part_sec_01",
          displayName: "Sam Secretary",
          groupLabel: "Group 1",
          roleKind: "secretary",
          active: true,
          privacyNoticeRevisionAck: 1,
        },
        {
          id: 3,
          participantUid: "part_pub_01",
          displayName: "Jordan Ellis",
          groupLabel: "Group 2",
          roleKind: "publisher",
          active: true,
          privacyNoticeRevisionAck: 1,
        },
        {
          id: 4,
          participantUid: "part_elder_01",
          displayName: "Pat Elder",
          groupLabel: "Group 2",
          roleKind: "elder",
          active: true,
          privacyNoticeRevisionAck: 1,
        },
        {
          id: 5,
          participantUid: "part_inactive_01",
          displayName: "Inactive Person",
          groupLabel: "Group 2",
          roleKind: "publisher",
          active: false,
          privacyNoticeRevisionAck: 0,
        },
        ...(extra?.participants ?? []),
      ],
      mobile_devices: [
        {
          id: 101,
          deviceUid: "dev_coord_android",
          participantId: 1,
          mode: "admin",
          platform: "android",
          deviceName: "Coordinator Phone",
          appVersion: "1.2.0",
          publicKeySpkiB64: coordKey.spkiB64,
          scopesJson: JSON.stringify(coordScopes),
          accessTokenHash: hashMobileSecret("mobile.access", coordToken, tokenKeyBuf),
          accessExpiresAt: futureAccessIso,
          refreshTokenHash: hashMobileSecret("mobile.refresh", "ref_c", tokenKeyBuf),
          refreshExpiresAt: neverRefreshIso,
          inboxVersionTokenHash: hashMobileSecret("mobile.inbox-check", "ibx_c", tokenKeyBuf),
          revokedAt: null,
          lastSeenAt: nowIso,
          createdAt: "2026-10-01T10:00:00.000Z",
        },
        {
          id: 102,
          deviceUid: "dev_sec_android",
          participantId: 2,
          mode: "admin",
          platform: "android",
          deviceName: "Secretary Phone",
          appVersion: "1.2.0",
          publicKeySpkiB64: secKey.spkiB64,
          scopesJson: JSON.stringify(secScopes),
          accessTokenHash: hashMobileSecret("mobile.access", secToken, tokenKeyBuf),
          accessExpiresAt: futureAccessIso,
          refreshTokenHash: hashMobileSecret("mobile.refresh", "ref_s", tokenKeyBuf),
          refreshExpiresAt: neverRefreshIso,
          inboxVersionTokenHash: hashMobileSecret("mobile.inbox-check", "ibx_s", tokenKeyBuf),
          revokedAt: null,
          lastSeenAt: nowIso,
          createdAt: "2026-10-02T10:00:00.000Z",
        },
        {
          id: 103,
          deviceUid: "dev_sec_web",
          participantId: 2,
          mode: "admin",
          platform: "web",
          deviceName: "Secretary Tablet",
          appVersion: "1.2.0",
          publicKeySpkiB64: secWebKey.spkiB64,
          scopesJson: JSON.stringify(["session:self", ...secScopes]),
          accessTokenHash: hashMobileSecret("mobile.access", secWebToken, tokenKeyBuf),
          accessExpiresAt: futureAccessIso,
          refreshTokenHash: hashMobileSecret("mobile.refresh", "ref_sw", tokenKeyBuf),
          refreshExpiresAt: neverRefreshIso,
          inboxVersionTokenHash: hashMobileSecret("mobile.inbox-check", "ibx_sw", tokenKeyBuf),
          revokedAt: null,
          lastSeenAt: nowIso,
          createdAt: "2026-10-03T10:00:00.000Z",
        },
        {
          id: 104,
          deviceUid: "dev_pub_android",
          participantId: 3,
          mode: "participant",
          platform: "android",
          deviceName: "Jordan Phone",
          appVersion: "1.2.0",
          publicKeySpkiB64: pubKey.spkiB64,
          scopesJson: JSON.stringify(pubScopes),
          accessTokenHash: hashMobileSecret("mobile.access", pubToken, tokenKeyBuf),
          accessExpiresAt: futureAccessIso,
          refreshTokenHash: hashMobileSecret("mobile.refresh", "ref_p", tokenKeyBuf),
          refreshExpiresAt: neverRefreshIso,
          inboxVersionTokenHash: hashMobileSecret("mobile.inbox-check", "ibx_p", tokenKeyBuf),
          revokedAt: null,
          lastSeenAt: nowIso,
          createdAt: "2026-10-04T10:00:00.000Z",
        },
        ...(extra?.mobile_devices ?? []),
      ],
      mobile_pairing_grants: [...(extra?.mobile_pairing_grants ?? [])],
      mobile_request_nonces: [...(extra?.mobile_request_nonces ?? [])],
      audit_events: [...(extra?.audit_events ?? [])],
      push_subscriptions: [...(extra?.push_subscriptions ?? [])],
      hall_bridge_peers: [...(extra?.hall_bridge_peers ?? [])],
      hall_bridge_duties: [...(extra?.hall_bridge_duties ?? [])],
      hall_rota_links: [...(extra?.hall_rota_links ?? [])],
    });
  }

  describe("POST /clm-mobile/v1/hall-rota", () => {
    it("validates exact key, rejects invalid/missing/mismatched keys, and fails closed without env keys", async () => {
      const rotaKey = randomBytes(32).toString("base64url") as string;
      const mock = seedBase({
        hall_rota_links: [
          {
            id: 1,
            singletonKey: "default",
            tokenHash: hashMobileSecret("hall_rota.link", rotaKey, tokenKeyBuf),
          },
        ],
      });

      const badShape = await postHallRota(
        makeUnsignedRequest("POST", "/clm-mobile/v1/hall-rota", JSON.stringify({ key: rotaKey, extra: 1 })) as never,
        { db: mock.db } as never,
      );
      expect(badShape.status).toBe(400);

      const missingKey = await postHallRota(
        makeUnsignedRequest("POST", "/clm-mobile/v1/hall-rota", "{}") as never,
        { db: mock.db } as never,
      );
      expect(missingKey.status).toBe(400);

      const malformed = await postHallRota(
        makeUnsignedRequest("POST", "/clm-mobile/v1/hall-rota", JSON.stringify({ key: "short" })) as never,
        { db: mock.db } as never,
      );
      expect(malformed.status).toBe(404);
      expect(readJson(malformed).code).toBe("clm_hall_rota_link_invalid");

      const wrongKey = randomBytes(32).toString("base64url") as string;
      const mismatch = await postHallRota(
        makeUnsignedRequest("POST", "/clm-mobile/v1/hall-rota", JSON.stringify({ key: wrongKey })) as never,
        { db: mock.db } as never,
      );
      expect(mismatch.status).toBe(404);

      delete process.env.CLM_TOKEN_KEY;
      const noKeys = await postHallRota(
        makeUnsignedRequest("POST", "/clm-mobile/v1/hall-rota", JSON.stringify({ key: rotaKey })) as never,
        { db: mock.db } as never,
      );
      expect(noKeys.status).toBe(503);
    });

    it("returns 26 weeks of congregation names only with strict no-store/noindex headers", async () => {
      const rotaKey = randomBytes(32).toString("base64url") as string;
      const todayIso = new Date().toISOString().slice(0, 10);
      const mock = seedBase({
        hall_rota_links: [
          {
            id: 1,
            singletonKey: "default",
            tokenHash: hashMobileSecret("hall_rota.link", rotaKey, tokenKeyBuf),
          },
        ],
        hall_bridge_peers: [
          {
            id: 10,
            peerId: "lakeside-south",
            hallUid: "hall_01",
            hallName: "Main Hall",
            displayName: "Lakeside South",
            role: "partner",
            platform: "wordpress",
            secretEncrypted: "v1:k1:secret-must-not-leak",
            revokedAt: null,
          },
        ],
        hall_bridge_duties: [
          {
            id: 20,
            dutyKey: `${todayIso}:cleaning`,
            hallUid: "hall_01",
            weekStart: todayIso,
            duty: "cleaning",
            holderPeerId: "riverside",
            localGroupLabel: "Secret Local Group 9",
            rowVersion: 1,
            updatedAtIso: new Date().toISOString(),
          },
          {
            id: 21,
            dutyKey: `${todayIso}:gardening`,
            hallUid: "hall_01",
            weekStart: todayIso,
            duty: "gardening",
            holderPeerId: "lakeside-south",
            localGroupLabel: null,
            rowVersion: 1,
            updatedAtIso: new Date().toISOString(),
          },
        ],
      });

      const res = await postHallRota(
        makeUnsignedRequest("POST", "/clm-mobile/v1/hall-rota", JSON.stringify({ key: rotaKey })) as never,
        { db: mock.db } as never,
      );
      expect(res.status).toBe(200);
      const headers = (res as { headers: Record<string, string> }).headers;
      expect(headers["cache-control"]).toContain("no-store");
      expect(headers["x-robots-tag"]).toContain("noindex");
      expect(headers["referrer-policy"]).toBe("no-referrer");

      const bodyText = (res as { body: string }).body;
      assertNoSecretsLeak(bodyText);
      expect(bodyText).not.toContain("Secret Local Group 9");
      expect(bodyText).not.toContain("Jordan Ellis");
      expect(bodyText).not.toContain(rotaKey);

      const data = readJson(res);
      expect(data.congregation).toBe("Riverside");
      expect(data.congregations).toEqual(["Riverside", "Lakeside South"]);
      const weeks = data.weeks as { weekStart: string; cleaning: string | null; gardening: string | null }[];
      expect(weeks).toHaveLength(26);
      expect(weeks[0]?.cleaning).toBe("Riverside");
      expect(weeks[0]?.gardening).toBe("Lakeside South");
    });
  });

  describe("GET /mobile/participants, /mobile/devices, DELETE /mobile/devices/[id], POST clear-disconnected", () => {
    it("enforces 401 unauthenticated and 403 non-admin across admin endpoints", async () => {
      const mock = seedBase();

      expect(
        (await getMobileParticipants(makeUnsignedRequest("GET", "/clm-mobile/v1/mobile/participants", "") as never, { db: mock.db } as never)).status,
      ).toBe(401);
      expect(
        (await getMobileDevices(makeUnsignedRequest("GET", "/clm-mobile/v1/mobile/devices", "") as never, { db: mock.db } as never)).status,
      ).toBe(401);
      expect(
        (await getPairingPeople(makeUnsignedRequest("GET", "/clm-mobile/v1/mobile/pairing-people", "") as never, { db: mock.db } as never)).status,
      ).toBe(401);
      expect(
        (await getPairingTargets(makeUnsignedRequest("GET", "/clm-mobile/v1/mobile/pairing-targets", "") as never, { db: mock.db } as never)).status,
      ).toBe(401);
      expect(
        (await getMobilePairings(makeUnsignedRequest("GET", "/clm-mobile/v1/mobile/pairings", "") as never, { db: mock.db } as never)).status,
      ).toBe(401);
      expect(
        (await getMobileConnectLinks(makeUnsignedRequest("GET", "/clm-mobile/v1/mobile/connect-links", "") as never, { db: mock.db } as never)).status,
      ).toBe(401);
      expect(
        (await getDeviceConnectLinks(makeUnsignedRequest("GET", "/clm-mobile/v1/connect-links", "") as never, { db: mock.db } as never)).status,
      ).toBe(401);

      const pubParticipants = await getMobileParticipants(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/mobile/participants",
          deviceUid: "dev_pub_android",
          accessToken: pubToken,
          privateKey: pubKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(pubParticipants.status).toBe(403);

      const pubDevices = await getMobileDevices(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/mobile/devices",
          deviceUid: "dev_pub_android",
          accessToken: pubToken,
          privateKey: pubKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(pubDevices.status).toBe(403);

      const pubConnectLinks = await getDeviceConnectLinks(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/connect-links",
          deviceUid: "dev_pub_android",
          accessToken: pubToken,
          privateKey: pubKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(pubConnectLinks.status).toBe(403);
    });

    it("lists active sorted participants and scopes devices without leaking hashes or public keys", async () => {
      const mock = seedBase();

      const partRes = await getMobileParticipants(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/mobile/participants",
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(partRes.status).toBe(200);
      const participants = readJsonAny(partRes) as { id: string; displayName: string; groupLabel: string }[];
      expect(participants.map((p) => p.displayName)).toEqual([
        "Chris Coordinator",
        "Jordan Ellis",
        "Pat Elder",
        "Sam Secretary",
      ]);

      const coordDevRes = await getMobileDevices(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/mobile/devices",
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(coordDevRes.status).toBe(200);
      assertNoSecretsLeak((coordDevRes as { body: string }).body);
      const coordDevices = readJsonAny(coordDevRes) as { id: string; refreshExpiresAt: string | null }[];
      expect(coordDevices).toHaveLength(4);
      expect(coordDevices.every((d) => d.refreshExpiresAt === null)).toBe(true);

      const secDevRes = await getMobileDevices(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/mobile/devices",
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(secDevRes.status).toBe(200);
      const secDevices = readJsonAny(secDevRes) as { id: string }[];
      expect(secDevices.map((d) => d.id)).not.toContain("dev_coord_android");
      expect(secDevices.map((d) => d.id)).toContain("dev_sec_android");
      expect(secDevices.map((d) => d.id)).toContain("dev_pub_android");
    });

    it("revokes devices with role checks, prevents self-revoke, cleans push subscriptions, and clears disconnected devices", async () => {
      const mock = seedBase({
        mobile_devices: [
          {
            id: 201,
            deviceUid: "dev_old_revoked",
            participantId: 3,
            mode: "participant",
            platform: "android",
            deviceName: "Old Revoked Phone",
            appVersion: "1.0.0",
            publicKeySpkiB64: pubKey.spkiB64,
            scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
            accessTokenHash: hashMobileSecret("mobile.access", "old1", tokenKeyBuf),
            accessExpiresAt: "2024-01-01T00:00:00.000Z",
            refreshTokenHash: hashMobileSecret("mobile.refresh", "old1r", tokenKeyBuf),
            refreshExpiresAt: "9999-12-31T23:59:59.000Z",
            inboxVersionTokenHash: hashMobileSecret("mobile.inbox-check", "old1i", tokenKeyBuf),
            revokedAt: "2025-01-01T00:00:00.000Z",
            lastSeenAt: "2024-12-31T00:00:00.000Z",
            createdAt: "2024-01-01T00:00:00.000Z",
          },
          {
            id: 202,
            deviceUid: "dev_old_expired",
            participantId: 3,
            mode: "participant",
            platform: "web",
            deviceName: "Expired Tablet",
            appVersion: "1.0.0",
            publicKeySpkiB64: pubKey.spkiB64,
            scopesJson: JSON.stringify(["session:self", "assignments:self"]),
            accessTokenHash: hashMobileSecret("mobile.access", "old2", tokenKeyBuf),
            accessExpiresAt: "2024-01-01T00:00:00.000Z",
            refreshTokenHash: hashMobileSecret("mobile.refresh", "old2r", tokenKeyBuf),
            refreshExpiresAt: "2024-06-01T00:00:00.000Z",
            inboxVersionTokenHash: hashMobileSecret("mobile.inbox-check", "old2i", tokenKeyBuf),
            revokedAt: null,
            lastSeenAt: "2024-05-01T00:00:00.000Z",
            createdAt: "2024-01-02T00:00:00.000Z",
          },
        ],
        push_subscriptions: [
          { id: 301, deviceId: 104, deviceUid: "dev_pub_android", participantId: 3, endpoint: "https://push.test/1", p256dh: "k", authSecret: "a" },
          { id: 302, deviceId: 201, deviceUid: "dev_old_revoked", participantId: 3, endpoint: "https://push.test/2", p256dh: "k", authSecret: "a" },
        ],
        mobile_request_nonces: [
          { id: 401, deviceUid: "dev_old_revoked", nonceHash: "a".repeat(64), expiresAt: "2025-01-01T00:00:00.000Z" },
        ],
      });

      const selfRevoke = await deleteMobileDevice(
        makeSignedRequest({
          method: "DELETE",
          routePath: "/clm-mobile/v1/mobile/devices/dev_coord_android",
          routeParams: { id: "dev_coord_android" },
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(selfRevoke.status).toBe(409);

      const secRevokeCoord = await deleteMobileDevice(
        makeSignedRequest({
          method: "DELETE",
          routePath: "/clm-mobile/v1/mobile/devices/dev_coord_android",
          routeParams: { id: "dev_coord_android" },
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(secRevokeCoord.status).toBe(403);

      const clearRes = await postClearDisconnected(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/devices/clear-disconnected",
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(clearRes.status).toBe(200);
      expect(readJson(clearRes).cleared).toBe(2);
      expect(mock.tables.mobile_devices.some((d) => d.deviceUid === "dev_old_revoked")).toBe(false);
      expect(mock.tables.mobile_devices.some((d) => d.deviceUid === "dev_old_expired")).toBe(false);
      expect(mock.tables.mobile_devices.some((d) => d.deviceUid === "dev_coord_android")).toBe(true);
      expect(mock.tables.mobile_request_nonces.some((n) => n.deviceUid === "dev_old_revoked")).toBe(false);
      expect(mock.tables.push_subscriptions.some((s) => s.deviceUid === "dev_old_revoked")).toBe(false);

      const revokePub = await deleteMobileDevice(
        makeSignedRequest({
          method: "DELETE",
          routePath: "/clm-mobile/v1/mobile/devices/dev_pub_android",
          routeParams: { id: "dev_pub_android" },
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(revokePub.status).toBe(200);
      expect(readJson(revokePub).success).toBe(true);
      expect(mock.tables.push_subscriptions.some((s) => s.deviceUid === "dev_pub_android")).toBe(false);
    });

    it("batches child lookups and purges for 50 clearable devices while preserving active and unauthorized devices", async () => {
      const nowIso = new Date().toISOString();
      const expiredIso = new Date(Date.now() - 60_000).toISOString();
      const neverRefreshIso = "9999-12-31T23:59:59.000Z";

      const extraDevices: Row[] = [];
      const extraNonces: Row[] = [];
      const extraSubs: Row[] = [];
      const clearableIds: number[] = [];

      // 50 clearable participant devices (25 revoked, 25 expired), each with 3 nonces and 1 push subscription
      for (let i = 0; i < 50; i += 1) {
        const id = 700 + i;
        const deviceUid = `dev_clearable_${String(i).padStart(2, "0")}`;
        const isRevoked = i % 2 === 0;
        clearableIds.push(id);
        extraDevices.push({
          id,
          deviceUid,
          participantId: 3,
          mode: "participant",
          platform: "android",
          deviceName: `Old Phone ${i}`,
          appVersion: "1.0.0",
          scopesJson: JSON.stringify(["schedule:read", "session:self"]),
          accessTokenHash: hashMobileSecret("mobile.access", `tok_clear_${i}`, tokenKeyBuf),
          refreshTokenHash: hashMobileSecret("mobile.refresh", `ref_clear_${i}`, tokenKeyBuf),
          publicKeySpkiB64: pubKey.spkiB64,
          accessExpiresAt: expiredIso,
          refreshExpiresAt: isRevoked ? neverRefreshIso : expiredIso,
          revokedAt: isRevoked ? nowIso : null,
          lastSeenAt: null,
          createdAt: nowIso,
        });
        for (let n = 0; n < 3; n += 1) {
          extraNonces.push({
            id: 2000 + i * 10 + n,
            deviceUid,
            nonceHash: `nonce_hash_${i}_${n}`,
            expiresAt: expiredIso,
            createdAt: nowIso,
          });
        }
        extraSubs.push({
          id: 3000 + i,
          deviceId: id,
          deviceUid,
          participantId: 3,
          endpoint: `https://push.example.test/clearable/${i}`,
          p256dh: "p256dh_clearable_key_value",
          authSecret: "auth_secret_val",
          updatedAt: nowIso,
        });
      }

      // Unauthorized disconnected coordinator device (secretary cannot clear coordinator devices)
      extraDevices.push({
        id: 799,
        deviceUid: "dev_coord_old_revoked",
        participantId: 1,
        mode: "admin",
        platform: "android",
        deviceName: "Old Coord Phone",
        appVersion: "1.0.0",
        scopesJson: JSON.stringify(["schedule:read", "session:self"]),
        accessTokenHash: hashMobileSecret("mobile.access", "tok_coord_old", tokenKeyBuf),
        refreshTokenHash: hashMobileSecret("mobile.refresh", "ref_coord_old", tokenKeyBuf),
        publicKeySpkiB64: coordKey.spkiB64,
        accessExpiresAt: expiredIso,
        refreshExpiresAt: neverRefreshIso,
        revokedAt: nowIso,
        lastSeenAt: null,
        createdAt: nowIso,
      });
      extraNonces.push({
        id: 2999,
        deviceUid: "dev_coord_old_revoked",
        nonceHash: "nonce_coord_old",
        expiresAt: expiredIso,
        createdAt: nowIso,
      });
      extraSubs.push({
        id: 3999,
        deviceId: 799,
        deviceUid: "dev_coord_old_revoked",
        participantId: 1,
        endpoint: "https://push.example.test/coord-old",
        p256dh: "p256dh_coord_old_value",
        authSecret: "auth_secret_val",
        updatedAt: nowIso,
      });

      // Active publisher device child records should remain intact
      extraNonces.push({
        id: 2998,
        deviceUid: "dev_pub_android",
        nonceHash: "nonce_pub_active",
        expiresAt: neverRefreshIso,
        createdAt: nowIso,
      });
      extraSubs.push({
        id: 3998,
        deviceId: 103,
        deviceUid: "dev_pub_android",
        participantId: 3,
        endpoint: "https://push.example.test/pub-active",
        p256dh: "p256dh_pub_active_value",
        authSecret: "auth_secret_val",
        updatedAt: nowIso,
      });

      const mock = seedBase({
        mobile_devices: extraDevices,
        mobile_request_nonces: extraNonces,
        push_subscriptions: extraSubs,
      });

      let deviceListCalls = 0;
      let deviceScanUsedColumns = false;
      let nonceListCalls = 0;
      let nonceCleanupUsedInAndColumns = false;
      let subListCalls = 0;
      let subCleanupUsedInAndColumns = false;

      const origDeviceList = mock.db.system.mobile_devices.list;
      mock.db.system.mobile_devices.list = async (opts?: ListOpts) => {
        deviceListCalls += 1;
        if (opts?.orderBy?.createdAt === "asc" && opts?.columns) {
          deviceScanUsedColumns = true;
        }
        return origDeviceList(opts);
      };

      const origNonceList = mock.db.system.mobile_request_nonces.list;
      mock.db.system.mobile_request_nonces.list = async (opts?: ListOpts) => {
        // Ignore probabilistic lazy expired-nonce pruning inside authenticateMobileRequest
        const isExpiredNoncePrune =
          opts?.where?.expiresAt !== undefined && opts?.where?.deviceUid === undefined;
        if (!isExpiredNoncePrune) {
          nonceListCalls += 1;
        }
        const deviceUidWhere = opts?.where?.deviceUid as Record<string, unknown> | undefined;
        if (deviceUidWhere && Array.isArray(deviceUidWhere.in) && opts?.columns?.id === true) {
          nonceCleanupUsedInAndColumns = true;
        }
        return origNonceList(opts);
      };

      const origSubList = mock.db.system.push_subscriptions.list;
      mock.db.system.push_subscriptions.list = async (opts?: ListOpts) => {
        subListCalls += 1;
        const deviceUidWhere = opts?.where?.deviceUid as Record<string, unknown> | undefined;
        if (deviceUidWhere && Array.isArray(deviceUidWhere.in) && opts?.columns?.id === true) {
          subCleanupUsedInAndColumns = true;
        }
        return origSubList(opts);
      };

      const clearRes = await postClearDisconnected(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/devices/clear-disconnected",
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );

      expect(clearRes.status).toBe(200);
      expect(readJson(clearRes).cleared).toBe(50);

      // Auth lookup + 1 narrowed device scan
      expect(deviceListCalls).toBe(2);
      expect(deviceScanUsedColumns).toBe(true);
      // 1 batched chunk `in` lookup for all 150 nonces
      expect(nonceListCalls).toBe(1);
      expect(nonceCleanupUsedInAndColumns).toBe(true);
      // 1 batched chunk `in` lookup for all 50 push subscriptions
      expect(subListCalls).toBe(1);
      expect(subCleanupUsedInAndColumns).toBe(true);

      // All 50 clearable devices, their 150 nonces, and their 50 push subscriptions are removed
      for (let i = 0; i < 50; i += 1) {
        const uid = `dev_clearable_${String(i).padStart(2, "0")}`;
        expect(mock.tables.mobile_devices.some((d) => d.deviceUid === uid)).toBe(false);
        expect(mock.tables.mobile_request_nonces.some((n) => n.deviceUid === uid)).toBe(false);
        expect(mock.tables.push_subscriptions.some((s) => s.deviceUid === uid)).toBe(false);
      }

      // 50 matching audit events recorded
      const clearAudits = mock.tables.audit_events.filter((a) => a.action === "mobile.device.clear");
      expect(clearAudits).toHaveLength(50);
      const auditedTargetIds = clearAudits.map((a) => a.targetId).sort((a, b) => Number(a) - Number(b));
      expect(auditedTargetIds).toEqual(clearableIds);

      // Active devices and unauthorized disconnected coordinator device remain intact
      expect(mock.tables.mobile_devices.some((d) => d.deviceUid === "dev_coord_android")).toBe(true);
      expect(mock.tables.mobile_devices.some((d) => d.deviceUid === "dev_sec_android")).toBe(true);
      expect(mock.tables.mobile_devices.some((d) => d.deviceUid === "dev_pub_android")).toBe(true);
      expect(mock.tables.mobile_devices.some((d) => d.deviceUid === "dev_coord_old_revoked")).toBe(true);
      expect(mock.tables.mobile_request_nonces.some((n) => n.deviceUid === "dev_coord_old_revoked")).toBe(true);
      expect(mock.tables.push_subscriptions.some((s) => s.deviceUid === "dev_coord_old_revoked")).toBe(true);
      expect(mock.tables.push_subscriptions.some((s) => s.deviceUid === "dev_pub_android")).toBe(true);

      // Calling again with no clearable devices returns { cleared: 0 } without querying child tables
      const prevSubCalls = subListCalls;
      const prevNonceCalls = nonceListCalls;
      const emptyRes = await postClearDisconnected(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/devices/clear-disconnected",
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(emptyRes.status).toBe(200);
      expect(readJson(emptyRes).cleared).toBe(0);
      expect(subListCalls).toBe(prevSubCalls);
      expect(nonceListCalls).toBe(prevNonceCalls);
    });

    it("still clears disconnected devices when child cleanup lookups fail", async () => {
      const nowIso = new Date().toISOString();
      const expiredIso = new Date(Date.now() - 60_000).toISOString();
      const mock = seedBase({
        mobile_devices: [
          {
            id: 801,
            deviceUid: "dev_fail_child_cleanup",
            participantId: 3,
            mode: "participant",
            platform: "android",
            deviceName: "Old Phone",
            appVersion: "1.0.0",
            scopesJson: JSON.stringify(["schedule:read", "session:self"]),
            accessTokenHash: hashMobileSecret("mobile.access", "tok_fail_child", tokenKeyBuf),
            refreshTokenHash: hashMobileSecret("mobile.refresh", "ref_fail_child", tokenKeyBuf),
            publicKeySpkiB64: pubKey.spkiB64,
            accessExpiresAt: expiredIso,
            refreshExpiresAt: expiredIso,
            revokedAt: nowIso,
            lastSeenAt: null,
            createdAt: nowIso,
          },
        ],
      });

      const origNonceList = mock.db.system.mobile_request_nonces.list;
      mock.db.system.mobile_request_nonces.list = async (opts?: ListOpts) => {
        const deviceUidWhere = opts?.where?.deviceUid as Record<string, unknown> | undefined;
        if (deviceUidWhere && Array.isArray(deviceUidWhere.in)) {
          throw new Error("Simulated nonce list failure");
        }
        return origNonceList(opts);
      };
      mock.db.system.push_subscriptions.list = async () => {
        throw new Error("Simulated push subscription list failure");
      };

      const clearRes = await postClearDisconnected(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/devices/clear-disconnected",
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );

      expect(clearRes.status).toBe(200);
      expect(readJson(clearRes).cleared).toBe(1);
      expect(mock.tables.mobile_devices.some((d) => d.deviceUid === "dev_fail_child_cleanup")).toBe(false);
    });
  });

  describe("Legacy GET /clm-mobile/v1/devices and POST /clm-mobile/v1/devices/[id]/revoke", () => {
    it("filters listed devices by canManageDeviceRow for secretary vs coordinator", async () => {
      const peerAdminKey = makeKeyPair();
      const mock = seedBase({
        participants: [
          {
            id: 6,
            participantUid: "part_sec_02",
            displayName: "Taylor Peer Secretary",
            groupLabel: "Group 1",
            roleKind: "secretary",
            active: true,
            privacyNoticeRevisionAck: 1,
          },
        ],
        mobile_devices: [
          {
            id: 105,
            deviceUid: "dev_peer_sec_android",
            participantId: 6,
            mode: "admin",
            platform: "android",
            deviceName: "Peer Secretary Phone",
            appVersion: "1.2.0",
            publicKeySpkiB64: peerAdminKey.spkiB64,
            scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
            accessTokenHash: hashMobileSecret("mobile.access", "peer_sec_tok", tokenKeyBuf),
            accessExpiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
            refreshTokenHash: hashMobileSecret("mobile.refresh", "ref_ps", tokenKeyBuf),
            refreshExpiresAt: "9999-12-31T23:59:59.000Z",
            inboxVersionTokenHash: hashMobileSecret("mobile.inbox-check", "ibx_ps", tokenKeyBuf),
            revokedAt: null,
            lastSeenAt: new Date().toISOString(),
            createdAt: "2026-10-05T10:00:00.000Z",
          },
        ],
      });

      const secListRes = await getLegacyDevices(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/devices",
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(secListRes.status).toBe(200);
      assertNoSecretsLeak((secListRes as { body: string }).body);
      const secBody = readJson(secListRes);
      const secDeviceIds = (secBody.devices as { id: string }[]).map((d) => d.id);
      expect(secDeviceIds).not.toContain("dev_coord_android");
      expect(secDeviceIds).not.toContain("dev_peer_sec_android");
      expect(secDeviceIds).toContain("dev_sec_android");
      expect(secDeviceIds).toContain("dev_sec_web");
      expect(secDeviceIds).toContain("dev_pub_android");

      const coordListRes = await getLegacyDevices(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/devices",
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(coordListRes.status).toBe(200);
      const coordBody = readJson(coordListRes);
      const coordDeviceIds = (coordBody.devices as { id: string }[]).map((d) => d.id);
      expect(coordDeviceIds).toContain("dev_coord_android");
      expect(coordDeviceIds).toContain("dev_sec_android");
      expect(coordDeviceIds).toContain("dev_sec_web");
      expect(coordDeviceIds).toContain("dev_peer_sec_android");
      expect(coordDeviceIds).toContain("dev_pub_android");
    });

    it("enforces canManageDeviceRow, route ID validation, push cleanup, and edge cases on legacy revoke", async () => {
      const peerAdminKey = makeKeyPair();
      const mock = seedBase({
        participants: [
          {
            id: 6,
            participantUid: "part_sec_02",
            displayName: "Taylor Peer Secretary",
            groupLabel: "Group 1",
            roleKind: "secretary",
            active: true,
            privacyNoticeRevisionAck: 1,
          },
        ],
        mobile_devices: [
          {
            id: 105,
            deviceUid: "dev_peer_sec_android",
            participantId: 6,
            mode: "admin",
            platform: "android",
            deviceName: "Peer Secretary Phone",
            appVersion: "1.2.0",
            publicKeySpkiB64: peerAdminKey.spkiB64,
            scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
            accessTokenHash: hashMobileSecret("mobile.access", "peer_sec_tok", tokenKeyBuf),
            accessExpiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
            refreshTokenHash: hashMobileSecret("mobile.refresh", "ref_ps", tokenKeyBuf),
            refreshExpiresAt: "9999-12-31T23:59:59.000Z",
            inboxVersionTokenHash: hashMobileSecret("mobile.inbox-check", "ibx_ps", tokenKeyBuf),
            revokedAt: null,
            lastSeenAt: new Date().toISOString(),
            createdAt: "2026-10-05T10:00:00.000Z",
          },
        ],
        push_subscriptions: [
          { id: 301, deviceId: 101, deviceUid: "dev_coord_android", participantId: 1, endpoint: "https://push.test/coord", p256dh: "k", authSecret: "a" },
          { id: 302, deviceId: 104, deviceUid: "dev_pub_android", participantId: 3, endpoint: "https://push.test/pub", p256dh: "k", authSecret: "a" },
          { id: 303, deviceId: 102, deviceUid: "dev_sec_android", participantId: 2, endpoint: "https://push.test/sec", p256dh: "k", authSecret: "a" },
        ],
      });

      // Secretary cannot revoke coordinator device
      const secRevokeCoord = await postLegacyRevoke(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/devices/dev_coord_android/revoke",
          routeParams: { id: "dev_coord_android" },
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(secRevokeCoord.status).toBe(403);
      expect(readJson(secRevokeCoord).message).toBe("You are not allowed to revoke this device.");
      expect(mock.tables.mobile_devices.find((d) => d.deviceUid === "dev_coord_android")?.revokedAt).toBeNull();
      expect(mock.tables.push_subscriptions.some((s) => s.deviceUid === "dev_coord_android")).toBe(true);

      // Secretary cannot revoke peer admin device
      const secRevokePeer = await postLegacyRevoke(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/devices/dev_peer_sec_android/revoke",
          routeParams: { id: "dev_peer_sec_android" },
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(secRevokePeer.status).toBe(403);
      expect(mock.tables.mobile_devices.find((d) => d.deviceUid === "dev_peer_sec_android")?.revokedAt).toBeNull();

      // Self-revocation returns 409
      const selfRevoke = await postLegacyRevoke(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/devices/dev_sec_android/revoke",
          routeParams: { id: "dev_sec_android" },
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(selfRevoke.status).toBe(409);

      // Unknown device returns 404
      const missingRevoke = await postLegacyRevoke(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/devices/dev_does_not_exist/revoke",
          routeParams: { id: "dev_does_not_exist" },
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(missingRevoke.status).toBe(404);

      // Invalid route ID returns 400
      const invalidIdRevoke = await postLegacyRevoke(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/devices/bad$id/revoke",
          routeParams: { id: "bad$id" },
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(invalidIdRevoke.status).toBe(400);

      // Secretary can revoke participant device and purges its push subscriptions
      const secRevokePub = await postLegacyRevoke(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/devices/dev_pub_android/revoke",
          routeParams: { id: "dev_pub_android" },
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(secRevokePub.status).toBe(200);
      expect(readJson(secRevokePub).success).toBe(true);
      expect(mock.tables.mobile_devices.find((d) => d.deviceUid === "dev_pub_android")?.revokedAt).not.toBeNull();
      expect(mock.tables.push_subscriptions.some((s) => s.deviceUid === "dev_pub_android")).toBe(false);

      // Idempotent HTTP 200 when revoking an already-revoked permitted device
      const secRevokePubAgain = await postLegacyRevoke(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/devices/dev_pub_android/revoke",
          routeParams: { id: "dev_pub_android" },
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(secRevokePubAgain.status).toBe(200);
      expect(readJson(secRevokePubAgain).success).toBe(true);

      // Secretary can revoke their own secondary device
      const secRevokeOwnSecondary = await postLegacyRevoke(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/devices/dev_sec_web/revoke",
          routeParams: { id: "dev_sec_web" },
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(secRevokeOwnSecondary.status).toBe(200);
      expect(readJson(secRevokeOwnSecondary).success).toBe(true);
      expect(mock.tables.mobile_devices.find((d) => d.deviceUid === "dev_sec_web")?.revokedAt).not.toBeNull();

      // Coordinator can still revoke secretary device and purges its push subscriptions
      const coordRevokeSec = await postLegacyRevoke(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/devices/dev_sec_android/revoke",
          routeParams: { id: "dev_sec_android" },
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(coordRevokeSec.status).toBe(200);
      expect(readJson(coordRevokeSec).success).toBe(true);
      expect(mock.tables.mobile_devices.find((d) => d.deviceUid === "dev_sec_android")?.revokedAt).not.toBeNull();
      expect(mock.tables.push_subscriptions.some((s) => s.deviceUid === "dev_sec_android")).toBe(false);
    });
  });

  describe("pairing-people, pairing-targets, and /mobile/pairings lifecycle", () => {
    it("enforces role rules on pairing-people and pairing-targets", async () => {
      const mock = seedBase();

      const coordPeopleRes = await getPairingPeople(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/mobile/pairing-people",
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(coordPeopleRes.status).toBe(200);
      const coordPeople = readJson(coordPeopleRes).people as Record<string, unknown>[];
      const secEntryAsCoord = coordPeople.find((p) => p.id === "part_sec_01");
      expect(secEntryAsCoord?.kind).toBe("administrator");
      expect(secEntryAsCoord?.available).toBe(true);
      expect(Array.isArray(secEntryAsCoord?.scopes)).toBe(true);

      const secPeopleRes = await getPairingPeople(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/mobile/pairing-people",
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      const secPeople = readJson(secPeopleRes).people as Record<string, unknown>[];
      const coordEntryAsSec = secPeople.find((p) => p.id === "part_coord_01");
      expect(coordEntryAsSec?.available).toBe(false);
      expect(typeof coordEntryAsSec?.reason).toBe("string");

      const secTargets = await getPairingTargets(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/mobile/pairing-targets",
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(secTargets.status).toBe(403);

      const coordTargets = await getPairingTargets(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/mobile/pairing-targets",
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(coordTargets.status).toBe(200);
      const targets = readJsonAny(coordTargets) as { userId: number; roleLabel: string }[];
      expect(targets).toHaveLength(1);
      expect(targets[0]?.userId).toBe(2);
      expect(targets[0]?.roleLabel).toBe("Secretary");
    });

    it("creates, lists, redeems via /pair, enforces 50-grant limit, and revokes pairing codes without leaking hashes", async () => {
      const mock = seedBase();

      // auto mode validation: both or neither -> 400
      const bothRes = await postMobilePairing(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/pairings",
          body: JSON.stringify({ mode: "auto", clientType: "android", participantId: "part_pub_01", wpUserId: 2 }),
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(bothRes.status).toBe(400);

      // Secretary cannot create admin code for Coordinator
      const secAdminOther = await postMobilePairing(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/pairings",
          body: JSON.stringify({ mode: "auto", clientType: "android", wpUserId: 1 }),
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(secAdminOther.status).toBe(403);
      expect(readJson(secAdminOther).code).toBe("clm_connect_administrator_forbidden");

      // Coordinator cannot create explicit admin code for a plain publisher
      const adminForPub = await postMobilePairing(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/pairings",
          body: JSON.stringify({ mode: "admin", clientType: "android", wpUserId: 3 }),
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(adminForPub.status).toBe(409);

      // Coordinator creates auto Android publisher code
      const createRes = await postMobilePairing(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/pairings",
          body: JSON.stringify({ mode: "auto", clientType: "android", participantId: "part_pub_01" }),
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(createRes.status).toBe(201);
      const created = readJson(createRes);
      expect(created.mode).toBe("participant");
      expect(created.kind).toBe("publisher");
      expect(typeof created.pairingCode).toBe("string");
      expect(String(created.pairingQrSvgDataUri)).toMatch(/^data:image\/svg\+xml/);

      // List waiting codes — never leaks pairingCode or tokenHash
      const listRes = await getMobilePairings(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/mobile/pairings",
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(listRes.status).toBe(200);
      const listBody = (listRes as { body: string }).body;
      assertNoSecretsLeak(listBody);
      expect(listBody).not.toContain(String(created.pairingCode));
      const codes = readJson(listRes).codes as { id: string }[];
      expect(codes).toHaveLength(1);
      expect(codes[0]?.id).toBe(created.id);

      // Redeem created pairing code via real POST /clm-mobile/v1/pair route
      const newPhoneKey = makeKeyPair();
      const pairRes = await postPair(
        makeUnsignedRequest(
          "POST",
          "/clm-mobile/v1/pair",
          JSON.stringify({
            pairingCode: created.pairingCode,
            pairingVersion: 2,
            mode: "participant",
            publicKey: newPhoneKey.spkiB64,
            deviceName: "New Test Phone",
            platform: "android",
            appVersion: "1.2.0",
          }),
        ) as never,
        { db: mock.db } as never,
      );
      expect(pairRes.status).toBe(201);

      // Revoking a consumed pairing code returns 409 clm_pairing_used
      const revokeUsed = await deleteMobilePairing(
        makeSignedRequest({
          method: "DELETE",
          routePath: `/clm-mobile/v1/mobile/pairings/${String(created.id)}`,
          routeParams: { id: String(created.id) },
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(revokeUsed.status).toBe(409);
      expect(readJson(revokeUsed).code).toBe("clm_pairing_used");

      // Create web code and revoke it cleanly
      const webRes = await postMobilePairing(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/pairings",
          body: JSON.stringify({ mode: "auto", clientType: "web", participantId: "part_sec_01" }),
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(webRes.status).toBe(201);
      const webCreated = readJson(webRes);
      expect(webCreated.kind).toBe("administrator");
      expect(webCreated.roleLabel).toBe("Secretary");
      expect(webCreated.pairingQrSvgDataUri).toBeNull();

      const revokeRes = await deleteMobilePairing(
        makeSignedRequest({
          method: "DELETE",
          routePath: `/clm-mobile/v1/mobile/pairings/${String(webCreated.id)}`,
          routeParams: { id: String(webCreated.id) },
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(revokeRes.status).toBe(200);
      expect(readJson(revokeRes).success).toBe(true);
    });

    it("enforces 50 waiting grants rate limit", async () => {
      const futureIso = new Date(Date.now() + 3600 * 1000).toISOString();
      const grants: Row[] = [];
      for (let i = 0; i < 50; i += 1) {
        grants.push({
          id: 900 + i,
          grantUid: `grant_wait_${i}`,
          participantId: 3,
          mode: "participant",
          clientType: "android",
          scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
          tokenHash: `${String(i).padStart(2, "0")}${"f".repeat(62)}`,
          createdByUserId: -1,
          expiresAt: futureIso,
          consumedAt: null,
          revokedAt: null,
          createdAt: new Date().toISOString(),
        });
      }
      const mock = seedBase({ mobile_pairing_grants: grants });

      const rateRes = await postMobilePairing(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/pairings",
          body: JSON.stringify({ mode: "auto", clientType: "android", participantId: "part_pub_01" }),
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(rateRes.status).toBe(429);
      expect(readJson(rateRes).code).toBe("clm_rate_limited");
    });
  });

  describe("connect-links (/mobile/connect-links and /connect-links)", () => {
    it("handles legacy 4-key links, 426 admin refusal, web codes, platform guard, and revoke overview", async () => {
      const mock = seedBase();

      // /mobile/connect-links rejects clientType "web"
      const rejectWeb = await postMobileConnectLink(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/connect-links",
          body: JSON.stringify({ participantId: "part_pub_01", clientType: "web" }),
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(rejectWeb.status).toBe(400);

      // Legacy omitted clientType for publisher returns exactly 4 keys
      const legacyPub = await postMobileConnectLink(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/connect-links",
          body: JSON.stringify({ participantId: "part_pub_01" }),
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(legacyPub.status).toBe(201);
      const legacyPubJson = readJson(legacyPub);
      expect(Object.keys(legacyPubJson).sort()).toEqual([
        "expiresAt",
        "id",
        "participantName",
        "url",
      ]);
      expect(String(legacyPubJson.url)).toContain("#c=");

      // Legacy omitted clientType for admin returns 426
      const legacyAdmin = await postMobileConnectLink(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/connect-links",
          body: JSON.stringify({ participantId: "part_sec_01" }),
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(legacyAdmin.status).toBe(426);
      expect(readJson(legacyAdmin).code).toBe("clm_administrator_needs_new_app");

      // Web admin device cannot issue administrator connect link/code via phone route
      const webAdminDenied = await postDeviceConnectLink(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/connect-links",
          body: JSON.stringify({ participantId: "part_sec_01", clientType: "web" }),
          deviceUid: "dev_sec_web",
          accessToken: secWebToken,
          privateKey: secWebKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(webAdminDenied.status).toBe(403);

      // Android Coordinator device issues web code for Secretary
      const webAdminLink = await postDeviceConnectLink(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/connect-links",
          body: JSON.stringify({ participantId: "part_sec_01", clientType: "web" }),
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(webAdminLink.status).toBe(201);
      const webAdminJson = readJson(webAdminLink);
      expect(webAdminJson.clientType).toBe("web");
      expect(webAdminJson.kind).toBe("administrator");
      expect(webAdminJson.roleLabel).toBe("Secretary");
      expect(String(webAdminJson.appUrl)).toBe("https://example.test/app/");

      // Overview returns people, links, webCodes without leaking hashes or raw codes
      const overviewRes = await getDeviceConnectLinks(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/connect-links",
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(overviewRes.status).toBe(200);
      const overviewText = (overviewRes as { body: string }).body;
      assertNoSecretsLeak(overviewText);
      expect(overviewText).not.toContain(String(webAdminJson.code));
      expect(readJson(overviewRes).webCodes).toBe(true);

      // Phone revoke returns updated overview
      const revokeOverview = await postDeviceRevokeConnectLink(
        makeSignedRequest({
          method: "POST",
          routePath: `/clm-mobile/v1/connect-links/${String(webAdminJson.id)}/revoke`,
          routeParams: { id: String(webAdminJson.id) },
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(revokeOverview.status).toBe(200);
      const linksAfter = readJson(revokeOverview).links as { id: string; status: string }[];
      expect(linksAfter.find((l) => l.id === webAdminJson.id)?.status).toBe("revoked");

      // Admin DELETE revoke returns { success: true }
      const deleteLegacy = await deleteMobileConnectLink(
        makeSignedRequest({
          method: "DELETE",
          routePath: `/clm-mobile/v1/mobile/connect-links/${String(legacyPubJson.id)}`,
          routeParams: { id: String(legacyPubJson.id) },
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(deleteLegacy.status).toBe(200);
      expect(readJson(deleteLegacy).success).toBe(true);
    });

    it("prevents web users.id from colliding with mobile participantRowId in grant authz", async () => {
      const mock = seedBase({
        mobile_pairing_grants: [
          {
            id: 777,
            grantUid: "grant_web_admin_coord",
            participantId: 1,
            mode: "admin",
            clientType: "android",
            scopesJson: JSON.stringify(["schedule:read", "session:self"]),
            tokenHash: "a".repeat(64),
            createdByUserId: 2, // Positive web users.id=2 must NOT match Secretary participantRowId=2
            expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
            consumedAt: null,
            revokedAt: null,
            createdAt: new Date().toISOString(),
          },
        ],
      });

      const secRevoke = await deleteMobilePairing(
        makeSignedRequest({
          method: "DELETE",
          routePath: "/clm-mobile/v1/mobile/pairings/grant_web_admin_coord",
          routeParams: { id: "grant_web_admin_coord" },
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(secRevoke.status).toBe(404);
      expect(mock.tables.mobile_pairing_grants[0]?.revokedAt).toBeNull();
    });
  });

  describe("query optimization regressions (targeted lookups, SQL count, column projections, chunked IN)", () => {
    it("resolves target participants without 500-row scans on POST /mobile/pairings, /connect-links, and /mobile/connect-links", async () => {
      const mock = seedBase();
      const participantListCalls: ListOpts[] = [];
      const participantGetCalls: { id: number; columns?: Record<string, boolean> }[] = [];

      const origList = mock.db.system.participants.list;
      mock.db.system.participants.list = async (opts?: ListOpts) => {
        participantListCalls.push(opts ?? {});
        return origList(opts);
      };
      const origGet = mock.db.system.participants.get;
      mock.db.system.participants.get = async (id: number, opts?: { columns?: Record<string, boolean> }) => {
        participantGetCalls.push({ id, columns: opts?.columns });
        return origGet(id, opts);
      };

      // 1) POST /mobile/pairings with participantUid string
      const uidRes = await postMobilePairing(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/pairings",
          body: JSON.stringify({ mode: "auto", clientType: "android", participantId: "part_pub_01" }),
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(uidRes.status).toBe(201);

      // 2) POST /mobile/pairings with numeric wpUserId
      const wpRes = await postMobilePairing(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/pairings",
          body: JSON.stringify({ mode: "auto", clientType: "android", wpUserId: 2 }),
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(wpRes.status).toBe(201);

      // 3) POST /connect-links with numeric-string fallback ("3" -> id 3)
      const numericStrRes = await postDeviceConnectLink(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/connect-links",
          body: JSON.stringify({ participantId: "3", clientType: "android" }),
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(numericStrRes.status).toBe(201);
      expect(readJson(numericStrRes).participantName).toBe("Jordan Ellis");

      // 4) POST /mobile/connect-links with participantUid string
      const mobileLinkRes = await postMobileConnectLink(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/connect-links",
          body: JSON.stringify({ participantId: "part_pub_01" }),
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(mobileLinkRes.status).toBe(201);

      // None of the calls performed a 500-row participant scan
      expect(participantListCalls.some((c) => c.limit === 500)).toBe(false);
      // Every participant list lookup was a targeted participantUid lookup with limit 1 and explicit columns
      expect(participantListCalls.length).toBeGreaterThan(0);
      for (const call of participantListCalls) {
        expect(call.limit).toBe(1);
        expect(call.where).toHaveProperty("participantUid");
        expect(call.columns).toEqual({
          id: true,
          participantUid: true,
          displayName: true,
          groupLabel: true,
          roleKind: true,
          active: true,
        });
      }
      // Targeted get() lookups for wpUserId=2 and numeric-string fallback "3" used explicit columns
      const projectedGets = participantGetCalls.filter((c) => c.columns !== undefined);
      expect(projectedGets.map((c) => c.id)).toEqual([2, 3]);
      for (const call of projectedGets) {
        expect(call.columns).toEqual({
          id: true,
          participantUid: true,
          displayName: true,
          groupLabel: true,
          roleKind: true,
          active: true,
        });
      }
    });

    it("uses SQL count() with isNull/gte filters in countWaitingGrantsForMaker even with >500 historical grants", async () => {
      const futureIso = new Date(Date.now() + 3600 * 1000).toISOString();
      const pastIso = new Date(Date.now() - 3600 * 1000).toISOString();
      const grants: Row[] = [];

      // 520 historical (consumed / revoked / expired) grants for Coordinator (-1)
      for (let i = 0; i < 520; i += 1) {
        grants.push({
          id: 1000 + i,
          grantUid: `grant_hist_${i}`,
          participantId: 3,
          mode: "participant",
          clientType: "android",
          scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
          tokenHash: `h${String(i).padStart(3, "0")}${"a".repeat(60)}`,
          createdByUserId: -1,
          expiresAt: i % 3 === 2 ? pastIso : futureIso,
          consumedAt: i % 3 === 0 ? pastIso : null,
          revokedAt: i % 3 === 1 ? pastIso : null,
          createdAt: pastIso,
        });
      }
      // Plus 50 active waiting grants (total 570 grants for this maker)
      for (let i = 0; i < 50; i += 1) {
        grants.push({
          id: 2000 + i,
          grantUid: `grant_wait_over500_${i}`,
          participantId: 3,
          mode: "participant",
          clientType: "android",
          scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
          tokenHash: `w${String(i).padStart(3, "0")}${"b".repeat(60)}`,
          createdByUserId: -1,
          expiresAt: futureIso,
          consumedAt: null,
          revokedAt: null,
          createdAt: new Date().toISOString(),
        });
      }

      const mock = seedBase({ mobile_pairing_grants: grants });
      const grantListCalls: ListOpts[] = [];
      const grantCountCalls: { where?: Record<string, unknown> }[] = [];

      const origGrantList = mock.db.system.mobile_pairing_grants.list;
      mock.db.system.mobile_pairing_grants.list = async (opts?: ListOpts) => {
        grantListCalls.push(opts ?? {});
        return origGrantList(opts);
      };
      const origGrantCount = mock.db.system.mobile_pairing_grants.count;
      mock.db.system.mobile_pairing_grants.count = async (opts?: { where?: Record<string, unknown> }) => {
        grantCountCalls.push(opts ?? {});
        return origGrantCount(opts);
      };

      const rateRes = await postMobilePairing(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/pairings",
          body: JSON.stringify({ mode: "auto", clientType: "android", participantId: "part_pub_01" }),
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(rateRes.status).toBe(429);
      expect(readJson(rateRes).code).toBe("clm_rate_limited");
      expect(grantListCalls).toHaveLength(0);
      expect(grantCountCalls).toHaveLength(1);
      expect(grantCountCalls[0]?.where).toMatchObject({
        createdByUserId: -1,
        consumedAt: { isNull: true },
        revokedAt: { isNull: true },
      });
      expect(typeof (grantCountCalls[0]?.where?.expiresAt as Record<string, unknown>)?.gte).toBe("string");
    });

    it("pushes waiting filters and projections to GET /mobile/pairings and loads only referenced participants", async () => {
      const futureIso = new Date(Date.now() + 3600 * 1000).toISOString();
      const pastIso = new Date(Date.now() - 3600 * 1000).toISOString();
      const mock = seedBase({
        mobile_pairing_grants: [
          {
            id: 3001,
            grantUid: "grant_waiting_01",
            participantId: 3,
            mode: "participant",
            clientType: "android",
            scopesJson: JSON.stringify(["schedule:read"]),
            tokenHash: "c".repeat(64),
            createdByUserId: -2, // Created by Secretary (participant id 2)
            expiresAt: futureIso,
            consumedAt: null,
            revokedAt: null,
            createdAt: "2026-10-10T10:00:00.000Z",
          },
          {
            id: 3002,
            grantUid: "grant_consumed_01",
            participantId: 4,
            mode: "participant",
            clientType: "android",
            scopesJson: JSON.stringify(["schedule:read"]),
            tokenHash: "d".repeat(64),
            createdByUserId: -1,
            expiresAt: futureIso,
            consumedAt: pastIso,
            revokedAt: null,
            createdAt: "2026-10-09T10:00:00.000Z",
          },
        ],
      });

      const grantListCalls: ListOpts[] = [];
      const participantListCalls: ListOpts[] = [];

      const origGrantList = mock.db.system.mobile_pairing_grants.list;
      mock.db.system.mobile_pairing_grants.list = async (opts?: ListOpts) => {
        grantListCalls.push(opts ?? {});
        return origGrantList(opts);
      };
      const origParticipantList = mock.db.system.participants.list;
      mock.db.system.participants.list = async (opts?: ListOpts) => {
        participantListCalls.push(opts ?? {});
        return origParticipantList(opts);
      };

      const res = await getMobilePairings(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/mobile/pairings",
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(res.status).toBe(200);
      const codes = readJson(res).codes as Record<string, unknown>[];
      expect(codes).toHaveLength(1);
      expect(codes[0]?.id).toBe("grant_waiting_01");
      expect(codes[0]?.participantName).toBe("Jordan Ellis");
      expect(codes[0]?.createdByName).toBe("Sam Secretary");

      expect(grantListCalls).toHaveLength(1);
      expect(grantListCalls[0]?.where).toMatchObject({
        consumedAt: { isNull: true },
        revokedAt: { isNull: true },
      });
      expect(typeof (grantListCalls[0]?.where?.expiresAt as Record<string, unknown>)?.gte).toBe("string");
      expect(grantListCalls[0]?.columns).toBeDefined();
      expect(grantListCalls[0]?.columns?.scopesJson).toBeUndefined();
      expect(grantListCalls[0]?.columns?.tokenHash).toBeUndefined();

      expect(participantListCalls).toHaveLength(1);
      const inIds = ((participantListCalls[0]?.where?.id as Record<string, unknown>)?.in as number[]) ?? [];
      expect([...inIds].sort((a, b) => a - b)).toEqual([2, 3]);
      expect(participantListCalls[0]?.columns).toBeDefined();
    });

    it("projects mobile_devices columns and chunks participant IN lookups to <=250 on admin and legacy device routes", async () => {
      const extraParticipants: Row[] = [];
      const extraDevices: Row[] = [];
      const nowIso = new Date().toISOString();
      const futureAccessIso = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      const neverRefreshIso = "9999-12-31T23:59:59.000Z";

      // Create 260 distinct participants + devices to verify chunking at <= 250
      for (let i = 0; i < 260; i += 1) {
        const pid = 100 + i;
        extraParticipants.push({
          id: pid,
          participantUid: `part_bulk_${String(i).padStart(3, "0")}`,
          displayName: `Bulk Publisher ${i}`,
          groupLabel: "Group 3",
          roleKind: "publisher",
          active: true,
          privacyNoticeRevisionAck: 1,
        });
        extraDevices.push({
          id: 4000 + i,
          deviceUid: `dev_bulk_${String(i).padStart(3, "0")}`,
          participantId: pid,
          mode: "participant",
          platform: "android",
          deviceName: `Bulk Phone ${i}`,
          appVersion: "1.2.0",
          publicKeySpkiB64: pubKey.spkiB64,
          scopesJson: JSON.stringify(["schedule:read"]),
          accessTokenHash: hashMobileSecret("mobile.access", `bulk_tok_${i}`, tokenKeyBuf),
          accessExpiresAt: futureAccessIso,
          refreshTokenHash: hashMobileSecret("mobile.refresh", `bulk_ref_${i}`, tokenKeyBuf),
          refreshExpiresAt: neverRefreshIso,
          inboxVersionTokenHash: hashMobileSecret("mobile.inbox-check", `bulk_ibx_${i}`, tokenKeyBuf),
          revokedAt: null,
          lastSeenAt: nowIso,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
      }

      const mock = seedBase({
        participants: extraParticipants,
        mobile_devices: extraDevices,
      });

      const deviceListCalls: ListOpts[] = [];
      const participantListCalls: ListOpts[] = [];
      const origDevList = mock.db.system.mobile_devices.list;
      mock.db.system.mobile_devices.list = async (opts?: ListOpts) => {
        if (opts?.orderBy) {
          deviceListCalls.push(opts);
        }
        return origDevList(opts);
      };
      const origPartList = mock.db.system.participants.list;
      mock.db.system.participants.list = async (opts?: ListOpts) => {
        participantListCalls.push(opts ?? {});
        return origPartList(opts);
      };

      // Admin format: GET /clm-mobile/v1/mobile/devices
      const adminRes = await getMobileDevices(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/mobile/devices",
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(adminRes.status).toBe(200);
      const adminDevices = readJsonAny(adminRes) as { id: string; participantName: string | null }[];
      expect(adminDevices).toHaveLength(264);
      expect(adminDevices.find((d) => d.id === "dev_bulk_259")?.participantName).toBe("Bulk Publisher 259");

      expect(deviceListCalls).toHaveLength(1);
      const adminCols = deviceListCalls[0]?.columns ?? {};
      expect(adminCols.publicKeySpkiB64).toBeUndefined();
      expect(adminCols.accessTokenHash).toBeUndefined();
      expect(adminCols.refreshTokenHash).toBeUndefined();
      expect(adminCols.inboxVersionTokenHash).toBeUndefined();
      expect(adminCols.pairingGrantId).toBeUndefined();
      expect(adminCols.scopesJson).toBe(true);
      expect(adminCols.appVersion).toBe(true);

      // 263 unique participant IDs -> 2 chunked IN queries, each <= 250
      expect(participantListCalls).toHaveLength(2);
      for (const call of participantListCalls) {
        const chunk = ((call.where?.id as Record<string, unknown>)?.in as number[]) ?? [];
        expect(chunk.length).toBeGreaterThan(0);
        expect(chunk.length).toBeLessThanOrEqual(250);
        expect(call.columns).toBeDefined();
      }

      // Legacy format: GET /clm-mobile/v1/devices
      deviceListCalls.length = 0;
      participantListCalls.length = 0;

      const legacyRes = await getLegacyDevices(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/devices",
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(legacyRes.status).toBe(200);
      const legacyBody = readJson(legacyRes);
      const legacyDevices = legacyBody.devices as { id: string; participantName: string | null }[];
      expect(legacyDevices).toHaveLength(264);
      expect(legacyDevices.find((d) => d.id === "dev_bulk_259")?.participantName).toBe("Bulk Publisher 259");

      expect(deviceListCalls).toHaveLength(1);
      const legacyCols = deviceListCalls[0]?.columns ?? {};
      expect(legacyCols.publicKeySpkiB64).toBeUndefined();
      expect(legacyCols.accessTokenHash).toBeUndefined();
      expect(legacyCols.refreshTokenHash).toBeUndefined();
      expect(legacyCols.inboxVersionTokenHash).toBeUndefined();
      expect(legacyCols.pairingGrantId).toBeUndefined();
      expect(legacyCols.scopesJson).toBeUndefined();
      expect(legacyCols.appVersion).toBeUndefined();
      expect(legacyCols.accessExpiresAt).toBeUndefined();
      expect(legacyCols.createdAt).toBeUndefined();

      expect(participantListCalls).toHaveLength(2);
      for (const call of participantListCalls) {
        const chunk = ((call.where?.id as Record<string, unknown>)?.in as number[]) ?? [];
        expect(chunk.length).toBeGreaterThan(0);
        expect(chunk.length).toBeLessThanOrEqual(250);
        expect(call.columns).toBeDefined();
      }
    });

    it("projects grants and loads active participants plus referenced inactive participants on GET connect-links", async () => {
      const futureIso = new Date(Date.now() + 3600 * 1000).toISOString();
      const mock = seedBase({
        mobile_pairing_grants: [
          {
            id: 5001,
            grantUid: "grant_for_inactive_01",
            participantId: 5, // Inactive Person (active: false)
            mode: "participant",
            clientType: "android",
            scopesJson: JSON.stringify(["schedule:read"]),
            tokenHash: "e".repeat(64),
            createdByUserId: -1,
            expiresAt: futureIso,
            consumedAt: null,
            revokedAt: null,
            createdAt: "2026-10-10T10:00:00.000Z",
          },
        ],
      });

      const grantListCalls: ListOpts[] = [];
      const participantListCalls: ListOpts[] = [];
      const origGrantList = mock.db.system.mobile_pairing_grants.list;
      mock.db.system.mobile_pairing_grants.list = async (opts?: ListOpts) => {
        grantListCalls.push(opts ?? {});
        return origGrantList(opts);
      };
      const origPartList = mock.db.system.participants.list;
      mock.db.system.participants.list = async (opts?: ListOpts) => {
        participantListCalls.push(opts ?? {});
        return origPartList(opts);
      };

      const res = await getMobileConnectLinks(
        makeSignedRequest({
          method: "GET",
          routePath: "/clm-mobile/v1/mobile/connect-links",
          deviceUid: "dev_coord_android",
          accessToken: coordToken,
          privateKey: coordKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );
      expect(res.status).toBe(200);
      const data = readJson(res);
      const people = data.people as { id: string }[];
      const links = data.links as { id: string; participantName: string | null; participantId: string | null }[];

      // Inactive person is NOT in active people list, but IS resolved on the historical grant
      expect(people.some((p) => p.id === "part_inactive_01")).toBe(false);
      expect(links).toHaveLength(1);
      expect(links[0]?.id).toBe("grant_for_inactive_01");
      expect(links[0]?.participantId).toBe("part_inactive_01");
      expect(links[0]?.participantName).toBe("Inactive Person");

      expect(grantListCalls).toHaveLength(1);
      expect(grantListCalls[0]?.columns).toBeDefined();
      expect(grantListCalls[0]?.columns?.scopesJson).toBeUndefined();
      expect(grantListCalls[0]?.columns?.tokenHash).toBeUndefined();

      expect(participantListCalls).toHaveLength(2);
      expect(participantListCalls[0]?.where).toEqual({ active: true });
      expect(participantListCalls[0]?.columns).toBeDefined();
      expect(participantListCalls[1]?.where).toEqual({ id: { in: [5] } });
      expect(participantListCalls[1]?.columns).toBeDefined();
    });
  });
});

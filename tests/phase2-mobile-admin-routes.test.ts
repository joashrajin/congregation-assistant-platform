import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCanonicalRequest, hashMobileSecret } from "../sp/lib/mobile-auth";
import { POST as postHallRota } from "../sp/app/clm-mobile/v1/hall-rota/route";
import { GET as getMobileParticipants } from "../sp/app/clm-mobile/v1/mobile/participants/route";
import { GET as getMobileDevices } from "../sp/app/clm-mobile/v1/mobile/devices/route";
import { DELETE as deleteMobileDevice } from "../sp/app/clm-mobile/v1/mobile/devices/[id]/route";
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
  columns?: Record<string, boolean>;
  orderBy?: Record<string, "asc" | "desc">;
  limit?: number;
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

  function makeTable(name: string) {
    return {
      list: async (opts?: ListOpts) => {
        let rows = (tables[name] ?? []).filter((r) => {
          if (!opts?.where) return true;
          return Object.entries(opts.where).every(([k, v]) => {
            if (v !== null && typeof v === "object" && !Array.isArray(v)) {
              const ops = v as Record<string, unknown>;
              if ("in" in ops && Array.isArray(ops.in) && !ops.in.includes(r[k])) return false;
              const val = String(r[k] ?? "");
              if ("gte" in ops && typeof ops.gte === "string" && val < ops.gte) return false;
              if ("lte" in ops && typeof ops.lte === "string" && val > ops.lte) return false;
              if ("lt" in ops && typeof ops.lt === "string" && !(val < ops.lt)) return false;
              return true;
            }
            return r[k] === v;
          });
        });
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
          const selectedKeys = Object.entries(opts.columns)
            .filter(([, enabled]) => Boolean(enabled))
            .map(([field]) => field);
          return sliced.map((r) => {
            const projected: Record<string, unknown> = {};
            for (const field of selectedKeys) {
              if (field in r) projected[field] = r[field];
            }
            return projected as Row;
          });
        }
        return sliced;
      },
      get: async (id: number) => (tables[name] ?? []).find((r) => r.id === id) ?? null,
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
      const clearableCount = 50;
      const noncesPerDevice = 12; // 600 total nonces > 500 page limit to exercise multi-page draining
      const extraDevices: Row[] = [];
      const extraNonces: Row[] = [];
      const extraSubs: Row[] = [];
      const clearableDeviceIds: number[] = [];
      const clearableUids: string[] = [];

      // Unauthorized revoked coordinator device (secretary caller must NOT clear it)
      extraDevices.push({
        id: 2000,
        deviceUid: "dev_coord_revoked_unauth",
        participantId: 1,
        mode: "admin",
        platform: "android",
        deviceName: "Revoked Coordinator Phone",
        appVersion: "1.2.0",
        publicKeySpkiB64: coordKey.spkiB64,
        scopesJson: JSON.stringify(["schedule:read"]),
        accessTokenHash: "h_unauth_acc",
        accessExpiresAt: "2025-01-01T00:00:00.000Z",
        refreshTokenHash: "h_unauth_ref",
        refreshExpiresAt: "2025-01-01T00:00:00.000Z",
        inboxVersionTokenHash: "h_unauth_ibx",
        revokedAt: "2025-01-02T00:00:00.000Z",
        lastSeenAt: "2025-01-01T00:00:00.000Z",
        createdAt: "2024-12-01T00:00:00.000Z",
      });
      extraNonces.push({
        id: 20000,
        deviceUid: "dev_coord_revoked_unauth",
        nonceHash: "n_unauth",
        expiresAt: "2025-01-02T00:00:00.000Z",
      });
      extraSubs.push({
        id: 21000,
        deviceId: 2000,
        deviceUid: "dev_coord_revoked_unauth",
        participantId: 1,
        endpoint: "https://push.example/unauth",
        p256dh: "p256dh_unauth_123456",
        authSecret: "auth_unauth_123456",
      });

      // Active participant device with nonce and push subscription (must remain intact)
      extraNonces.push({
        id: 20001,
        deviceUid: "dev_pub_android",
        nonceHash: "n_active_pub",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
      extraSubs.push({
        id: 21001,
        deviceId: 104,
        deviceUid: "dev_pub_android",
        participantId: 3,
        endpoint: "https://push.example/active-pub",
        p256dh: "p256dh_active_pub_123456",
        authSecret: "auth_active_pub_123456",
      });

      let nonceId = 30000;
      let subId = 40000;
      for (let i = 0; i < clearableCount; i += 1) {
        const deviceId = 2100 + i;
        const deviceUid = `dev_batch_clear_${String(i).padStart(2, "0")}`;
        clearableDeviceIds.push(deviceId);
        clearableUids.push(deviceUid);
        const isRevoked = i % 2 === 0;
        extraDevices.push({
          id: deviceId,
          deviceUid,
          participantId: 3,
          mode: "participant",
          platform: "android",
          deviceName: `Old Device ${i}`,
          appVersion: "1.0.0",
          publicKeySpkiB64: pubKey.spkiB64,
          scopesJson: JSON.stringify(["schedule:read"]),
          accessTokenHash: `h_acc_${i}`,
          accessExpiresAt: "2025-01-01T00:00:00.000Z",
          refreshTokenHash: `h_ref_${i}`,
          refreshExpiresAt: isRevoked ? "9999-12-31T23:59:59.000Z" : "2025-01-01T00:00:00.000Z",
          inboxVersionTokenHash: `h_ibx_${i}`,
          revokedAt: isRevoked ? "2025-01-02T00:00:00.000Z" : null,
          lastSeenAt: "2025-01-01T00:00:00.000Z",
          createdAt: "2024-12-01T00:00:00.000Z",
        });

        for (let n = 0; n < noncesPerDevice; n += 1) {
          extraNonces.push({
            id: nonceId++,
            deviceUid,
            nonceHash: `nonce_${i}_${n}`,
            expiresAt: "2025-01-02T00:00:00.000Z",
          });
        }

        extraSubs.push({
          id: subId++,
          deviceId,
          deviceUid,
          participantId: 3,
          endpoint: `https://push.example/clear/${i}`,
          p256dh: `p256dh_clear_${i}_123456`,
          authSecret: `auth_clear_${i}_123456`,
        });
      }

      const mock = seedBase({
        mobile_devices: extraDevices,
        mobile_request_nonces: extraNonces,
        push_subscriptions: extraSubs,
      });
      // Remove the 2 default seedBase disconnected devices so clearableCount is exact (50)
      mock.tables.mobile_devices = mock.tables.mobile_devices.filter(
        (d) => d.deviceUid !== "dev_old_revoked" && d.deviceUid !== "dev_old_expired",
      );

      let deviceListCalls = 0;
      let deviceListSawColumns = false;
      let nonceListCalls = 0;
      let pushSubListCalls = 0;

      const origDeviceList = mock.db.system.mobile_devices.list;
      mock.db.system.mobile_devices.list = async (opts?: ListOpts) => {
        if (opts?.limit === 500) {
          deviceListCalls += 1;
          deviceListSawColumns = Boolean(
            opts.columns?.id &&
              opts.columns?.deviceUid &&
              opts.columns?.mode &&
              opts.columns?.participantId &&
              opts.columns?.refreshExpiresAt &&
              opts.columns?.revokedAt,
          );
        }
        return origDeviceList(opts);
      };

      const origNonceList = mock.db.system.mobile_request_nonces.list;
      mock.db.system.mobile_request_nonces.list = async (opts?: ListOpts) => {
        if (opts?.where && typeof opts.where.deviceUid === "object" && opts.where.deviceUid !== null) {
          nonceListCalls += 1;
        }
        return origNonceList(opts);
      };

      const origPushSubList = mock.db.system.push_subscriptions.list;
      mock.db.system.push_subscriptions.list = async (opts?: ListOpts) => {
        pushSubListCalls += 1;
        return origPushSubList(opts);
      };

      const res = await postClearDisconnected(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/devices/clear-disconnected",
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: mock.db } as never,
      );

      expect(res.status).toBe(200);
      expect(readJson(res).cleared).toBe(clearableCount);

      // Verify column projection and drastically reduced batched list queries (not 50 per table)
      expect(deviceListCalls).toBe(1);
      expect(deviceListSawColumns).toBe(true);
      expect(nonceListCalls).toBe(2); // 600 nonces drained in 2 pages (500 + 100)
      expect(pushSubListCalls).toBe(1); // 50 push subscriptions fetched in 1 batched IN query

      // Verify all 50 clearable devices and their child rows were purged
      for (const uid of clearableUids) {
        expect(mock.tables.mobile_devices.some((d) => d.deviceUid === uid)).toBe(false);
        expect(mock.tables.mobile_request_nonces.some((n) => n.deviceUid === uid)).toBe(false);
        expect(mock.tables.push_subscriptions.some((s) => s.deviceUid === uid)).toBe(false);
      }

      // Verify audit events match all 50 cleared devices
      const clearAudits = mock.tables.audit_events.filter((e) => e.action === "mobile.device.clear");
      expect(clearAudits.length).toBe(clearableCount);
      const auditedTargetIds = clearAudits.map((e) => e.targetId).sort((a, b) => Number(a) - Number(b));
      expect(auditedTargetIds).toEqual(clearableDeviceIds);

      // Verify active, caller, and unauthorized devices + their child rows remain intact
      expect(mock.tables.mobile_devices.some((d) => d.deviceUid === "dev_coord_android")).toBe(true);
      expect(mock.tables.mobile_devices.some((d) => d.deviceUid === "dev_sec_android")).toBe(true);
      expect(mock.tables.mobile_devices.some((d) => d.deviceUid === "dev_pub_android")).toBe(true);
      expect(mock.tables.mobile_devices.some((d) => d.deviceUid === "dev_coord_revoked_unauth")).toBe(true);
      expect(mock.tables.mobile_request_nonces.some((n) => n.deviceUid === "dev_coord_revoked_unauth")).toBe(true);
      expect(mock.tables.mobile_request_nonces.some((n) => n.deviceUid === "dev_pub_android")).toBe(true);
      expect(mock.tables.push_subscriptions.some((s) => s.deviceUid === "dev_coord_revoked_unauth")).toBe(true);
      expect(mock.tables.push_subscriptions.some((s) => s.deviceUid === "dev_pub_android")).toBe(true);
    });

    it("returns cleared: 0 immediately without child queries when no devices are clearable, and isolates child cleanup errors", async () => {
      const emptyMock = seedBase();
      emptyMock.tables.mobile_devices = emptyMock.tables.mobile_devices.filter(
        (d) => d.deviceUid !== "dev_old_revoked" && d.deviceUid !== "dev_old_expired",
      );

      let childNonceCalls = 0;
      let childPushCalls = 0;
      const origEmptyNonceList = emptyMock.db.system.mobile_request_nonces.list;
      emptyMock.db.system.mobile_request_nonces.list = async (opts?: ListOpts) => {
        if (opts?.where && typeof opts.where.deviceUid === "object" && opts.where.deviceUid !== null) {
          childNonceCalls += 1;
        }
        return origEmptyNonceList(opts);
      };
      emptyMock.db.system.push_subscriptions.list = async () => {
        childPushCalls += 1;
        return [];
      };

      const emptyRes = await postClearDisconnected(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/devices/clear-disconnected",
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: emptyMock.db } as never,
      );
      expect(emptyRes.status).toBe(200);
      expect(readJson(emptyRes).cleared).toBe(0);
      expect(childNonceCalls).toBe(0);
      expect(childPushCalls).toBe(0);

      // Verify best-effort error isolation when child lookups/purges fail
      const failMock = seedBase({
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
            accessTokenHash: "h_old1",
            accessExpiresAt: "2024-01-01T00:00:00.000Z",
            refreshTokenHash: "h_old1r",
            refreshExpiresAt: "9999-12-31T23:59:59.000Z",
            inboxVersionTokenHash: "h_old1i",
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
            accessTokenHash: "h_old2",
            accessExpiresAt: "2024-01-01T00:00:00.000Z",
            refreshTokenHash: "h_old2r",
            refreshExpiresAt: "2024-06-01T00:00:00.000Z",
            inboxVersionTokenHash: "h_old2i",
            revokedAt: null,
            lastSeenAt: "2024-05-01T00:00:00.000Z",
            createdAt: "2024-01-02T00:00:00.000Z",
          },
        ],
        push_subscriptions: [
          {
            id: 302,
            deviceId: 201,
            deviceUid: "dev_old_revoked",
            participantId: 3,
            endpoint: "https://push.test/old",
            p256dh: "k_old",
            authSecret: "a_old",
          },
        ],
      });
      const origFailNonceList = failMock.db.system.mobile_request_nonces.list;
      failMock.db.system.mobile_request_nonces.list = async (opts?: ListOpts) => {
        if (opts?.where && typeof opts.where.deviceUid === "object" && opts.where.deviceUid !== null) {
          throw new Error("Simulated nonce list failure");
        }
        return origFailNonceList(opts);
      };
      failMock.db.system.push_subscriptions.purge = async () => {
        throw new Error("Simulated push subscription purge failure");
      };

      const failRes = await postClearDisconnected(
        makeSignedRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/mobile/devices/clear-disconnected",
          deviceUid: "dev_sec_android",
          accessToken: secToken,
          privateKey: secKey.privateKey,
        }) as never,
        { db: failMock.db } as never,
      );
      expect(failRes.status).toBe(200);
      expect(readJson(failRes).cleared).toBe(2);
      expect(failMock.tables.mobile_devices.some((d) => d.deviceUid === "dev_old_revoked")).toBe(false);
      expect(failMock.tables.mobile_devices.some((d) => d.deviceUid === "dev_old_expired")).toBe(false);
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
});

import {
  createECDH,
  createSign,
  generateKeyPairSync,
  randomBytes,
  type KeyObject,
} from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCanonicalRequest, hashMobileSecret } from "../sp/lib/mobile-auth";
import { setOutboundDnsResolver } from "../sp/lib/outbound-http";
import { GET as getPushStatus } from "../sp/app/clm-mobile/v1/push/status/route";
import {
  DELETE as deletePushSubscribe,
  POST as postPushSubscribe,
} from "../sp/app/clm-mobile/v1/push/subscribe/route";
import { PUT as putWebPushSubscription } from "../sp/app/clm-mobile/v1/web-push/subscription/route";
import { POST as postWebPushTest } from "../sp/app/clm-mobile/v1/web-push/test/route";
import { resolveNodeDnsRecords } from "./setup-outbound-dns";

type Row = Record<string, unknown> & { id: number };

function createMockDb(seed?: Partial<Record<string, Row[]>>) {
  const tables: Record<string, Row[]> = {
    workspace_settings: [...(seed?.workspace_settings ?? [])],
    participants: [...(seed?.participants ?? [])],
    mobile_devices: [...(seed?.mobile_devices ?? [])],
    mobile_request_nonces: [...(seed?.mobile_request_nonces ?? [])],
    push_subscriptions: [...(seed?.push_subscriptions ?? [])],
  };
  let nextId = 500;
  function makeTable(name: string) {
    return {
      list: async (opts?: { where?: Record<string, unknown>; limit?: number }) => {
        const rows = (tables[name] ?? []).filter((r) => {
          if (!opts?.where) return true;
          return Object.entries(opts.where).every(([k, v]) => r[k] === v);
        });
        return rows.slice(0, opts?.limit ?? rows.length);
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
  return { tables, system: new Proxy({}, { get: (_t, prop: string) => makeTable(prop) }) };
}

function makeQuery() {
  return {
    get: () => null,
    getAll: () => [] as string[],
    has: () => false,
    entries: () => [] as [string, string][],
  };
}

function signRequest(opts: {
  method: string;
  routePath: string;
  deviceId: string;
  token: string;
  privateKey: KeyObject;
  body?: string;
}) {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(12).toString("hex");
  const body = opts.body ?? "";
  const canonical = buildCanonicalRequest({
    method: opts.method,
    route: opts.routePath,
    query: {},
    body,
    timestamp: ts,
    nonce,
    token: opts.token,
  });
  const signer = createSign("SHA256");
  signer.update(canonical);
  signer.end();
  return {
    method: opts.method,
    path: opts.routePath,
    params: {},
    query: makeQuery(),
    body,
    headers: {
      authorization: `Bearer ${opts.token}`,
      "x-clm-device-id": opts.deviceId,
      "x-clm-timestamp": ts,
      "x-clm-nonce": nonce,
      "x-clm-signature": signer.sign(opts.privateKey).toString("base64url"),
    },
  };
}

function jsonBody(res: unknown): Record<string, unknown> {
  return JSON.parse((res as { body?: string }).body ?? "{}") as Record<string, unknown>;
}

describe("push notification status and subscribe endpoints", () => {
  const dataKeyHex = randomBytes(32).toString("hex");
  const tokenKeyHex = randomBytes(32).toString("hex");
  const tokenKeyBuf = Buffer.from(tokenKeyHex, "hex");
  const prevData = process.env.CLM_DATA_KEY;
  const prevToken = process.env.CLM_TOKEN_KEY;
  const prevPub = process.env.CLM_VAPID_PUBLIC_KEY;
  const prevPriv = process.env.CLM_VAPID_PRIVATE_KEY;

  beforeEach(() => {
    process.env.CLM_DATA_KEY = dataKeyHex;
    process.env.CLM_TOKEN_KEY = tokenKeyHex;
    delete process.env.CLM_VAPID_PUBLIC_KEY;
    delete process.env.CLM_VAPID_PRIVATE_KEY;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setOutboundDnsResolver(resolveNodeDnsRecords);
    if (prevData === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = prevData;
    if (prevToken === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = prevToken;
    if (prevPub === undefined) delete process.env.CLM_VAPID_PUBLIC_KEY;
    else process.env.CLM_VAPID_PUBLIC_KEY = prevPub;
    if (prevPriv === undefined) delete process.env.CLM_VAPID_PRIVATE_KEY;
    else process.env.CLM_VAPID_PRIVATE_KEY = prevPriv;
  });

  function setup() {
    const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const token = randomBytes(24).toString("hex");
    const db = createMockDb({
      workspace_settings: [
        {
          id: 1,
          singletonKey: "default",
          congregationName: "Riverside",
          privacyNoticeEnabled: false,
          privacyNoticeRevision: 0,
          privacyNoticeText: "",
          privacyNoticeButtonLabel: "OK",
        },
      ],
      participants: [
        {
          id: 10,
          participantUid: "p_demo",
          displayName: "Alex Morgan",
          groupLabel: "Group 1",
          roleKind: "publisher",
          active: true,
          privacyNoticeRevisionAck: 0,
        },
      ],
      mobile_devices: [
        {
          id: 100,
          deviceUid: "dev_demo",
          participantId: 10,
          mode: "participant",
          platform: "android",
          scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
          accessTokenHash: hashMobileSecret("mobile.access", token, tokenKeyBuf),
          refreshTokenHash: hashMobileSecret(
            "mobile.refresh",
            randomBytes(24).toString("hex"),
            tokenKeyBuf,
          ),
          publicKeySpkiB64: keys.publicKey
            .export({ type: "spki", format: "der" })
            .toString("base64"),
          accessExpiresAt: "2030-01-01 00:00:00",
          refreshExpiresAt: "2030-01-01 00:00:00",
          revokedAt: null,
          lastSeenAt: null,
        },
      ],
    });
    return { db, keys, token };
  }

  it("fails closed when VAPID keys are unset", async () => {
    const { db, keys, token } = setup();
    const ctx = { db } as never;

    const status = await getPushStatus(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/push/status",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
      }) as never,
      ctx,
    );
    expect(status.status).toBe(200);
    expect(jsonBody(status).vapidPublicKey).toBe("");
    expect(jsonBody(status).reportRemindersAvailable).toBe(false);
    expect(jsonBody(status).subscribed).toBe(false);

    const sub = await postPushSubscribe(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/push/subscribe",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
        body: JSON.stringify({
          endpoint: "https://push.example/send/demo",
          keys: {
            p256dh: randomBytes(32).toString("base64url"),
            auth: randomBytes(16).toString("base64url"),
          },
        }),
      }) as never,
      ctx,
    );
    expect(sub.status).toBe(503);
    expect(jsonBody(sub).code).toBe("clm_push_not_configured");
  });

  it("stores, reports, and deletes push subscriptions when VAPID keys are configured", async () => {
    process.env.CLM_VAPID_PUBLIC_KEY = randomBytes(32).toString("base64url");
    process.env.CLM_VAPID_PRIVATE_KEY = randomBytes(32).toString("base64url");

    const { db, keys, token } = setup();
    const ctx = { db } as never;

    const sub = await postPushSubscribe(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/push/subscribe",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
        body: JSON.stringify({
          endpoint: "https://push.example/send/demo",
          keys: {
            p256dh: randomBytes(32).toString("base64url"),
            auth: randomBytes(16).toString("base64url"),
          },
          notifyMessages: true,
          notifyAssignments: false,
          notifyInbox: true,
          notifyReports: true,
        }),
      }) as never,
      ctx,
    );
    expect(sub.status).toBe(200);
    expect(jsonBody(sub).subscribed).toBe(true);
    expect(jsonBody(sub).notifyAssignments).toBe(false);
    expect(jsonBody(sub).reportRemindersAvailable).toBe(true);

    const status = await getPushStatus(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/push/status",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
      }) as never,
      ctx,
    );
    expect(jsonBody(status).subscribed).toBe(true);
    expect(jsonBody(status).notifyReports).toBe(true);

    const del = await deletePushSubscribe(
      signRequest({
        method: "DELETE",
        routePath: "/clm-mobile/v1/push/subscribe",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
      }) as never,
      ctx,
    );
    expect(del.status).toBe(200);
    expect(jsonBody(del).subscribed).toBe(false);
  });

  it("rejects loopback, non-443, .localhost, and non-public endpoints with HTTP 400 on both subscribe routes", async () => {
    process.env.CLM_VAPID_PUBLIC_KEY = randomBytes(32).toString("base64url");
    process.env.CLM_VAPID_PRIVATE_KEY = randomBytes(32).toString("base64url");

    const { db, keys, token } = setup();
    const ctx = { db } as never;
    const validKeys = {
      p256dh: randomBytes(32).toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    };

    const invalidEndpoints = [
      "https://127.0.0.1/push-endpoint",
      "https://[::1]/push-endpoint",
      "https://push.example:8443/send/demo",
      "https://sub.localhost/push-endpoint",
      "https://localhost/push-endpoint",
      "https://169.254.169.254/latest/meta-data/",
      "https://10.0.0.1/push-endpoint",
      "https://user:pass@push.example/send/demo",
      "http://push.example/send/demo",
      "not-a-url",
    ];

    for (const endpoint of invalidEndpoints) {
      const legacyRes = await postPushSubscribe(
        signRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/push/subscribe",
          deviceId: "dev_demo",
          token,
          privateKey: keys.privateKey,
          body: JSON.stringify({ endpoint, keys: validKeys }),
        }) as never,
        ctx,
      );
      expect(legacyRes.status, `POST /push/subscribe ${endpoint}`).toBe(400);

      const webPushRes = await putWebPushSubscription(
        signRequest({
          method: "PUT",
          routePath: "/clm-mobile/v1/web-push/subscription",
          deviceId: "dev_demo",
          token,
          privateKey: keys.privateKey,
          body: JSON.stringify({ endpoint, keys: validKeys }),
        }) as never,
        ctx,
      );
      expect(webPushRes.status, `PUT /web-push/subscription ${endpoint}`).toBe(400);
    }

    expect(db.tables.push_subscriptions).toHaveLength(0);
  });

  it("allows POST /clm-mobile/v1/web-push/test when no DNS resolver is registered and blocks when a resolver returns a private IP", async () => {
    const vapidPair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const vapidPrivJwk = vapidPair.privateKey.export({ format: "jwk" }) as { d: string };
    const vapidPubJwk = vapidPair.publicKey.export({ format: "jwk" }) as { x: string; y: string };
    const vapidPubRaw = Buffer.concat([
      Buffer.from([0x04]),
      Buffer.from(vapidPubJwk.x, "base64url"),
      Buffer.from(vapidPubJwk.y, "base64url"),
    ]);
    process.env.CLM_VAPID_PUBLIC_KEY = vapidPubRaw.toString("base64url");
    process.env.CLM_VAPID_PRIVATE_KEY = vapidPrivJwk.d;

    const subscriber = createECDH("prime256v1");
    subscriber.generateKeys();

    setOutboundDnsResolver(null);
    const fetchSpy = vi.fn(async () => new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchSpy);

    const { db, keys, token } = setup();
    const ctx = { db } as never;

    const subRes = await putWebPushSubscription(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/web-push/subscription",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
        body: JSON.stringify({
          endpoint: "https://loopback-canary.example.test/push-endpoint",
          keys: {
            p256dh: subscriber.getPublicKey().toString("base64url"),
            auth: randomBytes(16).toString("base64url"),
          },
        }),
      }) as never,
      ctx,
    );
    expect(subRes.status).toBe(200);

    const okRes = await postWebPushTest(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/web-push/test",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
      }) as never,
      ctx,
    );
    expect(okRes.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // When a DNS resolver IS installed and resolves to a private IP, delivery is blocked before fetch.
    fetchSpy.mockClear();
    setOutboundDnsResolver(async () => ["127.0.0.1"]);
    const blockedRes = await postWebPushTest(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/web-push/test",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
      }) as never,
      ctx,
    );
    expect(blockedRes.status).toBe(502);
    expect(jsonBody(blockedRes).code).toBe("clm_push_delivery_failed");
    expect(fetchSpy).not.toHaveBeenCalled();

    // When an installed DNS resolver throws, delivery also fails closed before fetch.
    setOutboundDnsResolver(async () => {
      throw new Error("ENOTFOUND");
    });
    const dnsFailRes = await postWebPushTest(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/web-push/test",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
      }) as never,
      ctx,
    );
    expect(dnsFailRes.status).toBe(502);
    expect(jsonBody(dnsFailRes).code).toBe("clm_push_delivery_failed");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

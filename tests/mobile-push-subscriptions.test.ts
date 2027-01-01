import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCanonicalRequest, hashMobileSecret } from "../sp/lib/mobile-auth";
import {
  DELETE as deletePushSubscribe,
  POST as postPushSubscribe,
} from "../sp/app/clm-mobile/v1/push/subscribe/route";
import {
  DELETE as deleteWpSub,
  GET as getWpSub,
  PUT as putWpSub,
} from "../sp/app/clm-mobile/v1/web-push/subscription/route";
import { GET as getPushStatus } from "../sp/app/clm-mobile/v1/push/status/route";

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

describe("shared push subscription route handlers", () => {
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
    process.env.CLM_VAPID_PUBLIC_KEY = randomBytes(32).toString("base64url");
    process.env.CLM_VAPID_PRIVATE_KEY = randomBytes(32).toString("base64url");
  });

  afterEach(() => {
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

  it("enforces exact route method and path in canonical signature verification", async () => {
    const { db, keys, token } = setup();
    const ctx = { db } as never;
    const validBody = JSON.stringify({
      endpoint: "https://push.example/send/demo",
      keys: {
        p256dh: randomBytes(32).toString("base64url"),
        auth: randomBytes(16).toString("base64url"),
      },
    });

    // Signed for /clm-mobile/v1/push/subscribe POST, sent to /clm-mobile/v1/web-push/subscription PUT
    const wrongPut = await putWpSub(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/push/subscribe",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
        body: validBody,
      }) as never,
      ctx,
    );
    expect(wrongPut.status).toBe(401);
    expect(jsonBody(wrongPut).code).toBe("clm_mobile_auth_failed");

    // Signed for /clm-mobile/v1/web-push/subscription GET, sent to /clm-mobile/v1/push/status GET
    const wrongStatus = await getPushStatus(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/web-push/subscription",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
      }) as never,
      ctx,
    );
    expect(wrongStatus.status).toBe(401);
    expect(jsonBody(wrongStatus).code).toBe("clm_mobile_auth_failed");
  });

  it("validates payload shape, endpoint, and encryption keys identically", async () => {
    const { db, keys, token } = setup();
    const ctx = { db } as never;

    const cases = [
      { body: "[]", message: "Request body must be a JSON object." },
      {
        body: JSON.stringify({ endpoint: "http://insecure.example/push" }),
        message: "Push endpoint must be a valid HTTPS URL.",
      },
      {
        body: JSON.stringify({ endpoint: `https://push.example/${"a".repeat(1024)}` }),
        message: "Push endpoint must be a valid HTTPS URL.",
      },
      {
        body: JSON.stringify({ endpoint: "https://push.example/ok", keys: [] }),
        message: "Push subscription keys are required.",
      },
      {
        body: JSON.stringify({
          endpoint: "https://push.example/ok",
          keys: { p256dh: "short", auth: "short" },
        }),
        message: "Invalid push encryption keys.",
      },
    ];

    for (const tc of cases) {
      const postRes = await postPushSubscribe(
        signRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/push/subscribe",
          deviceId: "dev_demo",
          token,
          privateKey: keys.privateKey,
          body: tc.body,
        }) as never,
        ctx,
      );
      expect(postRes.status).toBe(400);
      expect(jsonBody(postRes).code).toBe("clm_invalid_request");
      expect(jsonBody(postRes).message).toBe(tc.message);

      const putRes = await putWpSub(
        signRequest({
          method: "PUT",
          routePath: "/clm-mobile/v1/web-push/subscription",
          deviceId: "dev_demo",
          token,
          privateKey: keys.privateKey,
          body: tc.body,
        }) as never,
        ctx,
      );
      expect(putRes.status).toBe(400);
      expect(jsonBody(putRes).code).toBe("clm_invalid_request");
      expect(jsonBody(putRes).message).toBe(tc.message);
    }
  });

  it("updates existing subscription in place, preserves default flags, and handles idempotent deletes", async () => {
    const { db, keys, token } = setup();
    const ctx = { db } as never;

    // Delete before any subscription exists is a 200 no-op
    const emptyDel = await deletePushSubscribe(
      signRequest({
        method: "DELETE",
        routePath: "/clm-mobile/v1/push/subscribe",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
      }) as never,
      ctx,
    );
    expect(emptyDel.status).toBe(200);
    expect(jsonBody(emptyDel)).toEqual({ subscribed: false });

    // Create with default flags via POST /push/subscribe
    const createRes = await postPushSubscribe(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/push/subscribe",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
        body: JSON.stringify({
          endpoint: "https://push.example/send/v1",
          keys: {
            p256dh: randomBytes(32).toString("base64url"),
            auth: randomBytes(16).toString("base64url"),
          },
        }),
      }) as never,
      ctx,
    );
    expect(createRes.status).toBe(200);
    expect(jsonBody(createRes)).toMatchObject({
      vapidPublicKey: process.env.CLM_VAPID_PUBLIC_KEY,
      subscribed: true,
      notifyMessages: true,
      notifyAssignments: true,
      notifyInbox: true,
      notifyReports: false,
      reportRemindersAvailable: true,
    });
    expect(db.tables.push_subscriptions).toHaveLength(1);
    const createdId = db.tables.push_subscriptions[0]!.id;

    // Update existing row via PUT /web-push/subscription
    const updateRes = await putWpSub(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/web-push/subscription",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
        body: JSON.stringify({
          endpoint: "https://push.example/send/v2",
          keys: {
            p256dh: randomBytes(32).toString("base64url"),
            auth: randomBytes(16).toString("base64url"),
          },
          notifyMessages: false,
          notifyReports: true,
        }),
      }) as never,
      ctx,
    );
    expect(updateRes.status).toBe(200);
    expect(db.tables.push_subscriptions).toHaveLength(1);
    expect(db.tables.push_subscriptions[0]!.id).toBe(createdId);
    expect(db.tables.push_subscriptions[0]!.endpoint).toBe("https://push.example/send/v2");

    // Verify status matches on both endpoints
    const statusA = await getPushStatus(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/push/status",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
      }) as never,
      ctx,
    );
    const statusB = await getWpSub(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/web-push/subscription",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
      }) as never,
      ctx,
    );
    expect(jsonBody(statusA)).toEqual(jsonBody(statusB));
    expect(jsonBody(statusA)).toMatchObject({
      subscribed: true,
      notifyMessages: false,
      notifyAssignments: true,
      notifyInbox: true,
      notifyReports: true,
      reportRemindersAvailable: true,
    });

    // Delete via DELETE /web-push/subscription
    const delRes = await deleteWpSub(
      signRequest({
        method: "DELETE",
        routePath: "/clm-mobile/v1/web-push/subscription",
        deviceId: "dev_demo",
        token,
        privateKey: keys.privateKey,
      }) as never,
      ctx,
    );
    expect(delRes.status).toBe(200);
    expect(jsonBody(delRes)).toEqual({ subscribed: false });
    expect(db.tables.push_subscriptions).toHaveLength(0);
  });
});

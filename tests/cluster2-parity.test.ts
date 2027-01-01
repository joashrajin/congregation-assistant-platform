import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildCanonicalRequest,
  hashMobileSecret,
  verifyMobileSignature,
} from "../sp/lib/mobile-auth";
import { GET as getManifest } from "../sp/app/app/manifest.webmanifest/route";
import { GET as getClientHtml } from "../sp/app/app/client/route";
import { GET as getClientJs } from "../sp/app/app/client.js/route";
import { GET as getSwJs } from "../sp/app/app/sw.js/route";
import { GET as getParticipants } from "../sp/app/clm-mobile/v1/participants/route";
import { GET as getSpeakers } from "../sp/app/clm-mobile/v1/public-talks/speakers/route";
import { GET as getDrafts } from "../sp/app/clm-mobile/v1/schedule-drafts/route";
import { POST as postPublishDraft } from "../sp/app/clm-mobile/v1/schedule-drafts/publish/route";
import {
  DELETE as deleteWpSub,
  GET as getWpSub,
  PUT as putWpSub,
} from "../sp/app/clm-mobile/v1/web-push/subscription/route";
import { POST as postWpTest } from "../sp/app/clm-mobile/v1/web-push/test/route";

type Row = Record<string, unknown> & { id: number };

function parseBody(res: unknown) {
  return JSON.parse((res as { body: string }).body);
}

function createMockDb(seed?: Partial<Record<string, Row[]>>) {
  const tables: Record<string, Row[]> = {
    workspace_settings: [...(seed?.workspace_settings ?? [])],
    participants: [...(seed?.participants ?? [])],
    mobile_devices: [...(seed?.mobile_devices ?? [])],
    mobile_request_nonces: [...(seed?.mobile_request_nonces ?? [])],
    public_talks: [...(seed?.public_talks ?? [])],
    schedule_draft_publications: [...(seed?.schedule_draft_publications ?? [])],
    push_subscriptions: [...(seed?.push_subscriptions ?? [])],
  };
  let nextId = 500;
  function makeTable(name: string) {
    return {
      list: async (opts?: { where?: Record<string, unknown>; limit?: number }) => {
        const rows = (tables[name] ?? []).filter((r) =>
          opts?.where ? Object.entries(opts.where).every(([k, v]) => r[k] === v) : true,
        );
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

function makeKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spkiB64 = (publicKey.export({ type: "spki", format: "der" }) as Buffer).toString("base64");
  return { privateKey, spkiB64 };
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

describe("Cluster 2 parity (drafts, directory, speakers, web-push aliases, and PWA)", () => {
  const origData = process.env.CLM_DATA_KEY;
  const origToken = process.env.CLM_TOKEN_KEY;
  const origPub = process.env.CLM_VAPID_PUBLIC_KEY;
  const origPriv = process.env.CLM_VAPID_PRIVATE_KEY;

  beforeEach(() => {
    delete process.env.CLM_VAPID_PUBLIC_KEY;
    delete process.env.CLM_VAPID_PRIVATE_KEY;
  });

  afterEach(() => {
    if (origData !== undefined) process.env.CLM_DATA_KEY = origData;
    else delete process.env.CLM_DATA_KEY;
    if (origToken !== undefined) process.env.CLM_TOKEN_KEY = origToken;
    else delete process.env.CLM_TOKEN_KEY;
    if (origPub !== undefined) process.env.CLM_VAPID_PUBLIC_KEY = origPub;
    else delete process.env.CLM_VAPID_PUBLIC_KEY;
    if (origPriv !== undefined) process.env.CLM_VAPID_PRIVATE_KEY = origPriv;
    else delete process.env.CLM_VAPID_PRIVATE_KEY;
  });

  it("serves installable PWA assets with strict CSP and no API caching in sw.js", async () => {
    const manifestRes = await getManifest();
    expect(manifestRes.status).toBe(200);
    expect(parseBody(manifestRes).start_url).toBe("/app");

    const htmlRes = (await getClientHtml()) as {
      status: number;
      headers: Record<string, string>;
      body: string;
    };
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(htmlRes.body).toContain("/app/client.js");

    const jsRes = (await getClientJs()) as { status: number; body: string };
    expect(jsRes.status).toBe(200);
    expect(jsRes.body).toContain("p1363ToDer");
    expect(jsRes.body).toContain("CLM-MOBILE-V1");
    expect(jsRes.body).not.toContain("innerHTML");

    const swRes = (await getSwJs()) as {
      status: number;
      headers: Record<string, string>;
      body: string;
    };
    expect(swRes.status).toBe(200);
    expect(swRes.headers["service-worker-allowed"]).toBe("/app");
    expect(swRes.body).toContain("/clm-mobile/");
  });

  it("verifies IEEE P1363 -> ASN.1 DER conversion matches verifyMobileSignature", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const spkiB64 = (publicKey.export({ type: "spki", format: "der" }) as Buffer).toString(
      "base64",
    );
    const canonical = buildCanonicalRequest({
      method: "GET",
      route: "/clm-mobile/v1/me",
      query: {},
      body: "",
      timestamp: "1767000000",
      nonce: "abc123nonce45678",
      token: "tok-example",
    });
    const signer = createSign("SHA256");
    signer.update(canonical);
    signer.end();
    const p1363 = signer.sign({ key: privateKey, dsaEncoding: "ieee-p1363" });
    expect(p1363.length).toBe(64);
    const derInt = (raw: Buffer) => {
      let i = 0;
      while (i < raw.length - 1 && raw[i] === 0) i += 1;
      const t = raw.subarray(i);
      return (t[0]! & 0x80) !== 0 ? Buffer.concat([Buffer.from([0]), t]) : t;
    };
    const r = derInt(p1363.subarray(0, 32));
    const s = derInt(p1363.subarray(32, 64));
    const der = Buffer.concat([
      Buffer.from([0x30, 2 + r.length + 2 + s.length, 0x02, r.length]),
      r,
      Buffer.from([0x02, s.length]),
      s,
    ]);
    expect(verifyMobileSignature(spkiB64, canonical, der.toString("base64url"))).toBe(true);
  });

  it("supports schedule drafts publish with optimistic token lock, participants gate, speakers, and web-push aliases", async () => {
    const dataKey = randomBytes(32).toString("hex");
    const tokenKeyHex = randomBytes(32).toString("hex");
    const tokenKeyBuf = Buffer.from(tokenKeyHex, "hex");
    process.env.CLM_DATA_KEY = dataKey;
    process.env.CLM_TOKEN_KEY = tokenKeyHex;

    const coordKeys = makeKeypair();
    const pubKeys = makeKeypair();
    const coordToken = randomBytes(24).toString("base64url");
    const pubToken = randomBytes(24).toString("base64url");
    const futureExp = "2099-01-01T00:00:00.000Z";

    const db = createMockDb({
      workspace_settings: [{ id: 1, singletonKey: "default", congregationName: "Riverside" }],
      participants: [
        {
          id: 1,
          participantUid: "part-coord",
          displayName: "Alex Example",
          roleKind: "coordinator",
          active: true,
          privacyNoticeRevisionAck: 0,
        },
        {
          id: 2,
          participantUid: "part-pub",
          displayName: "Sam Example",
          roleKind: "publisher",
          active: true,
          privacyNoticeRevisionAck: 0,
        },
      ],
      mobile_devices: [
        {
          id: 10,
          deviceUid: "dev-coord",
          participantId: 1,
          mode: "admin",
          platform: "android",
          scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
          publicKeySpkiB64: coordKeys.spkiB64,
          accessTokenHash: hashMobileSecret("mobile.access", coordToken, tokenKeyBuf),
          accessExpiresAt: futureExp,
          refreshExpiresAt: futureExp,
          revokedAt: null,
        },
        {
          id: 11,
          deviceUid: "dev-pub",
          participantId: 2,
          mode: "participant",
          platform: "android",
          scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
          publicKeySpkiB64: pubKeys.spkiB64,
          accessTokenHash: hashMobileSecret("mobile.access", pubToken, tokenKeyBuf),
          accessExpiresAt: futureExp,
          refreshExpiresAt: futureExp,
          revokedAt: null,
        },
      ],
      public_talks: [
        {
          id: 50,
          talkUid: "talk-draft-1",
          talkDate: "2027-02-07",
          speakerName: "Guest One",
          speakerCongregation: "Lakeside",
          isDraft: true,
        },
      ],
    });
    const ctx = { db } as never;
    const coord = { deviceId: "dev-coord", token: coordToken, privateKey: coordKeys.privateKey };
    const pub = { deviceId: "dev-pub", token: pubToken, privateKey: pubKeys.privateKey };

    // Participants directory restricted to admin
    expect(
      (
        await getParticipants(
          signRequest({ method: "GET", routePath: "/clm-mobile/v1/participants", ...pub }) as never,
          ctx,
        )
      ).status,
    ).toBe(403);
    const pList = await getParticipants(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/participants", ...coord }) as never,
      ctx,
    );
    expect(pList.status).toBe(200);
    expect(parseBody(pList).participants).toHaveLength(2);

    // Public talk speakers
    const spRes = await getSpeakers(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/public-talks/speakers",
        ...pub,
      }) as never,
      ctx,
    );
    expect(spRes.status).toBe(200);
    expect(parseBody(spRes).localSpeakers).toHaveLength(1);
    expect(parseBody(spRes).visitingSpeakers[0].name).toBe("Guest One");

    // Drafts GET + stale token conflict + publish
    const dRes = await getDrafts(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/schedule-drafts",
        ...coord,
      }) as never,
      ctx,
    );
    expect(dRes.status).toBe(200);
    const token = parseBody(dRes).drafts[0].stateToken;
    expect(
      (
        await postPublishDraft(
          signRequest({
            method: "POST",
            routePath: "/clm-mobile/v1/schedule-drafts/publish",
            body: JSON.stringify({
              kind: "publicTalks",
              month: "2027-02",
              expectedToken: "stale-token",
            }),
            ...coord,
          }) as never,
          ctx,
        )
      ).status,
    ).toBe(409);
    const pubRes = await postPublishDraft(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/schedule-drafts/publish",
        body: JSON.stringify({ kind: "publicTalks", month: "2027-02", expectedToken: token }),
        ...coord,
      }) as never,
      ctx,
    );
    expect(pubRes.status).toBe(200);
    expect(db.tables.public_talks[0]?.isDraft).toBe(false);

    // Non-admin coordinator cannot publish non-publicTalks drafts
    const coordPubDeviceKeys = makeKeypair();
    const coordPubToken = randomBytes(24).toString("base64url");
    db.tables.mobile_devices.push({
      id: 12,
      deviceUid: "dev-coord-part",
      participantId: 1,
      mode: "participant",
      platform: "android",
      scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
      publicKeySpkiB64: coordPubDeviceKeys.spkiB64,
      accessTokenHash: hashMobileSecret("mobile.access", coordPubToken, tokenKeyBuf),
      accessExpiresAt: futureExp,
      refreshExpiresAt: futureExp,
      revokedAt: null,
    });
    expect(
      (
        await postPublishDraft(
          signRequest({
            method: "POST",
            routePath: "/clm-mobile/v1/schedule-drafts/publish",
            body: JSON.stringify({ kind: "midweek", month: "2027-02" }),
            deviceId: "dev-coord-part",
            token: coordPubToken,
            privateKey: coordPubDeviceKeys.privateKey,
          }) as never,
          ctx,
        )
      ).status,
    ).toBe(403);

    // Web Push aliases fail closed without VAPID keys
    expect(
      (
        await putWpSub(
          signRequest({
            method: "PUT",
            routePath: "/clm-mobile/v1/web-push/subscription",
            body: JSON.stringify({
              endpoint: "https://fcm.googleapis.com/fcm/send/x",
              keys: { p256dh: "a".repeat(32), auth: "b".repeat(16) },
            }),
            ...pub,
          }) as never,
          ctx,
        )
      ).status,
    ).toBe(503);
    expect(
      (
        await postWpTest(
          signRequest({
            method: "POST",
            routePath: "/clm-mobile/v1/web-push/test",
            ...pub,
          }) as never,
          ctx,
        )
      ).status,
    ).toBe(503);

    // With VAPID keys set, PUT -> GET -> DELETE succeeds
    process.env.CLM_VAPID_PUBLIC_KEY = Buffer.alloc(65, 4).toString("base64url");
    process.env.CLM_VAPID_PRIVATE_KEY = randomBytes(32).toString("base64url");
    const putRes = await putWpSub(
      signRequest({
        method: "PUT",
        routePath: "/clm-mobile/v1/web-push/subscription",
        body: JSON.stringify({
          endpoint: "https://fcm.googleapis.com/fcm/send/test-endpoint",
          keys: {
            p256dh: Buffer.alloc(65, 4).toString("base64url"),
            auth: randomBytes(16).toString("base64url"),
          },
          notifyReports: true,
        }),
        ...pub,
      }) as never,
      ctx,
    );
    expect(putRes.status).toBe(200);
    const getSub = await getWpSub(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/web-push/subscription",
        ...pub,
      }) as never,
      ctx,
    );
    expect(parseBody(getSub).subscribed).toBe(true);
    expect(parseBody(getSub).notifyReports).toBe(true);
    const delSub = await deleteWpSub(
      signRequest({
        method: "DELETE",
        routePath: "/clm-mobile/v1/web-push/subscription",
        ...pub,
      }) as never,
      ctx,
    );
    expect(parseBody(delSub).subscribed).toBe(false);
  });
});

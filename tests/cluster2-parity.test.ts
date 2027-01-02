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

interface MockListOpts {
  where?: Record<string, unknown>;
  orderBy?: Record<string, "asc" | "desc">;
  limit?: number;
  columns?: Record<string, boolean>;
}

function matchesWhere(row: Row, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, v]) => {
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      const ops = v as Record<string, unknown>;
      if ("isNull" in ops && ops.isNull === true) {
        return row[k] === null || row[k] === undefined;
      }
      if ("gte" in ops && !(String(row[k] ?? "") >= String(ops.gte ?? ""))) return false;
      if ("lte" in ops && !(String(row[k] ?? "") <= String(ops.lte ?? ""))) return false;
      return true;
    }
    return row[k] === v;
  });
}

function projectRow(row: Row, columns?: Record<string, boolean>): Row {
  if (!columns) return { ...row };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(columns)) {
    if (v === true && k in row) out[k] = row[k];
  }
  return out as Row;
}

function createMockDb(
  seed?: Partial<Record<string, Row[]>>,
  hooks?: { updateDelayMs?: number },
) {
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
  const listCalls: { table: string; opts?: MockListOpts; returnedCount: number }[] = [];
  const updateStats = {
    publicTalksTotal: 0,
    publicTalksActive: 0,
    publicTalksMaxConcurrent: 0,
  };
  function makeTable(name: string) {
    return {
      list: async (opts?: MockListOpts) => {
        let rows = (tables[name] ?? []).filter((r) => matchesWhere(r, opts?.where));
        if (opts?.orderBy) {
          const [field, dir] = Object.entries(opts.orderBy)[0] ?? [];
          if (field) {
            rows = [...rows].sort((a, b) => {
              const av = String(a[field] ?? "");
              const bv = String(b[field] ?? "");
              return dir === "desc" ? bv.localeCompare(av) : av.localeCompare(bv);
            });
          }
        }
        const projected = rows
          .slice(0, opts?.limit ?? rows.length)
          .map((r) => projectRow(r, opts?.columns));
        listCalls.push({ table: name, opts, returnedCount: projected.length });
        return projected;
      },
      get: async (id: number) => (tables[name] ?? []).find((r) => r.id === id) ?? null,
      create: async (data: Record<string, unknown>) => {
        const row: Row = { id: ++nextId, ...data };
        if (!tables[name]) tables[name] = [];
        tables[name].push(row);
        return row;
      },
      update: async (id: number, patch: Record<string, unknown>) => {
        if (name === "public_talks") {
          updateStats.publicTalksTotal += 1;
          updateStats.publicTalksActive += 1;
          if (updateStats.publicTalksActive > updateStats.publicTalksMaxConcurrent) {
            updateStats.publicTalksMaxConcurrent = updateStats.publicTalksActive;
          }
        }
        try {
          if (name === "public_talks" && hooks?.updateDelayMs) {
            await new Promise((resolve) => setTimeout(resolve, hooks.updateDelayMs));
          }
          const list = tables[name] ?? [];
          const idx = list.findIndex((r) => r.id === id);
          if (idx < 0) throw new Error(`Missing row ${name}#${id}`);
          const updated = { ...list[idx], ...patch } as Row;
          list[idx] = updated;
          return updated;
        } finally {
          if (name === "public_talks") {
            updateStats.publicTalksActive -= 1;
          }
        }
      },
      purge: async (id: number) => {
        const list = tables[name] ?? [];
        const idx = list.findIndex((r) => r.id === id);
        if (idx >= 0) list.splice(idx, 1);
      },
    };
  }
  return {
    tables,
    listCalls,
    updateStats,
    system: new Proxy({}, { get: (_t, prop: string) => makeTable(prop) }),
  };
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

    const htmlRes = (await getClientHtml()) as { status: number; headers: Record<string, string>; body: string };
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(htmlRes.body).toContain("/app/client.js");

    const jsRes = (await getClientJs()) as { status: number; body: string };
    expect(jsRes.status).toBe(200);
    expect(jsRes.body).toContain("p1363ToDer");
    expect(jsRes.body).toContain("CLM-MOBILE-V1");
    expect(jsRes.body).not.toContain("innerHTML");

    const swRes = (await getSwJs()) as { status: number; headers: Record<string, string>; body: string };
    expect(swRes.status).toBe(200);
    expect(swRes.headers["service-worker-allowed"]).toBe("/app");
    expect(swRes.body).toContain("/clm-mobile/");
  });

  it("verifies IEEE P1363 -> ASN.1 DER conversion matches verifyMobileSignature", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const spkiB64 = (publicKey.export({ type: "spki", format: "der" }) as Buffer).toString("base64");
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
        { id: 1, participantUid: "part-coord", displayName: "Alex Example", roleKind: "coordinator", active: true, privacyNoticeRevisionAck: 0 },
        { id: 2, participantUid: "part-pub", displayName: "Sam Example", roleKind: "publisher", active: true, privacyNoticeRevisionAck: 0 },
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
        { id: 50, talkUid: "talk-draft-1", talkDate: "2027-02-07", speakerName: "Guest One", speakerCongregation: "Lakeside", isDraft: true },
      ],
    });
    const ctx = { db } as never;
    const coord = { deviceId: "dev-coord", token: coordToken, privateKey: coordKeys.privateKey };
    const pub = { deviceId: "dev-pub", token: pubToken, privateKey: pubKeys.privateKey };

    // Participants directory restricted to admin
    expect((await getParticipants(signRequest({ method: "GET", routePath: "/clm-mobile/v1/participants", ...pub }) as never, ctx)).status).toBe(403);
    const pList = await getParticipants(signRequest({ method: "GET", routePath: "/clm-mobile/v1/participants", ...coord }) as never, ctx);
    expect(pList.status).toBe(200);
    expect(parseBody(pList).participants).toHaveLength(2);

    // Public talk speakers
    const spRes = await getSpeakers(signRequest({ method: "GET", routePath: "/clm-mobile/v1/public-talks/speakers", ...pub }) as never, ctx);
    expect(spRes.status).toBe(200);
    expect(parseBody(spRes).localSpeakers).toHaveLength(1);
    expect(parseBody(spRes).visitingSpeakers[0].name).toBe("Guest One");

    // Drafts GET + stale token conflict + publish
    const dRes = await getDrafts(signRequest({ method: "GET", routePath: "/clm-mobile/v1/schedule-drafts", ...coord }) as never, ctx);
    expect(dRes.status).toBe(200);
    const token = parseBody(dRes).drafts[0].stateToken;
    expect(
      (await postPublishDraft(
        signRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/schedule-drafts/publish",
          body: JSON.stringify({ kind: "publicTalks", month: "2027-02", expectedToken: "stale-token" }),
          ...coord,
        }) as never,
        ctx,
      )).status,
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
      (await postPublishDraft(
        signRequest({
          method: "POST",
          routePath: "/clm-mobile/v1/schedule-drafts/publish",
          body: JSON.stringify({ kind: "midweek", month: "2027-02" }),
          deviceId: "dev-coord-part",
          token: coordPubToken,
          privateKey: coordPubDeviceKeys.privateKey,
        }) as never,
        ctx,
      )).status,
    ).toBe(403);

    // Web Push aliases fail closed without VAPID keys
    expect(
      (await putWpSub(
        signRequest({
          method: "PUT",
          routePath: "/clm-mobile/v1/web-push/subscription",
          body: JSON.stringify({ endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "a".repeat(32), auth: "b".repeat(16) } }),
          ...pub,
        }) as never,
        ctx,
      )).status,
    ).toBe(503);
    expect(
      (await postWpTest(signRequest({ method: "POST", routePath: "/clm-mobile/v1/web-push/test", ...pub }) as never, ctx)).status,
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
          keys: { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: randomBytes(16).toString("base64url") },
          notifyReports: true,
        }),
        ...pub,
      }) as never,
      ctx,
    );
    expect(putRes.status).toBe(200);
    const getSub = await getWpSub(signRequest({ method: "GET", routePath: "/clm-mobile/v1/web-push/subscription", ...pub }) as never, ctx);
    expect(parseBody(getSub).subscribed).toBe(true);
    expect(parseBody(getSub).notifyReports).toBe(true);
    const delSub = await deleteWpSub(signRequest({ method: "DELETE", routePath: "/clm-mobile/v1/web-push/subscription", ...pub }) as never, ctx);
    expect(parseBody(delSub).subscribed).toBe(false);
  });

  it("filters, orders, projects, and batches drafts and speakers beyond 300 historical talks", async () => {
    const dataKey = randomBytes(32).toString("hex");
    const tokenKeyHex = randomBytes(32).toString("hex");
    const tokenKeyBuf = Buffer.from(tokenKeyHex, "hex");
    process.env.CLM_DATA_KEY = dataKey;
    process.env.CLM_TOKEN_KEY = tokenKeyHex;

    const coordKeys = makeKeypair();
    const coordToken = randomBytes(24).toString("base64url");
    const futureExp = "2099-01-01T00:00:00.000Z";

    // Seed 320 historical published talks before recent drafts so an unfiltered 300-row scan would miss them
    const historicalTalks: Row[] = [];
    const startMs = Date.UTC(2020, 0, 5);
    for (let i = 0; i < 320; i += 1) {
      const dateStr = new Date(startMs + i * 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      historicalTalks.push({
        id: i + 1,
        talkUid: `talk-hist-${i + 1}`,
        talkDate: dateStr,
        title: `Historical Talk ${i + 1}`,
        speakerName: `Old Speaker ${i + 1}`,
        speakerCongregation: "Old Hall",
        notes: "Large unused note payload",
        isDraft: false,
      });
    }

    // 10 drafts in 2027-05 and 2 drafts in 2027-06
    const recentDrafts: Row[] = [];
    for (let d = 1; d <= 10; d += 1) {
      recentDrafts.push({
        id: 1000 + d,
        talkUid: `talk-draft-may-${d}`,
        talkDate: `2027-05-${String(d).padStart(2, "0")}`,
        title: `May Draft ${d}`,
        speakerName: d === 10 ? "Newest Visiting Speaker" : `May Speaker ${d}`,
        speakerCongregation: d === 10 ? "Northside" : "Valley",
        isDraft: true,
      });
    }
    recentDrafts.push(
      {
        id: 1101,
        talkUid: "talk-draft-jun-1",
        talkDate: "2027-06-06",
        title: "June Draft 1",
        speakerName: "June Speaker 1",
        speakerCongregation: "Eastside",
        isDraft: true,
      },
      {
        id: 1102,
        talkUid: "talk-draft-jun-2",
        talkDate: "2027-06-13",
        title: "June Draft 2",
        speakerName: "June Speaker 2",
        speakerCongregation: "Eastside",
        isDraft: true,
      },
    );

    const db = createMockDb(
      {
        participants: [
          { id: 1, participantUid: "part-coord", displayName: "Alex Example", roleKind: "coordinator", active: true, emailEncrypted: "enc-secret" },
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
        ],
        public_talks: [...historicalTalks, ...recentDrafts],
      },
      { updateDelayMs: 10 },
    );
    const ctx = { db } as never;
    const coord = { deviceId: "dev-coord", token: coordToken, privateKey: coordKeys.privateKey };

    // 1. GET /schedule-drafts finds both 2027-05 and 2027-06 drafts despite 320 older talks
    const draftsRes = await getDrafts(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/schedule-drafts", ...coord }) as never,
      ctx,
    );
    expect(draftsRes.status).toBe(200);
    const draftsBody = parseBody(draftsRes);
    expect(draftsBody.drafts).toHaveLength(2);
    expect(draftsBody.drafts[0]).toMatchObject({ kind: "publicTalks", month: "2027-05", waiting: 10 });
    expect(draftsBody.drafts[1]).toMatchObject({ kind: "publicTalks", month: "2027-06", waiting: 2 });

    const draftsTalkQuery = db.listCalls.find((c) => c.table === "public_talks");
    expect(draftsTalkQuery?.opts?.where).toEqual({ isDraft: true });
    expect(draftsTalkQuery?.opts?.orderBy).toEqual({ talkDate: "asc" });
    expect(draftsTalkQuery?.opts?.columns).toEqual({ talkDate: true, isDraft: true });

    const draftsPubQuery = db.listCalls.find((c) => c.table === "schedule_draft_publications");
    expect(draftsPubQuery?.opts?.columns).toEqual({
      draftKey: true,
      published: true,
      publishedAt: true,
      stateToken: true,
    });

    // 2. GET /public-talks/speakers orders by talkDate desc and projects columns
    db.listCalls.length = 0;
    const speakersRes = await getSpeakers(
      signRequest({ method: "GET", routePath: "/clm-mobile/v1/public-talks/speakers", ...coord }) as never,
      ctx,
    );
    expect(speakersRes.status).toBe(200);
    const speakersBody = parseBody(speakersRes);
    expect(speakersBody.visitingSpeakers[0]).toEqual({ name: "June Speaker 2", congregation: "Eastside" });
    expect(
      speakersBody.visitingSpeakers.some(
        (s: { name: string; congregation: string }) =>
          s.name === "Newest Visiting Speaker" && s.congregation === "Northside",
      ),
    ).toBe(true);

    const speakersTalkQuery = db.listCalls.find((c) => c.table === "public_talks");
    expect(speakersTalkQuery?.opts?.orderBy).toEqual({ talkDate: "desc" });
    expect(speakersTalkQuery?.opts?.columns).toEqual({
      speakerName: true,
      speakerCongregation: true,
    });
    const speakersPartQuery = db.listCalls.find((c) => c.table === "participants");
    expect(speakersPartQuery?.opts?.columns).toEqual({
      participantUid: true,
      displayName: true,
      roleKind: true,
    });

    // 3. POST /schedule-drafts/publish scopes by monthDateBounds and runs writes in bounded chunks of <= 4
    db.listCalls.length = 0;
    const mayToken = draftsBody.drafts[0].stateToken as string;
    const pubMayRes = await postPublishDraft(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/schedule-drafts/publish",
        body: JSON.stringify({ kind: "publicTalks", month: "2027-05", expectedToken: mayToken }),
        ...coord,
      }) as never,
      ctx,
    );
    expect(pubMayRes.status).toBe(200);
    expect(parseBody(pubMayRes).publishedCount).toBe(10);
    expect(db.updateStats.publicTalksTotal).toBe(10);
    expect(db.updateStats.publicTalksMaxConcurrent).toBeGreaterThan(1);
    expect(db.updateStats.publicTalksMaxConcurrent).toBeLessThanOrEqual(4);

    const publishTalkQuery = db.listCalls.find((c) => c.table === "public_talks");
    expect(publishTalkQuery?.opts?.where).toEqual({
      isDraft: true,
      talkDate: { gte: "2027-05-01", lte: "2027-05-31" },
    });
    expect(publishTalkQuery?.opts?.orderBy).toEqual({ talkDate: "asc" });
    expect(publishTalkQuery?.opts?.columns).toEqual({
      id: true,
      talkDate: true,
      isDraft: true,
    });

    // All 2027-05 drafts are published; 2027-06 drafts remain unpublished
    expect(
      db.tables.public_talks.filter((t) => String(t.talkDate).startsWith("2027-05") && t.isDraft === true),
    ).toHaveLength(0);
    expect(
      db.tables.public_talks.filter((t) => String(t.talkDate).startsWith("2027-06") && t.isDraft === true),
    ).toHaveLength(2);

    // 4. Publishing a month with zero drafts performs zero public_talks writes and still records publication
    const updatesBeforeZero = db.updateStats.publicTalksTotal;
    const pubZeroRes = await postPublishDraft(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/schedule-drafts/publish",
        body: JSON.stringify({ kind: "publicTalks", month: "2027-07" }),
        ...coord,
      }) as never,
      ctx,
    );
    expect(pubZeroRes.status).toBe(200);
    expect(parseBody(pubZeroRes).publishedCount).toBe(0);
    expect(db.updateStats.publicTalksTotal).toBe(updatesBeforeZero);
    expect(
      db.tables.schedule_draft_publications.some((r) => r.draftKey === "publicTalks|2027-07" && r.published === true),
    ).toBe(true);
  });
});

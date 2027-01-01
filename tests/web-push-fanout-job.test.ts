import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import type { SystemDb } from "spacepress/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCanonicalRequest, hashMobileSecret } from "../sp/lib/mobile-auth";
import type { PushSendResult, PushSubscriptionTarget } from "../sp/lib/web-push-sender";

const mockSend = vi.fn<
  (target: PushSubscriptionTarget, payload: Record<string, unknown>) => Promise<PushSendResult>
>();

vi.mock("../sp/lib/web-push-sender", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../sp/lib/web-push-sender")>();
  return {
    ...actual,
    sendWebPushNotification: (...args: Parameters<typeof actual.sendWebPushNotification>) =>
      mockSend(args[0], args[1]),
  };
});

import { POST as postAssignmentNotice } from "../sp/app/clm-mobile/v1/assignment-notices/route";
import { POST as postMessages } from "../sp/app/clm-mobile/v1/messages/route";
import { POST as postPublishDraft } from "../sp/app/clm-mobile/v1/schedule-drafts/publish/route";
import { webPushFanoutJob, type WebPushFanoutJobInput } from "../sp/web-push-fanout";

type Row = Record<string, unknown> & { id: number };

interface ListOpts {
  where?: Record<string, unknown>;
  orderBy?: Record<string, "asc" | "desc">;
  limit?: number;
  columns?: Record<string, boolean>;
}

function matchesWhere(row: Row, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    const val = row[key];
    if (cond !== null && typeof cond === "object" && !Array.isArray(cond)) {
      const ops = cond as Record<string, unknown>;
      if ("in" in ops && Array.isArray(ops.in) && !ops.in.includes(val)) return false;
      if ("gte" in ops && !(String(val ?? "") >= String(ops.gte ?? ""))) return false;
      if ("lte" in ops && !(String(val ?? "") <= String(ops.lte ?? ""))) return false;
      if ("lt" in ops && !(String(val ?? "") < String(ops.lt ?? ""))) return false;
      if (ops.isNull === true && val !== null && val !== undefined) return false;
    } else if (val !== cond) {
      return false;
    }
  }
  return true;
}

function createMockDb(seed?: Partial<Record<string, Row[]>>) {
  const tables: Record<string, Row[]> = {
    participants: [...(seed?.participants ?? [])],
    mobile_devices: [...(seed?.mobile_devices ?? [])],
    mobile_request_nonces: [...(seed?.mobile_request_nonces ?? [])],
    notices: [...(seed?.notices ?? [])],
    assignment_notices: [...(seed?.assignment_notices ?? [])],
    schedule_draft_publications: [...(seed?.schedule_draft_publications ?? [])],
    public_talks: [...(seed?.public_talks ?? [])],
    push_subscriptions: [...(seed?.push_subscriptions ?? [])],
  };
  const listCounts: Record<string, number> = {};
  const listCalls: Record<string, ListOpts[]> = {};
  let nextId = 1000;

  function makeTable(name: string) {
    return {
      list: async (opts?: ListOpts) => {
        listCounts[name] = (listCounts[name] ?? 0) + 1;
        if (!listCalls[name]) listCalls[name] = [];
        listCalls[name].push(opts ?? {});
        const rows = (tables[name] ?? []).filter((r) => matchesWhere(r, opts?.where));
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

  const system = new Proxy(
    {},
    {
      get: (_target, prop: string) => makeTable(prop),
    },
  );

  return {
    tables,
    listCounts,
    listCalls,
    system: system as unknown as SystemDb,
    ctx: { db: { system } } as never,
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
  query?: Record<string, string>;
}) {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(12).toString("hex");
  const body = opts.body ?? "";
  const queryEntries = Object.entries(opts.query ?? {});
  const canonical = buildCanonicalRequest({
    method: opts.method,
    route: opts.routePath,
    query: opts.query ?? {},
    body,
    timestamp: ts,
    nonce,
    token: opts.token,
  });
  const signer = createSign("SHA256");
  signer.update(canonical);
  signer.end();
  const signature = signer.sign(opts.privateKey).toString("base64url");
  return {
    method: opts.method,
    path: opts.routePath,
    params: {},
    query: {
      get: (name: string) => opts.query?.[name] ?? null,
      entries: () => queryEntries,
    },
    body,
    headers: {
      authorization: `Bearer ${opts.token}`,
      "x-clm-device-id": opts.deviceId,
      "x-clm-timestamp": ts,
      "x-clm-nonce": nonce,
      "x-clm-signature": signature,
    },
  };
}

function makeSubRow(overrides: Partial<Row> & { id: number; participantId: number }): Row {
  return {
    deviceUid: `dev_sub_${overrides.id}`,
    endpoint: `https://push.example.invalid/send/${overrides.id}`,
    p256dh: "B".repeat(87),
    authSecret: "A".repeat(22),
    notifyMessages: true,
    notifyAssignments: true,
    notifyInbox: true,
    notifyReports: false,
    ...overrides,
  };
}

const runWebPushJob = (
  webPushFanoutJob as unknown as {
    handler: (ctx: { db: SystemDb }, input: WebPushFanoutJobInput) => Promise<void>;
  }
).handler;

describe("webPushFanoutJob and mobile write route offloading", () => {
  const prevDataKey = process.env.CLM_DATA_KEY;
  const prevTokenKey = process.env.CLM_TOKEN_KEY;
  const prevPub = process.env.CLM_VAPID_PUBLIC_KEY;
  const prevPriv = process.env.CLM_VAPID_PRIVATE_KEY;
  let tokenKeyBuf: Buffer;

  beforeEach(() => {
    const dataKeyHex = randomBytes(32).toString("hex");
    const tokenKeyHex = randomBytes(32).toString("hex");
    process.env.CLM_DATA_KEY = dataKeyHex;
    process.env.CLM_TOKEN_KEY = tokenKeyHex;
    tokenKeyBuf = Buffer.from(tokenKeyHex, "hex");
    process.env.CLM_VAPID_PUBLIC_KEY = randomBytes(16).toString("base64url");
    process.env.CLM_VAPID_PRIVATE_KEY = randomBytes(16).toString("base64url");
    mockSend.mockReset();
    mockSend.mockResolvedValue({ ok: true, status: 201, gone: false, error: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = prevDataKey;
    if (prevTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = prevTokenKey;
    if (prevPub === undefined) delete process.env.CLM_VAPID_PUBLIC_KEY;
    else process.env.CLM_VAPID_PUBLIC_KEY = prevPub;
    if (prevPriv === undefined) delete process.env.CLM_VAPID_PRIVATE_KEY;
    else process.env.CLM_VAPID_PRIVATE_KEY = prevPriv;
  });

  function seedAuthDevices() {
    const adminKeys = makeKeypair();
    const adminToken = randomBytes(24).toString("base64url");
    const pubKeys = makeKeypair();
    const pubToken = randomBytes(24).toString("base64url");
    const futureExp = "2099-01-01T00:00:00.000Z";

    const db = createMockDb({
      participants: [
        { id: 1, displayName: "Coordinator", roleKind: "coordinator", groupLabel: "Group 1", active: true },
        { id: 2, displayName: "Elder Two", roleKind: "elder", groupLabel: "Group 2", active: true },
        { id: 3, displayName: "MS Three", roleKind: "ministerial_servant", groupLabel: "Group 1", active: true },
        { id: 4, displayName: "Publisher Four", roleKind: "publisher", groupLabel: "Group 2", active: true },
        { id: 5, displayName: "Inactive Elder", roleKind: "elder", groupLabel: "Group 1", active: false },
      ],
      mobile_devices: [
        {
          id: 10,
          deviceUid: "dev_admin",
          participantId: 1,
          mode: "admin",
          platform: "android",
          scopesJson: JSON.stringify(["assignments:self", "schedule:read", "session:self"]),
          publicKeySpkiB64: adminKeys.spkiB64,
          accessTokenHash: hashMobileSecret("mobile.access", adminToken, tokenKeyBuf),
          accessExpiresAt: futureExp,
          refreshExpiresAt: futureExp,
          revokedAt: null,
        },
        {
          id: 11,
          deviceUid: "dev_pub",
          participantId: 4,
          mode: "participant",
          platform: "android",
          scopesJson: JSON.stringify(["assignments:self", "schedule:read", "session:self"]),
          publicKeySpkiB64: pubKeys.spkiB64,
          accessTokenHash: hashMobileSecret("mobile.access", pubToken, tokenKeyBuf),
          accessExpiresAt: futureExp,
          refreshExpiresAt: futureExp,
          revokedAt: null,
        },
        {
          id: 12,
          deviceUid: "dev_elder",
          participantId: 2,
          mode: "participant",
          platform: "android",
          scopesJson: JSON.stringify(["assignments:self", "schedule:read", "session:self"]),
          revokedAt: null,
        },
        {
          id: 13,
          deviceUid: "dev_ms",
          participantId: 3,
          mode: "participant",
          platform: "android",
          scopesJson: JSON.stringify(["assignments:self", "schedule:read", "session:self"]),
          revokedAt: null,
        },
      ],
      push_subscriptions: [
        makeSubRow({ id: 101, participantId: 1, deviceUid: "dev_admin" }),
        makeSubRow({ id: 102, participantId: 2, deviceUid: "dev_elder" }),
        makeSubRow({ id: 103, participantId: 3, deviceUid: "dev_ms" }),
        makeSubRow({ id: 104, participantId: 4, deviceUid: "dev_pub" }),
      ],
    });

    return {
      db,
      admin: { deviceId: "dev_admin", token: adminToken, privateKey: adminKeys.privateKey },
      pub: { deviceId: "dev_pub", token: pubToken, privateKey: pubKeys.privateKey },
    };
  }

  it("POST /clm-mobile/v1/messages enqueues webPushFanoutJob once, queries participants only once for non-all audience, and does not send inline", async () => {
    const { db, admin } = seedAuthDevices();
    const enqueueSpy = vi.spyOn(webPushFanoutJob, "enqueue").mockResolvedValue({ id: "job-1" } as never);

    const res = await postMessages(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/messages",
        query: { board: "1" },
        body: JSON.stringify({
          title: "Elders Note",
          body: "Please review agenda.",
          audienceType: "elders",
        }),
        ...admin,
      }) as never,
      db.ctx,
    );

    expect(res.status).toBe(201);
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
    const jobInput = enqueueSpy.mock.calls[0]?.[0] as WebPushFanoutJobInput;
    expect(jobInput.category).toBe("messages");
    expect(jobInput.excludeDeviceUid).toBe("dev_admin");
    expect(jobInput.targetScope).toEqual({
      kind: "notice_audience",
      audienceType: "elders",
      audienceGroupLabel: null,
    });
    expect(jobInput.payload.type).toBe("messages");
    expect(mockSend).not.toHaveBeenCalled();
    expect(db.listCounts.push_subscriptions ?? 0).toBe(0);
    // participants.list is called ONLY once (for groups), NOT twice
    expect(db.listCounts.participants).toBe(1);
  });

  it("POST /clm-mobile/v1/assignment-notices enqueues webPushFanoutJob once without scanning participants/admin devices or sending inline", async () => {
    const { db, pub } = seedAuthDevices();
    const enqueueSpy = vi.spyOn(webPushFanoutJob, "enqueue").mockResolvedValue({ id: "job-2" } as never);

    const res = await postAssignmentNotice(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/assignment-notices",
        body: JSON.stringify({
          kind: "midweek",
          target: "meeting:part-1",
          reason: "Traveling",
        }),
        ...pub,
      }) as never,
      db.ctx,
    );

    expect(res.status).toBe(201);
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
    const jobInput = enqueueSpy.mock.calls[0]?.[0] as WebPushFanoutJobInput;
    expect(jobInput.category).toBe("inbox");
    expect(jobInput.excludeDeviceUid).toBe("dev_pub");
    expect(jobInput.targetScope).toEqual({ kind: "assignment_notice_managers" });
    expect(jobInput.payload.type).toBe("inbox");
    expect(mockSend).not.toHaveBeenCalled();
    expect(db.listCounts.push_subscriptions ?? 0).toBe(0);
    expect(db.listCounts.participants ?? 0).toBe(0);
    // mobile_devices.list is only called once by requireMobileAuth (not for admin manager scan)
    expect(db.listCounts.mobile_devices).toBe(1);
  });

  it("POST /clm-mobile/v1/schedule-drafts/publish enqueues webPushFanoutJob once and does not send inline", async () => {
    const { db, admin } = seedAuthDevices();
    const enqueueSpy = vi.spyOn(webPushFanoutJob, "enqueue").mockResolvedValue({ id: "job-3" } as never);

    const res = await postPublishDraft(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/schedule-drafts/publish",
        body: JSON.stringify({
          kind: "midweek",
          month: "2027-03",
        }),
        ...admin,
      }) as never,
      db.ctx,
    );

    expect(res.status).toBe(200);
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
    const jobInput = enqueueSpy.mock.calls[0]?.[0] as WebPushFanoutJobInput;
    expect(jobInput.category).toBe("assignments");
    expect(jobInput.excludeDeviceUid).toBe("dev_admin");
    expect(jobInput.targetScope).toEqual({ kind: "all" });
    expect(jobInput.payload.tag).toBe("clm-schedule-midweek-2027-03");
    expect(mockSend).not.toHaveBeenCalled();
    expect(db.listCounts.push_subscriptions ?? 0).toBe(0);
  });

  it("skips enqueueing on all three routes when VAPID is not configured, and succeeds best-effort when enqueue rejects", async () => {
    delete process.env.CLM_VAPID_PUBLIC_KEY;
    delete process.env.CLM_VAPID_PRIVATE_KEY;

    const { db, admin, pub } = seedAuthDevices();
    const enqueueSpy = vi.spyOn(webPushFanoutJob, "enqueue").mockResolvedValue({ id: "noop" } as never);

    const mRes = await postMessages(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/messages",
        body: JSON.stringify({ title: "Hi", body: "No VAPID", audienceType: "all" }),
        ...admin,
      }) as never,
      db.ctx,
    );
    const anRes = await postAssignmentNotice(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/assignment-notices",
        body: JSON.stringify({ kind: "midweek", target: "meeting:part-2" }),
        ...pub,
      }) as never,
      db.ctx,
    );
    const pubRes = await postPublishDraft(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/schedule-drafts/publish",
        body: JSON.stringify({ kind: "midweek", month: "2027-04" }),
        ...admin,
      }) as never,
      db.ctx,
    );

    expect(mRes.status).toBe(201);
    expect(anRes.status).toBe(201);
    expect(pubRes.status).toBe(200);
    expect(enqueueSpy).not.toHaveBeenCalled();

    // Now configure VAPID and make enqueue throw — all three routes must still succeed
    process.env.CLM_VAPID_PUBLIC_KEY = randomBytes(16).toString("base64url");
    process.env.CLM_VAPID_PRIVATE_KEY = randomBytes(16).toString("base64url");
    enqueueSpy.mockRejectedValue(new Error("queue_unavailable"));

    const mRes2 = await postMessages(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/messages",
        body: JSON.stringify({ title: "Hi", body: "Queue down", audienceType: "all" }),
        ...admin,
      }) as never,
      db.ctx,
    );
    const anRes2 = await postAssignmentNotice(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/assignment-notices",
        body: JSON.stringify({ kind: "midweek", target: "meeting:part-3" }),
        ...pub,
      }) as never,
      db.ctx,
    );
    const pubRes2 = await postPublishDraft(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/schedule-drafts/publish",
        body: JSON.stringify({ kind: "midweek", month: "2027-05" }),
        ...admin,
      }) as never,
      db.ctx,
    );

    expect(mRes2.status).toBe(201);
    expect(anRes2.status).toBe(201);
    expect(pubRes2.status).toBe(200);
    expect(enqueueSpy).toHaveBeenCalledTimes(3);
  });

  it("webPushFanoutJob resolves notice_audience (elders, group) and filters subscriptions at DB layer", async () => {
    const { db } = seedAuthDevices();

    await runWebPushJob(
      { db: db.system },
      {
        category: "messages",
        excludeDeviceUid: "dev_admin",
        targetScope: {
          kind: "notice_audience",
          audienceType: "elders",
          audienceGroupLabel: null,
        },
        payload: {
          type: "messages",
          tag: "clm-notice-1",
          title: "New notice",
          body: "Open the app to read the latest notice.",
          url: "/app",
        },
      },
    );

    // Active elders/coordinators are participants 1 and 2; dev_admin (participant 1) is excluded -> only 102
    expect(mockSend.mock.calls.map((c) => c[0].endpoint)).toEqual([
      "https://push.example.invalid/send/102",
    ]);
    const subQuery = db.listCalls.push_subscriptions?.[0];
    expect(subQuery?.where).toEqual({
      notifyMessages: true,
      participantId: { in: [1, 2] },
    });

    // Now test group audience ("Group 2" -> participants 2 and 4)
    mockSend.mockClear();
    await runWebPushJob(
      { db: db.system },
      {
        category: "messages",
        targetScope: {
          kind: "notice_audience",
          audienceType: "group",
          audienceGroupLabel: "Group 2",
        },
        payload: {
          type: "messages",
          tag: "clm-notice-2",
          title: "New notice",
          body: "Open the app to read the latest notice.",
          url: "/app",
        },
      },
    );

    expect(mockSend.mock.calls.map((c) => c[0].endpoint)).toEqual([
      "https://push.example.invalid/send/102",
      "https://push.example.invalid/send/104",
    ]);
  });

  it("webPushFanoutJob resolves assignment_notice_managers (roles union non-revoked admin devices, deduplicated)", async () => {
    const db = createMockDb({
      participants: [
        { id: 1, roleKind: "coordinator", active: true },
        { id: 2, roleKind: "elder", active: true },
        { id: 3, roleKind: "secretary", active: true },
        { id: 4, roleKind: "publisher", active: true },
        { id: 5, roleKind: "publisher", active: true },
        { id: 6, roleKind: "elder", active: false },
      ],
      mobile_devices: [
        // Duplicate of participant 1 (already coordinator)
        { id: 20, deviceUid: "dev_1", participantId: 1, mode: "admin", revokedAt: null },
        // Active participant devices for role-based managers 2 and 3
        { id: 23, deviceUid: "dev_2", participantId: 2, mode: "participant", revokedAt: null },
        { id: 24, deviceUid: "dev_3", participantId: 3, mode: "participant", revokedAt: null },
        // Active admin device for publisher 4 -> included
        { id: 21, deviceUid: "dev_4", participantId: 4, mode: "admin", revokedAt: null },
        // Revoked admin device for publisher 5 -> excluded
        { id: 22, deviceUid: "dev_5", participantId: 5, mode: "admin", revokedAt: "2026-01-01T00:00:00Z" },
      ],
      push_subscriptions: [
        makeSubRow({ id: 201, participantId: 1, deviceUid: "dev_1" }),
        makeSubRow({ id: 202, participantId: 2, deviceUid: "dev_2" }),
        makeSubRow({ id: 203, participantId: 3, deviceUid: "dev_3" }),
        makeSubRow({ id: 204, participantId: 4, deviceUid: "dev_4" }),
        makeSubRow({ id: 205, participantId: 5, deviceUid: "dev_5" }),
        makeSubRow({ id: 206, participantId: 6, deviceUid: "dev_6" }),
      ],
    });

    await runWebPushJob(
      { db: db.system },
      {
        category: "inbox",
        excludeDeviceUid: "dev_1",
        targetScope: { kind: "assignment_notice_managers" },
        payload: {
          type: "inbox",
          tag: "clm-inbox-1",
          title: "New publisher request",
          body: "Open the app to review a new assignment notice.",
          url: "/app",
        },
      },
    );

    // Eligible managers: 1, 2, 3 (by role) + 4 (non-revoked admin device). 1 is excluded by excludeDeviceUid.
    // 5 (revoked admin) and 6 (inactive elder) are excluded.
    expect(mockSend.mock.calls.map((c) => c[0].endpoint)).toEqual([
      "https://push.example.invalid/send/202",
      "https://push.example.invalid/send/203",
      "https://push.example.invalid/send/204",
    ]);
    const subQuery = db.listCalls.push_subscriptions?.[0];
    expect(subQuery?.where).toEqual({
      notifyInbox: true,
      participantId: { in: [1, 2, 3, 4] },
    });
  });

  it("webPushFanoutJob returns immediately with zero DB reads when VAPID is unconfigured", async () => {
    delete process.env.CLM_VAPID_PUBLIC_KEY;
    delete process.env.CLM_VAPID_PRIVATE_KEY;

    const { db } = seedAuthDevices();
    await runWebPushJob(
      { db: db.system },
      {
        category: "assignments",
        targetScope: { kind: "all" },
        payload: {
          type: "assignments",
          tag: "clm-schedule-midweek-2027-03",
          title: "Schedule updated",
          body: "The 2027-03 schedule has been published.",
          url: "/app",
        },
      },
    );

    expect(db.listCounts.participants ?? 0).toBe(0);
    expect(db.listCounts.mobile_devices ?? 0).toBe(0);
    expect(db.listCounts.push_subscriptions ?? 0).toBe(0);
    expect(mockSend).not.toHaveBeenCalled();
  });
});

import { randomBytes } from "node:crypto";
import type { Db } from "spacepress/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PushSendResult,
  PushSubscriptionTarget,
  VapidConfig,
  WebPushDeliveryContext,
} from "../sp/lib/web-push-sender";

const mockSend = vi.fn<
  (
    target: PushSubscriptionTarget,
    payload: Record<string, unknown>,
    vapidOverride?: VapidConfig,
    deliveryContext?: WebPushDeliveryContext,
  ) => Promise<PushSendResult>
>();

vi.mock("../sp/lib/web-push-sender", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../sp/lib/web-push-sender")>();
  return {
    ...actual,
    sendWebPushNotification: (...args: Parameters<typeof actual.sendWebPushNotification>) =>
      mockSend(args[0], args[1], args[2], args[3]),
  };
});

import { fanOutWebPush, purgePushSubscriptions } from "../sp/lib/web-push-fanout";

interface SubRow {
  id: number;
  deviceUid: string;
  participantId: number;
  endpoint: string;
  p256dh: string;
  authSecret: string;
  notifyMessages: boolean;
  notifyAssignments: boolean;
  notifyInbox: boolean;
  notifyReports: boolean;
}

interface DeviceRow {
  deviceUid: string;
  revokedAt?: string | null;
}

interface ParticipantRow {
  id: number;
  active: boolean;
}

function makeSub(overrides: Partial<SubRow> & { id: number }): SubRow {
  return {
    deviceUid: `dev_${overrides.id}`,
    participantId: overrides.id,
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

function makeDb(
  initial: SubRow[],
  overrides?: {
    devices?: DeviceRow[];
    participants?: ParticipantRow[];
  },
) {
  const rows = [...initial];
  const devices: DeviceRow[] =
    overrides?.devices ??
    initial.map((s) => ({
      deviceUid: s.deviceUid,
      revokedAt: null,
    }));
  const participants: ParticipantRow[] =
    overrides?.participants ??
    Array.from(new Set(initial.map((s) => s.participantId))).map((id) => ({
      id,
      active: true,
    }));

  const list = vi.fn(
    async (opts?: { where?: Record<string, unknown>; limit?: number }) => {
      const filtered = rows.filter((r) => {
        if (!opts?.where) return true;
        const rec = r as unknown as Record<string, unknown>;
        return Object.entries(opts.where).every(([k, v]) => {
          if (v !== null && typeof v === "object" && "in" in v) {
            const arr = (v as { in?: unknown }).in;
            return Array.isArray(arr) && arr.includes(rec[k]);
          }
          return rec[k] === v;
        });
      });
      return filtered.slice(0, opts?.limit ?? filtered.length);
    },
  );
  const purge = vi.fn(async (id: number) => {
    const idx = rows.findIndex((r) => r.id === id);
    if (idx >= 0) rows.splice(idx, 1);
  });
  const listDevices = vi.fn(
    async (opts?: {
      where?: Record<string, unknown>;
      limit?: number;
      columns?: Record<string, boolean>;
    }) => {
      const filtered = devices.filter((d) => {
        if (!opts?.where) return true;
        const rec = d as unknown as Record<string, unknown>;
        return Object.entries(opts.where).every(([k, v]) => {
          if (v !== null && typeof v === "object" && !Array.isArray(v)) {
            const ops = v as Record<string, unknown>;
            if ("in" in ops && Array.isArray(ops.in) && !ops.in.includes(rec[k])) return false;
            if (ops.isNull === true && rec[k] !== null && rec[k] !== undefined && rec[k] !== "") {
              return false;
            }
            return true;
          }
          return rec[k] === v;
        });
      });
      return filtered.slice(0, opts?.limit ?? filtered.length);
    },
  );
  const listParticipants = vi.fn(
    async (opts?: {
      where?: Record<string, unknown>;
      limit?: number;
      columns?: Record<string, boolean>;
    }) => {
      const filtered = participants.filter((p) => {
        if (!opts?.where) return true;
        const rec = p as unknown as Record<string, unknown>;
        return Object.entries(opts.where).every(([k, v]) => {
          if (v !== null && typeof v === "object" && !Array.isArray(v)) {
            const ops = v as Record<string, unknown>;
            if ("in" in ops && Array.isArray(ops.in) && !ops.in.includes(rec[k])) return false;
            if (ops.isNull === true && rec[k] !== null && rec[k] !== undefined) return false;
            return true;
          }
          return rec[k] === v;
        });
      });
      return filtered.slice(0, opts?.limit ?? filtered.length);
    },
  );
  const db = {
    system: {
      push_subscriptions: {
        list,
        purge,
      },
      mobile_devices: {
        list: listDevices,
      },
      participants: {
        list: listParticipants,
      },
    },
  } as unknown as Db;
  return { db, rows, list, purge, listDevices, listParticipants };
}

describe("fanOutWebPush", () => {
  const prevPub = process.env.CLM_VAPID_PUBLIC_KEY;
  const prevPriv = process.env.CLM_VAPID_PRIVATE_KEY;

  beforeEach(() => {
    mockSend.mockReset();
    mockSend.mockResolvedValue({ ok: true, status: 201, gone: false, error: null });
    process.env.CLM_VAPID_PUBLIC_KEY = randomBytes(16).toString("base64url");
    process.env.CLM_VAPID_PRIVATE_KEY = randomBytes(16).toString("base64url");
  });

  afterEach(() => {
    if (prevPub === undefined) delete process.env.CLM_VAPID_PUBLIC_KEY;
    else process.env.CLM_VAPID_PUBLIC_KEY = prevPub;
    if (prevPriv === undefined) delete process.env.CLM_VAPID_PRIVATE_KEY;
    else process.env.CLM_VAPID_PRIVATE_KEY = prevPriv;
  });

  it("skips immediately with zero DB reads when VAPID is not configured", async () => {
    delete process.env.CLM_VAPID_PUBLIC_KEY;
    delete process.env.CLM_VAPID_PRIVATE_KEY;
    const { db, list, purge } = makeDb([makeSub({ id: 1 })]);

    const res = await fanOutWebPush(db, {
      category: "messages",
      payload: { type: "messages" },
    });

    expect(res).toEqual({ sent: 0, skipped: true, purged: 0, failed: 0 });
    expect(list).not.toHaveBeenCalled();
    expect(purge).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("filters subscriptions by category flag", async () => {
    const { db } = makeDb([
      makeSub({
        id: 1,
        notifyMessages: true,
        notifyAssignments: false,
        notifyInbox: false,
        notifyReports: false,
      }),
      makeSub({
        id: 2,
        notifyMessages: false,
        notifyAssignments: true,
        notifyInbox: false,
        notifyReports: false,
      }),
      makeSub({
        id: 3,
        notifyMessages: false,
        notifyAssignments: false,
        notifyInbox: true,
        notifyReports: false,
      }),
      makeSub({
        id: 4,
        notifyMessages: false,
        notifyAssignments: false,
        notifyInbox: false,
        notifyReports: true,
      }),
    ]);

    for (const [category, expectedId] of [
      ["messages", 1],
      ["assignments", 2],
      ["inbox", 3],
      ["reports", 4],
    ] as const) {
      mockSend.mockClear();
      const res = await fanOutWebPush(db, {
        category,
        payload: { type: category },
      });
      expect(res).toEqual({ sent: 1, skipped: false, purged: 0, failed: 0 });
      expect(mockSend.mock.calls.map((c) => c[0].endpoint)).toEqual([
        `https://push.example.invalid/send/${expectedId}`,
      ]);
    }
  });

  it("filters by participantIds allowlist and handles empty allowlist", async () => {
    const { db, list } = makeDb([
      makeSub({ id: 1, participantId: 10 }),
      makeSub({ id: 2, participantId: 20 }),
      makeSub({ id: 3, participantId: 30 }),
    ]);

    const emptyRes = await fanOutWebPush(db, {
      category: "messages",
      participantIds: [],
      payload: { type: "messages" },
    });
    expect(emptyRes).toEqual({ sent: 0, skipped: false, purged: 0, failed: 0 });
    expect(list).not.toHaveBeenCalled();

    const res = await fanOutWebPush(db, {
      category: "messages",
      participantIds: [10, 30],
      payload: { type: "messages" },
    });
    expect(res).toEqual({ sent: 2, skipped: false, purged: 0, failed: 0 });
    expect(mockSend.mock.calls.map((c) => c[0].endpoint)).toEqual([
      "https://push.example.invalid/send/1",
      "https://push.example.invalid/send/3",
    ]);
  });

  it("excludes excludeDeviceUid", async () => {
    const { db } = makeDb([
      makeSub({ id: 1, deviceUid: "dev_sender" }),
      makeSub({ id: 2, deviceUid: "dev_other" }),
    ]);

    const res = await fanOutWebPush(db, {
      category: "inbox",
      excludeDeviceUid: "dev_sender",
      payload: { type: "inbox" },
    });
    expect(res).toEqual({ sent: 1, skipped: false, purged: 0, failed: 0 });
    expect(mockSend.mock.calls.map((c) => c[0].endpoint)).toEqual([
      "https://push.example.invalid/send/2",
    ]);
  });

  it("delivers in bounded batches with concurrency <= 5", async () => {
    const subs: SubRow[] = [];
    for (let i = 1; i <= 11; i += 1) {
      subs.push(makeSub({ id: i }));
    }
    const { db } = makeDb(subs);

    let inFlight = 0;
    let maxInFlight = 0;
    mockSend.mockImplementation(async () => {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      return { ok: true, status: 201, gone: false, error: null };
    });

    const res = await fanOutWebPush(db, {
      category: "assignments",
      payload: { type: "assignments" },
    });

    expect(res).toEqual({ sent: 11, skipped: false, purged: 0, failed: 0 });
    expect(maxInFlight).toBeGreaterThan(0);
    expect(maxInFlight).toBeLessThanOrEqual(4);
  });

  it("auto-purges subscriptions returning gone (404/410)", async () => {
    const { db, rows, purge } = makeDb([
      makeSub({ id: 1 }),
      makeSub({ id: 2 }),
      makeSub({ id: 3 }),
    ]);

    mockSend.mockImplementation(async (target) => {
      if (target.endpoint.endsWith("/1")) {
        return { ok: false, status: 404, gone: true, error: "HTTP 404" };
      }
      if (target.endpoint.endsWith("/2")) {
        return { ok: false, status: 410, gone: true, error: "HTTP 410" };
      }
      return { ok: true, status: 201, gone: false, error: null };
    });

    const res = await fanOutWebPush(db, {
      category: "messages",
      payload: { type: "messages" },
    });

    expect(res).toEqual({ sent: 1, skipped: false, purged: 2, failed: 0 });
    expect(purge).toHaveBeenCalledTimes(2);
    expect(rows.map((r) => r.id)).toEqual([3]);
  });

  it("handles sender errors, HTTP 500, and DB errors without throwing", async () => {
    const { db, purge } = makeDb([
      makeSub({ id: 1 }),
      makeSub({ id: 2 }),
      makeSub({ id: 3 }),
      makeSub({ id: 4 }),
    ]);
    purge.mockRejectedValue(new Error("purge_failed"));

    mockSend.mockImplementation(async (target) => {
      if (target.endpoint.endsWith("/1")) throw new Error("network_down");
      if (target.endpoint.endsWith("/2")) {
        return { ok: false, status: 500, gone: false, error: "HTTP 500" };
      }
      if (target.endpoint.endsWith("/3")) {
        return { ok: false, status: 410, gone: true, error: "HTTP 410" };
      }
      return { ok: true, status: 201, gone: false, error: null };
    });

    const res = await fanOutWebPush(db, {
      category: "messages",
      payload: { type: "messages" },
    });
    expect(res).toEqual({ sent: 1, skipped: false, purged: 0, failed: 3 });

    const brokenDb = {
      system: {
        push_subscriptions: {
          list: async () => {
            throw new Error("db_unavailable");
          },
          purge: async () => {},
        },
      },
    } as unknown as Db;
    const dbErrRes = await fanOutWebPush(brokenDb, {
      category: "messages",
      payload: { type: "messages" },
    });
    expect(dbErrRes).toEqual({ sent: 0, skipped: false, purged: 0, failed: 0 });
  });

  it("skips and auto-purges subscriptions for revoked or missing devices", async () => {
    const { db, rows, purge } = makeDb(
      [
        makeSub({ id: 1, deviceUid: "dev_active_null", participantId: 10 }),
        makeSub({ id: 2, deviceUid: "dev_active_empty", participantId: 11 }),
        makeSub({ id: 3, deviceUid: "dev_revoked", participantId: 12 }),
        makeSub({ id: 4, deviceUid: "dev_missing", participantId: 13 }),
      ],
      {
        devices: [
          { deviceUid: "dev_active_null", revokedAt: null },
          { deviceUid: "dev_active_empty", revokedAt: "" },
          { deviceUid: "dev_revoked", revokedAt: "2026-12-31T00:00:00.000Z" },
        ],
        participants: [
          { id: 10, active: true },
          { id: 11, active: true },
          { id: 12, active: true },
          { id: 13, active: true },
        ],
      },
    );

    const res = await fanOutWebPush(db, {
      category: "messages",
      payload: { type: "messages" },
    });

    expect(res).toEqual({ sent: 2, skipped: false, purged: 2, failed: 0 });
    expect(mockSend.mock.calls.map((c) => c[0].endpoint)).toEqual([
      "https://push.example.invalid/send/1",
      "https://push.example.invalid/send/2",
    ]);
    expect(purge).toHaveBeenCalledTimes(2);
    expect(rows.map((r) => r.id)).toEqual([1, 2]);
  });

  it("skips subscriptions for inactive or missing participants", async () => {
    const { db, rows, purge } = makeDb(
      [
        makeSub({ id: 1, deviceUid: "dev_active", participantId: 10 }),
        makeSub({ id: 2, deviceUid: "dev_inactive_p", participantId: 20 }),
        makeSub({ id: 3, deviceUid: "dev_missing_p", participantId: 30 }),
      ],
      {
        devices: [
          { deviceUid: "dev_active", revokedAt: null },
          { deviceUid: "dev_inactive_p", revokedAt: null },
          { deviceUid: "dev_missing_p", revokedAt: null },
        ],
        participants: [
          { id: 10, active: true },
          { id: 20, active: false },
        ],
      },
    );

    const res = await fanOutWebPush(db, {
      category: "messages",
      payload: { type: "messages" },
    });

    expect(res).toEqual({ sent: 1, skipped: false, purged: 0, failed: 0 });
    expect(mockSend.mock.calls.map((c) => c[0].endpoint)).toEqual([
      "https://push.example.invalid/send/1",
    ]);
    expect(purge).not.toHaveBeenCalled();
    expect(rows.map((r) => r.id)).toEqual([1, 2, 3]);
  });

  it("fails closed when loading mobile_devices or participants throws", async () => {
    const { db: devErrDb, listDevices } = makeDb([makeSub({ id: 1 })]);
    listDevices.mockRejectedValueOnce(new Error("devices_db_error"));

    const res1 = await fanOutWebPush(devErrDb, {
      category: "messages",
      payload: { type: "messages" },
    });
    expect(res1).toEqual({ sent: 0, skipped: false, purged: 0, failed: 0 });
    expect(mockSend).not.toHaveBeenCalled();

    const { db: partErrDb, listParticipants } = makeDb([makeSub({ id: 2 })]);
    listParticipants.mockRejectedValueOnce(new Error("participants_db_error"));

    const res2 = await fanOutWebPush(partErrDb, {
      category: "messages",
      payload: { type: "messages" },
    });
    expect(res2).toEqual({ sent: 0, skipped: false, purged: 0, failed: 0 });
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("passes category where filter and columns projection to push_subscriptions.list", async () => {
    const { db, list } = makeDb([
      makeSub({ id: 1, notifyMessages: true, notifyAssignments: true, notifyInbox: true, notifyReports: true }),
    ]);

    for (const [category, flag] of [
      ["messages", "notifyMessages"],
      ["assignments", "notifyAssignments"],
      ["inbox", "notifyInbox"],
      ["reports", "notifyReports"],
    ] as const) {
      list.mockClear();
      await fanOutWebPush(db, {
        category,
        payload: { type: category },
      });
      expect(list).toHaveBeenCalledTimes(1);
      const callArg = list.mock.calls[0]?.[0] as unknown as {
        where?: Record<string, unknown>;
        columns?: Record<string, boolean>;
        limit?: number;
      };
      expect(callArg.where).toEqual({ [flag]: true });
      expect(callArg.columns).toMatchObject({
        id: true,
        deviceUid: true,
        participantId: true,
        endpoint: true,
        p256dh: true,
        authSecret: true,
      });
      expect(callArg.columns).not.toHaveProperty("deviceId");
      expect(callArg.columns).not.toHaveProperty("updatedAt");
    }
  });

  it("chunks participantIds into <= 250 ID IN queries and deduplicates participant IDs", async () => {
    const subs: SubRow[] = [
      makeSub({ id: 1, participantId: 1 }),
      makeSub({ id: 2, participantId: 251 }),
      makeSub({ id: 3, participantId: 520 }),
    ];
    const capturedQueries: Array<{ where?: Record<string, unknown>; limit?: number }> = [];
    const list = vi.fn(async (opts: { where?: Record<string, unknown>; limit: number }) => {
      capturedQueries.push(opts);
      const pidFilter = opts.where?.participantId as { in?: number[] } | undefined;
      const inList = pidFilter?.in ?? [];
      return subs.filter((s) => inList.includes(s.participantId)).slice(0, opts.limit);
    });
    const purge = vi.fn(async () => {});
    const db = {
      system: {
        push_subscriptions: { list, purge },
        mobile_devices: {
          list: vi.fn(async () => subs.map((s) => ({ deviceUid: s.deviceUid, revokedAt: null }))),
        },
        participants: {
          list: vi.fn(async () => subs.map((s) => ({ id: s.participantId, active: true }))),
        },
      },
    } as unknown as Db;

    const ids: number[] = [];
    for (let i = 1; i <= 520; i += 1) {
      ids.push(i);
    }
    // Add duplicates that should be deduplicated before chunking
    ids.push(1, 251, 520);

    const res = await fanOutWebPush(db, {
      category: "messages",
      participantIds: ids,
      payload: { type: "messages" },
    });

    expect(res).toEqual({ sent: 3, skipped: false, purged: 0, failed: 0 });
    expect(capturedQueries).toHaveLength(3);
    const chunkSizes = capturedQueries.map(
      (q) => ((q.where?.participantId as { in?: number[] } | undefined)?.in ?? []).length,
    );
    expect(chunkSizes).toEqual([250, 250, 20]);
  });

  it("defers stale subscription purges until after all delivery waves complete and purges in bounded batches <= 4", async () => {
    const subs: SubRow[] = [];
    for (let i = 1; i <= 10; i += 1) {
      subs.push(makeSub({ id: i }));
    }
    const events: string[] = [];
    let purgeInFlight = 0;
    let maxPurgeInFlight = 0;
    const rows = [...subs];
    const list = vi.fn(async (opts: { limit: number }) => rows.slice(0, opts.limit));
    const purge = vi.fn(async (id: number) => {
      events.push(`purge:${id}`);
      purgeInFlight += 1;
      if (purgeInFlight > maxPurgeInFlight) maxPurgeInFlight = purgeInFlight;
      await new Promise((resolve) => setTimeout(resolve, 10));
      purgeInFlight -= 1;
    });
    const db = {
      system: {
        push_subscriptions: { list, purge },
        mobile_devices: {
          list: vi.fn(async () => subs.map((s) => ({ deviceUid: s.deviceUid, revokedAt: null }))),
        },
        participants: {
          list: vi.fn(async () => subs.map((s) => ({ id: s.participantId, active: true }))),
        },
      },
    } as unknown as Db;
    mockSend.mockImplementation(async (target) => {
      const idStr = target.endpoint.split("/").pop() ?? "";
      events.push(`send:${idStr}`);
      const idNum = Number(idStr);
      // Subs 1..6 return gone, 7..10 succeed
      if (idNum <= 6) {
        return { ok: false, status: 410, gone: true, error: "HTTP 410" };
      }
      return { ok: true, status: 201, gone: false, error: null };
    });

    const res = await fanOutWebPush(db, {
      category: "messages",
      payload: { type: "messages" },
    });

    expect(res).toEqual({ sent: 4, skipped: false, purged: 6, failed: 0 });
    expect(maxPurgeInFlight).toBeGreaterThan(0);
    expect(maxPurgeInFlight).toBeLessThanOrEqual(4);

    // Every send event must happen before the very first purge event
    const lastSendIdx = events.reduce(
      (acc, ev, idx) => (ev.startsWith("send:") ? idx : acc),
      -1,
    );
    const firstPurgeIdx = events.findIndex((ev) => ev.startsWith("purge:"));
    expect(lastSendIdx).toBeGreaterThanOrEqual(0);
    expect(firstPurgeIdx).toBeGreaterThan(lastSendIdx);
  });

  it("scopes status lookups to candidate recipients and reads at most 1 device and 1 participant row for a 1-recipient fan-out", async () => {
    const extraDevices: DeviceRow[] = [];
    const extraParticipants: ParticipantRow[] = [];
    for (let i = 1; i <= 500; i += 1) {
      extraDevices.push({ deviceUid: `dev_${i}`, revokedAt: null });
      extraParticipants.push({ id: i, active: true });
    }
    const { db, listDevices, listParticipants } = makeDb(
      [makeSub({ id: 42, deviceUid: "dev_42", participantId: 42 })],
      {
        devices: extraDevices,
        participants: extraParticipants,
      },
    );

    const res = await fanOutWebPush(db, {
      category: "messages",
      participantIds: [42],
      payload: { type: "messages" },
    });

    expect(res).toEqual({ sent: 1, skipped: false, purged: 0, failed: 0 });
    expect(listDevices).toHaveBeenCalledTimes(1);
    expect(listDevices).toHaveBeenCalledWith({
      where: {
        deviceUid: { in: ["dev_42"] },
        revokedAt: { isNull: true },
      },
      limit: 1,
      columns: { deviceUid: true, revokedAt: true },
    });
    expect(listParticipants).toHaveBeenCalledTimes(1);
    expect(listParticipants).toHaveBeenCalledWith({
      where: {
        id: { in: [42] },
        active: true,
      },
      limit: 1,
      columns: { id: true, active: true },
    });
    const returnedDevices = await listDevices.mock.results[0]?.value;
    const returnedParticipants = await listParticipants.mock.results[0]?.value;
    expect(returnedDevices).toHaveLength(1);
    expect(returnedParticipants).toHaveLength(1);
  });

  it("delivers to and does not purge active devices beyond row 2,500 of mobile_devices", async () => {
    const devices: DeviceRow[] = [];
    for (let i = 1; i <= 2600; i += 1) {
      devices.push({
        deviceUid: `dev_hist_${i}`,
        revokedAt: i % 2 === 0 ? "2026-01-01T00:00:00.000Z" : null,
      });
    }
    devices.push({ deviceUid: "dev_recent_2601", revokedAt: null });
    devices.push({ deviceUid: "dev_recent_2602", revokedAt: null });

    const { db, rows, purge, listDevices } = makeDb(
      [
        makeSub({ id: 1, deviceUid: "dev_recent_2601", participantId: 901 }),
        makeSub({ id: 2, deviceUid: "dev_recent_2602", participantId: 902 }),
      ],
      {
        devices,
        participants: [
          { id: 901, active: true },
          { id: 902, active: true },
        ],
      },
    );

    const res = await fanOutWebPush(db, {
      category: "assignments",
      payload: { type: "assignments" },
    });

    expect(res).toEqual({ sent: 2, skipped: false, purged: 0, failed: 0 });
    expect(purge).not.toHaveBeenCalled();
    expect(rows.map((r) => r.id)).toEqual([1, 2]);
    expect(mockSend.mock.calls.map((c) => c[0].endpoint)).toEqual([
      "https://push.example.invalid/send/1",
      "https://push.example.invalid/send/2",
    ]);
    expect(listDevices).toHaveBeenCalledTimes(1);
    expect(listDevices.mock.calls[0]?.[0]).toEqual({
      where: {
        deviceUid: { in: ["dev_recent_2601", "dev_recent_2602"] },
        revokedAt: { isNull: true },
      },
      limit: 2,
      columns: { deviceUid: true, revokedAt: true },
    });
  });

  it("chunks status lookups at <= 250 items and runs them in bounded parallel waves of <= 4", async () => {
    const subs: SubRow[] = [];
    for (let i = 1; i <= 520; i += 1) {
      subs.push(makeSub({ id: i, deviceUid: `dev_${i}`, participantId: i }));
    }

    let inFlight = 0;
    let maxInFlight = 0;
    const deviceChunkSizes: number[] = [];
    const participantChunkSizes: number[] = [];

    const db = {
      system: {
        push_subscriptions: {
          list: vi.fn(async (opts: { limit: number }) => subs.slice(0, opts.limit)),
          purge: vi.fn(async () => {}),
        },
        mobile_devices: {
          list: vi.fn(
            async (opts: {
              where?: { deviceUid?: { in?: string[] }; revokedAt?: { isNull?: boolean } };
              columns?: Record<string, boolean>;
            }) => {
              inFlight += 1;
              if (inFlight > maxInFlight) maxInFlight = inFlight;
              const inList = opts.where?.deviceUid?.in ?? [];
              deviceChunkSizes.push(inList.length);
              expect(opts.where?.revokedAt).toEqual({ isNull: true });
              expect(opts.columns).toEqual({ deviceUid: true, revokedAt: true });
              await new Promise((resolve) => setTimeout(resolve, 10));
              inFlight -= 1;
              return inList.map((deviceUid) => ({ deviceUid, revokedAt: null }));
            },
          ),
        },
        participants: {
          list: vi.fn(
            async (opts: {
              where?: { id?: { in?: number[] }; active?: boolean };
              columns?: Record<string, boolean>;
            }) => {
              inFlight += 1;
              if (inFlight > maxInFlight) maxInFlight = inFlight;
              const inList = opts.where?.id?.in ?? [];
              participantChunkSizes.push(inList.length);
              expect(opts.where?.active).toBe(true);
              expect(opts.columns).toEqual({ id: true, active: true });
              await new Promise((resolve) => setTimeout(resolve, 10));
              inFlight -= 1;
              return inList.map((id) => ({ id, active: true }));
            },
          ),
        },
      },
    } as unknown as Db;

    const res = await fanOutWebPush(db, {
      category: "messages",
      maxSubscriptions: 520,
      payload: { type: "messages" },
    });

    expect(res).toEqual({ sent: 520, skipped: false, purged: 0, failed: 0 });
    expect(deviceChunkSizes).toEqual([250, 250, 20]);
    expect(participantChunkSizes).toEqual([250, 250, 20]);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);
  });

  it("runs chunked push_subscriptions queries in parallel waves of <= 4 and stops early once limit is reached", async () => {
    const subs: SubRow[] = [
      makeSub({ id: 1, participantId: 1 }),
      makeSub({ id: 2, participantId: 251 }),
      makeSub({ id: 3, participantId: 501 }),
      makeSub({ id: 4, participantId: 751 }),
      makeSub({ id: 5, participantId: 1001 }),
      makeSub({ id: 6, participantId: 1251 }),
    ];

    let inFlight = 0;
    let maxInFlight = 0;
    const queriedChunkSizes: number[] = [];

    const list = vi.fn(async (opts: { where?: Record<string, unknown>; limit: number }) => {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      const inList = (opts.where?.participantId as { in?: number[] } | undefined)?.in ?? [];
      queriedChunkSizes.push(inList.length);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      return subs.filter((s) => inList.includes(s.participantId)).slice(0, opts.limit);
    });

    const db = {
      system: {
        push_subscriptions: { list, purge: vi.fn(async () => {}) },
        mobile_devices: {
          list: vi.fn(async (opts: { where?: { deviceUid?: { in?: string[] } } }) =>
            (opts.where?.deviceUid?.in ?? []).map((deviceUid) => ({ deviceUid, revokedAt: null })),
          ),
        },
        participants: {
          list: vi.fn(async (opts: { where?: { id?: { in?: number[] } } }) =>
            (opts.where?.id?.in ?? []).map((id) => ({ id, active: true })),
          ),
        },
      },
    } as unknown as Db;

    // 1,500 participant IDs = 6 chunks of 250.
    // With maxSubscriptions = 3, wave 1 (4 parallel chunks) already finds 4 matches (capped to 3),
    // so wave 2 (chunks 5 and 6) must not be launched.
    const ids: number[] = [];
    for (let i = 1; i <= 1500; i += 1) {
      ids.push(i);
    }

    const res = await fanOutWebPush(db, {
      category: "messages",
      participantIds: ids,
      maxSubscriptions: 3,
      payload: { type: "messages" },
    });

    expect(res).toEqual({ sent: 3, skipped: false, purged: 0, failed: 0 });
    expect(queriedChunkSizes).toEqual([250, 250, 250, 250]);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);
  });

  it("shares one WebPushDeliveryContext and VapidConfig across all targets in a fan-out", async () => {
    const subs: SubRow[] = [];
    for (let i = 1; i <= 6; i += 1) {
      subs.push(makeSub({ id: i }));
    }
    const { db } = makeDb(subs);
    const payload = { type: "messages", tag: "shared-ctx", url: "/app/messages" };

    const res = await fanOutWebPush(db, {
      category: "messages",
      payload,
    });

    expect(res).toEqual({ sent: 6, skipped: false, purged: 0, failed: 0 });
    expect(mockSend).toHaveBeenCalledTimes(6);

    const firstVapid = mockSend.mock.calls[0]?.[2];
    const firstContext = mockSend.mock.calls[0]?.[3];
    expect(firstVapid).toBeDefined();
    expect(firstContext).toBeDefined();
    expect(firstContext?.vapid).toBe(firstVapid);
    expect(firstContext?.payloadJson).toBe(JSON.stringify(payload));
    expect(Object.keys(firstContext?.authHeaderByOrigin ?? {})).toHaveLength(0);

    for (let i = 1; i < mockSend.mock.calls.length; i += 1) {
      expect(mockSend.mock.calls[i]?.[2]).toBe(firstVapid);
      expect(mockSend.mock.calls[i]?.[3]).toBe(firstContext);
    }
  });
});

describe("purgePushSubscriptions", () => {
  it("purges subscriptions by deviceUid or participantId and never throws on DB error", async () => {
    const { db, rows } = makeDb([
      makeSub({ id: 1, deviceUid: "dev_a", participantId: 10 }),
      makeSub({ id: 2, deviceUid: "dev_b", participantId: 20 }),
      makeSub({ id: 3, deviceUid: "dev_c", participantId: 20 }),
      makeSub({ id: 4, deviceUid: "dev_d", participantId: 30 }),
    ]);

    const purgedDevice = await purgePushSubscriptions(db, { deviceUid: "dev_a" });
    expect(purgedDevice).toBe(1);
    expect(rows.map((r) => r.id)).toEqual([2, 3, 4]);

    const purgedParticipant = await purgePushSubscriptions(db, { participantId: 20 });
    expect(purgedParticipant).toBe(2);
    expect(rows.map((r) => r.id)).toEqual([4]);

    const brokenDb = {
      system: {
        push_subscriptions: {
          list: async () => {
            throw new Error("db_down");
          },
          purge: async () => {},
        },
      },
    } as unknown as Db;
    const purgedBroken = await purgePushSubscriptions(brokenDb, { deviceUid: "dev_d" });
    expect(purgedBroken).toBe(0);
  });
});

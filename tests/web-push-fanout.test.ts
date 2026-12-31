import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fanOutWebPush,
  type PushSubscriptionRow,
  type WebPushFanoutDb,
} from "../sp/lib/web-push-fanout";

function makeSub(overrides: Partial<PushSubscriptionRow> & { id: number }): PushSubscriptionRow {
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

function makeDb(initial: PushSubscriptionRow[]) {
  const rows = [...initial];
  const list = vi.fn(async (opts: { limit: number }) => rows.slice(0, opts.limit));
  const purge = vi.fn(async (id: number) => {
    const idx = rows.findIndex((r) => r.id === id);
    if (idx >= 0) rows.splice(idx, 1);
  });
  const db: WebPushFanoutDb = {
    system: {
      push_subscriptions: {
        list,
        purge,
      },
    },
  };
  return { db, rows, list, purge };
}

describe("fanOutWebPush", () => {
  const prevPub = process.env.CLM_VAPID_PUBLIC_KEY;
  const prevPriv = process.env.CLM_VAPID_PRIVATE_KEY;

  beforeEach(() => {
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
    const sendFn = vi.fn(async () => ({ ok: true, status: 201, gone: false, error: null }));

    const res = await fanOutWebPush(db, {
      category: "messages",
      payload: { type: "messages" },
      sendFn,
    });

    expect(res).toEqual({ sent: 0, skipped: true, purged: 0, failed: 0 });
    expect(list).not.toHaveBeenCalled();
    expect(purge).not.toHaveBeenCalled();
    expect(sendFn).not.toHaveBeenCalled();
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

    const sentTo: string[] = [];
    const makeSender = () =>
      vi.fn(async (target: { endpoint: string }) => {
        sentTo.push(target.endpoint);
        return { ok: true, status: 201, gone: false, error: null };
      });

    for (const [category, expectedId] of [
      ["messages", 1],
      ["assignments", 2],
      ["inbox", 3],
      ["reports", 4],
    ] as const) {
      sentTo.length = 0;
      const res = await fanOutWebPush(db, {
        category,
        payload: { type: category },
        sendFn: makeSender(),
      });
      expect(res).toEqual({ sent: 1, skipped: false, purged: 0, failed: 0 });
      expect(sentTo).toEqual([`https://push.example.invalid/send/${expectedId}`]);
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
      sendFn: vi.fn(async () => ({ ok: true, status: 201, gone: false, error: null })),
    });
    expect(emptyRes).toEqual({ sent: 0, skipped: false, purged: 0, failed: 0 });
    expect(list).not.toHaveBeenCalled();

    const endpoints: string[] = [];
    const res = await fanOutWebPush(db, {
      category: "messages",
      participantIds: [10, 30],
      payload: { type: "messages" },
      sendFn: async (target) => {
        endpoints.push(target.endpoint);
        return { ok: true, status: 201, gone: false, error: null };
      },
    });
    expect(res).toEqual({ sent: 2, skipped: false, purged: 0, failed: 0 });
    expect(endpoints).toEqual([
      "https://push.example.invalid/send/1",
      "https://push.example.invalid/send/3",
    ]);
  });

  it("excludes excludeDeviceUid", async () => {
    const { db } = makeDb([
      makeSub({ id: 1, deviceUid: "dev_sender" }),
      makeSub({ id: 2, deviceUid: "dev_other" }),
    ]);

    const endpoints: string[] = [];
    const res = await fanOutWebPush(db, {
      category: "inbox",
      excludeDeviceUid: "dev_sender",
      payload: { type: "inbox" },
      sendFn: async (target) => {
        endpoints.push(target.endpoint);
        return { ok: true, status: 201, gone: false, error: null };
      },
    });
    expect(res).toEqual({ sent: 1, skipped: false, purged: 0, failed: 0 });
    expect(endpoints).toEqual(["https://push.example.invalid/send/2"]);
  });

  it("delivers in bounded batches with concurrency <= 5", async () => {
    const subs: PushSubscriptionRow[] = [];
    for (let i = 1; i <= 11; i += 1) {
      subs.push(makeSub({ id: i }));
    }
    const { db } = makeDb(subs);

    let inFlight = 0;
    let maxInFlight = 0;
    const res = await fanOutWebPush(db, {
      category: "assignments",
      payload: { type: "assignments" },
      sendFn: async () => {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight -= 1;
        return { ok: true, status: 201, gone: false, error: null };
      },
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

    const res = await fanOutWebPush(db, {
      category: "messages",
      payload: { type: "messages" },
      sendFn: async (target) => {
        if (target.endpoint.endsWith("/1")) {
          return { ok: false, status: 404, gone: true, error: "HTTP 404" };
        }
        if (target.endpoint.endsWith("/2")) {
          return { ok: false, status: 410, gone: true, error: "HTTP 410" };
        }
        return { ok: true, status: 201, gone: false, error: null };
      },
    });

    expect(res).toEqual({ sent: 1, skipped: false, purged: 2, failed: 0 });
    expect(purge).toHaveBeenCalledTimes(2);
    expect(rows.map((r) => r.id)).toEqual([3]);
  });

  it("handles sender errors, HTTP 500, and DB errors without throwing", async () => {
    const { db } = makeDb([
      makeSub({ id: 1 }),
      makeSub({ id: 2 }),
      makeSub({ id: 3 }),
      makeSub({ id: 4 }),
    ]);
    db.system.push_subscriptions.purge = async () => {
      throw new Error("purge_failed");
    };

    const res = await fanOutWebPush(db, {
      category: "messages",
      payload: { type: "messages" },
      sendFn: async (target) => {
        if (target.endpoint.endsWith("/1")) throw new Error("network_down");
        if (target.endpoint.endsWith("/2")) {
          return { ok: false, status: 500, gone: false, error: "HTTP 500" };
        }
        if (target.endpoint.endsWith("/3")) {
          return { ok: false, status: 410, gone: true, error: "HTTP 410" };
        }
        return { ok: true, status: 201, gone: false, error: null };
      },
    });
    expect(res).toEqual({ sent: 1, skipped: false, purged: 0, failed: 3 });

    const brokenDb: WebPushFanoutDb = {
      system: {
        push_subscriptions: {
          list: async () => {
            throw new Error("db_unavailable");
          },
          purge: async () => {},
        },
      },
    };
    const dbErrRes = await fanOutWebPush(brokenDb, {
      category: "messages",
      payload: { type: "messages" },
    });
    expect(dbErrRes).toEqual({ sent: 0, skipped: false, purged: 0, failed: 0 });
  });
});

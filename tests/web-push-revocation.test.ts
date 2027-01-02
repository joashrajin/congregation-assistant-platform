import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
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

import { POST as postRevokeDevice } from "../sp/app/clm-mobile/v1/devices/[id]/revoke/route";
import { POST as postDisconnect } from "../sp/app/clm-mobile/v1/disconnect/route";
import { POST as postMessages } from "../sp/app/clm-mobile/v1/messages/route";
import { webPushFanoutJob, type WebPushFanoutJobInput } from "../sp/web-push-fanout";
import { revokeMobileDevice, toggleParticipantActive } from "../sp/workspace-actions";

type Row = Record<string, unknown> & { id: number };

function createMockDb(seed?: Partial<Record<string, Row[]>>) {
  const tables: Record<string, Row[]> = {
    workspace_settings: [...(seed?.workspace_settings ?? [])],
    participants: [...(seed?.participants ?? [])],
    mobile_devices: [...(seed?.mobile_devices ?? [])],
    mobile_request_nonces: [...(seed?.mobile_request_nonces ?? [])],
    push_subscriptions: [...(seed?.push_subscriptions ?? [])],
    notices: [...(seed?.notices ?? [])],
    audit_events: [...(seed?.audit_events ?? [])],
  };
  let nextId = 500;
  function makeTable(name: string) {
    return {
      list: async (opts?: { where?: Record<string, unknown>; limit?: number }) => {
        const rows = (tables[name] ?? []).filter((r) => {
          if (!opts?.where) return true;
          return Object.entries(opts.where).every(([k, v]) => {
            if (v !== null && typeof v === "object" && !Array.isArray(v)) {
              const ops = v as Record<string, unknown>;
              if ("in" in ops && Array.isArray(ops.in) && !ops.in.includes(r[k])) return false;
              if (ops.isNull === true && r[k] !== null && r[k] !== undefined) return false;
              return true;
            }
            return r[k] === v;
          });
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
  params?: Record<string, string>;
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
    params: opts.params ?? {},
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

describe("Web Push revocation and participant deactivation end-to-end", () => {
  const dataKeyHex = randomBytes(32).toString("hex");
  const tokenKeyHex = randomBytes(32).toString("hex");
  const tokenKeyBuf = Buffer.from(tokenKeyHex, "hex");
  const prevData = process.env.CLM_DATA_KEY;
  const prevToken = process.env.CLM_TOKEN_KEY;
  const prevPub = process.env.CLM_VAPID_PUBLIC_KEY;
  const prevPriv = process.env.CLM_VAPID_PRIVATE_KEY;

  beforeEach(() => {
    mockSend.mockReset();
    mockSend.mockResolvedValue({ ok: true, status: 201, gone: false, error: null });
    process.env.CLM_DATA_KEY = dataKeyHex;
    process.env.CLM_TOKEN_KEY = tokenKeyHex;
    process.env.CLM_VAPID_PUBLIC_KEY = randomBytes(32).toString("base64url");
    process.env.CLM_VAPID_PRIVATE_KEY = randomBytes(32).toString("base64url");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevData === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = prevData;
    if (prevToken === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = prevToken;
    if (prevPub === undefined) delete process.env.CLM_VAPID_PUBLIC_KEY;
    else process.env.CLM_VAPID_PUBLIC_KEY = prevPub;
    if (prevPriv === undefined) delete process.env.CLM_VAPID_PRIVATE_KEY;
    else process.env.CLM_VAPID_PRIVATE_KEY = prevPriv;
  });

  function makeDeviceRow(opts: {
    id: number;
    deviceUid: string;
    participantId: number;
    mode: "admin" | "participant";
    scopes: string[];
    token: string;
    publicKey: KeyObject;
  }): Row {
    return {
      id: opts.id,
      deviceUid: opts.deviceUid,
      participantId: opts.participantId,
      mode: opts.mode,
      platform: "android",
      scopesJson: JSON.stringify(opts.scopes),
      accessTokenHash: hashMobileSecret("mobile.access", opts.token, tokenKeyBuf),
      refreshTokenHash: hashMobileSecret(
        "mobile.refresh",
        randomBytes(24).toString("hex"),
        tokenKeyBuf,
      ),
      publicKeySpkiB64: opts.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
      accessExpiresAt: "2030-01-01 00:00:00",
      refreshExpiresAt: "2030-01-01 00:00:00",
      revokedAt: null,
      lastSeenAt: null,
    };
  }

  function makeSubRow(id: number, deviceId: number, deviceUid: string, participantId: number, slug: string): Row {
    return {
      id,
      deviceId,
      deviceUid,
      participantId,
      endpoint: `https://push.example.com/send/${slug}`,
      p256dh: "B".repeat(87),
      authSecret: "A".repeat(22),
      notifyMessages: true,
      notifyAssignments: true,
      notifyInbox: true,
      notifyReports: false,
    };
  }

  it("purges subscriptions across all 4 revocation/deactivation paths and delivers only to active control", async () => {
    const adminKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const adminToken = randomBytes(24).toString("hex");
    const discKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const discToken = randomBytes(24).toString("hex");
    const otherKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });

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
        { id: 1, participantUid: "p_admin", displayName: "Admin", roleKind: "coordinator", active: true, privacyNoticeRevisionAck: 0 },
        { id: 2, participantUid: "p_active", displayName: "Active Control", roleKind: "publisher", active: true, privacyNoticeRevisionAck: 0 },
        { id: 3, participantUid: "p_rev_mob", displayName: "Revoked Mobile", roleKind: "publisher", active: true, privacyNoticeRevisionAck: 0 },
        { id: 4, participantUid: "p_disc", displayName: "Disconnected", roleKind: "publisher", active: true, privacyNoticeRevisionAck: 0 },
        { id: 5, participantUid: "p_rev_ws", displayName: "Revoked Workspace", roleKind: "publisher", active: true, privacyNoticeRevisionAck: 0 },
        { id: 6, participantUid: "p_inactive", displayName: "Inactive User", roleKind: "publisher", active: true, privacyNoticeRevisionAck: 0 },
      ],
      mobile_devices: [
        makeDeviceRow({
          id: 101,
          deviceUid: "dev_admin",
          participantId: 1,
          mode: "admin",
          scopes: ["schedule:read", "session:self", "notices:write"],
          token: adminToken,
          publicKey: adminKeys.publicKey,
        }),
        makeDeviceRow({
          id: 102,
          deviceUid: "dev_active_control",
          participantId: 2,
          mode: "participant",
          scopes: ["schedule:read", "session:self"],
          token: randomBytes(24).toString("hex"),
          publicKey: otherKeys.publicKey,
        }),
        makeDeviceRow({
          id: 103,
          deviceUid: "dev_revoked_mobile",
          participantId: 3,
          mode: "participant",
          scopes: ["schedule:read", "session:self"],
          token: randomBytes(24).toString("hex"),
          publicKey: otherKeys.publicKey,
        }),
        makeDeviceRow({
          id: 104,
          deviceUid: "dev_disconnected",
          participantId: 4,
          mode: "participant",
          scopes: ["schedule:read", "session:self"],
          token: discToken,
          publicKey: discKeys.publicKey,
        }),
        makeDeviceRow({
          id: 105,
          deviceUid: "dev_revoked_workspace",
          participantId: 5,
          mode: "participant",
          scopes: ["schedule:read", "session:self"],
          token: randomBytes(24).toString("hex"),
          publicKey: otherKeys.publicKey,
        }),
        makeDeviceRow({
          id: 106,
          deviceUid: "dev_inactive_participant",
          participantId: 6,
          mode: "participant",
          scopes: ["schedule:read", "session:self"],
          token: randomBytes(24).toString("hex"),
          publicKey: otherKeys.publicKey,
        }),
      ],
      push_subscriptions: [
        makeSubRow(201, 102, "dev_active_control", 2, "active-control"),
        makeSubRow(202, 103, "dev_revoked_mobile", 3, "revoked-mobile"),
        makeSubRow(203, 104, "dev_disconnected", 4, "disconnected"),
        makeSubRow(204, 105, "dev_revoked_workspace", 5, "revoked-workspace"),
        makeSubRow(205, 106, "dev_inactive_participant", 6, "inactive-participant"),
      ],
    });

    // 1. POST /clm-mobile/v1/devices/[id]/revoke
    const revokeRes = await postRevokeDevice(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/devices/dev_revoked_mobile/revoke",
        params: { id: "dev_revoked_mobile" },
        deviceId: "dev_admin",
        token: adminToken,
        privateKey: adminKeys.privateKey,
      }) as never,
      { db } as never,
    );
    expect(revokeRes.status).toBe(200);
    expect(db.tables.push_subscriptions.some((s) => s.deviceUid === "dev_revoked_mobile")).toBe(false);

    // 2. POST /clm-mobile/v1/disconnect
    const discRes = await postDisconnect(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/disconnect",
        deviceId: "dev_disconnected",
        token: discToken,
        privateKey: discKeys.privateKey,
      }) as never,
      { db } as never,
    );
    expect(discRes.status).toBe(200);
    expect(db.tables.push_subscriptions.some((s) => s.deviceUid === "dev_disconnected")).toBe(false);

    // 3. revokeMobileDevice workspace action
    await (revokeMobileDevice as unknown as (ctx: unknown, input: unknown) => Promise<unknown>)(
      { db, user: { id: 1, role: "admin" } },
      { deviceId: 105 },
    );
    expect(db.tables.push_subscriptions.some((s) => s.deviceUid === "dev_revoked_workspace")).toBe(false);

    // 4. toggleParticipantActive workspace action (active: "false")
    await (toggleParticipantActive as unknown as (ctx: unknown, input: unknown) => Promise<unknown>)(
      { db, user: { id: 1, role: "admin" } },
      { participantId: 6, active: "false" },
    );
    expect(db.tables.push_subscriptions.some((s) => s.participantId === 6)).toBe(false);

    // Verify activating a participant does NOT purge existing subscriptions
    await (toggleParticipantActive as unknown as (ctx: unknown, input: unknown) => Promise<unknown>)(
      { db, user: { id: 1, role: "admin" } },
      { participantId: 2, active: "true" },
    );
    expect(db.tables.push_subscriptions.some((s) => s.deviceUid === "dev_active_control")).toBe(true);

    // Also re-insert stale push_subscriptions rows to prove defense-in-depth inside fanOutWebPush
    db.tables.push_subscriptions.push(
      makeSubRow(302, 103, "dev_revoked_mobile", 3, "stale-revoked-mobile"),
      makeSubRow(303, 104, "dev_disconnected", 4, "stale-disconnected"),
      makeSubRow(304, 105, "dev_revoked_workspace", 5, "stale-revoked-workspace"),
      makeSubRow(305, 106, "dev_inactive_participant", 6, "stale-inactive-participant"),
    );

    const enqueuedJobs: WebPushFanoutJobInput[] = [];
    vi.spyOn(webPushFanoutJob, "enqueue").mockImplementation(async (input) => {
      enqueuedJobs.push(input);
      return { id: "job-revocation-e2e" } as never;
    });

    const msgRes = await postMessages(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/messages",
        deviceId: "dev_admin",
        token: adminToken,
        privateKey: adminKeys.privateKey,
        body: JSON.stringify({
          title: "Congregation Update",
          body: "Meeting starts at 7pm.",
          audienceType: "all",
        }),
      }) as never,
      { db } as never,
    );
    expect(msgRes.status).toBe(201);
    expect(enqueuedJobs).toHaveLength(1);

    const runWebPushJob = (
      webPushFanoutJob as unknown as {
        handler: (ctx: { db: unknown }, input: WebPushFanoutJobInput) => Promise<void>;
      }
    ).handler;
    await runWebPushJob({ db: db.system }, enqueuedJobs[0]!);

    const deliveredEndpoints = mockSend.mock.calls.map((c) => c[0].endpoint);
    expect(deliveredEndpoints).toEqual(["https://push.example.com/send/active-control"]);

    // Stale rows for revoked devices were also auto-purged by fanOutWebPush
    expect(db.tables.push_subscriptions.some((s) => s.deviceUid === "dev_revoked_mobile")).toBe(false);
    expect(db.tables.push_subscriptions.some((s) => s.deviceUid === "dev_disconnected")).toBe(false);
    expect(db.tables.push_subscriptions.some((s) => s.deviceUid === "dev_revoked_workspace")).toBe(false);
  });
});

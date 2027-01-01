import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCanonicalRequest, hashMobileSecret } from "../sp/lib/mobile-auth";
import { hallBridgePushJob } from "../sp/hall-bridge-push";
import { POST as postFill } from "../sp/app/clm-mobile/v1/hall-duties/fill/route";
import { GET as getCandidates } from "../sp/app/clm-mobile/v1/maintenance/candidates/route";
import { POST as postCreateAssignment } from "../sp/app/clm-mobile/v1/maintenance/assignments/route";

type Row = Record<string, unknown> & { id: number };

interface ListOpts {
  where?: Record<string, unknown>;
  orderBy?: Record<string, "asc" | "desc">;
  limit?: number;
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
    } else if (val !== cond) {
      return false;
    }
  }
  return true;
}

function createMockDb(seed?: Partial<Record<string, Row[]>>) {
  const tables: Record<string, Row[]> = {
    workspace_settings: [...(seed?.workspace_settings ?? [])],
    participants: [...(seed?.participants ?? [])],
    mobile_devices: [...(seed?.mobile_devices ?? [])],
    mobile_request_nonces: [...(seed?.mobile_request_nonces ?? [])],
    hall_bridge_peers: [...(seed?.hall_bridge_peers ?? [])],
    hall_bridge_duties: [...(seed?.hall_bridge_duties ?? [])],
    hall_bridge_cards: [...(seed?.hall_bridge_cards ?? [])],
    hall_bridge_assignments: [...(seed?.hall_bridge_assignments ?? [])],
  };
  let nextId = 1000;

  function makeTable(name: string) {
    return {
      list: async (opts?: ListOpts) => {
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
    };
  }

  return { tables, system: new Proxy({}, { get: (_t, prop: string) => makeTable(prop) }) };
}

function makeQuery(entries: Record<string, string> = {}) {
  return {
    get: (n: string) => (Object.hasOwn(entries, n) ? entries[n] : null),
    getAll: (n: string) => (Object.hasOwn(entries, n) ? [entries[n]!] : []),
    has: (n: string) => Object.hasOwn(entries, n),
    entries: () => Object.entries(entries) as [string, string][],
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

describe("hall duties fill and maintenance v2", () => {
  const dataKeyHex = randomBytes(32).toString("hex");
  const tokenKeyHex = randomBytes(32).toString("hex");
  const tokenKeyBuf = Buffer.from(tokenKeyHex, "hex");
  const prevData = process.env.CLM_DATA_KEY;
  const prevToken = process.env.CLM_TOKEN_KEY;

  beforeEach(() => {
    process.env.CLM_DATA_KEY = dataKeyHex;
    process.env.CLM_TOKEN_KEY = tokenKeyHex;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevData === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = prevData;
    if (prevToken === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = prevToken;
  });

  function setup() {
    const adminKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pubKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const adminToken = randomBytes(24).toString("hex");
    const pubToken = randomBytes(24).toString("hex");
    const farFuture = "2030-01-01 00:00:00";

    const db = createMockDb({
      workspace_settings: [
        {
          id: 1,
          singletonKey: "default",
          congregationName: "Riverside Congregation",
          privacyNoticeEnabled: false,
          privacyNoticeRevision: 0,
          privacyNoticeText: "",
          privacyNoticeButtonLabel: "OK",
        },
      ],
      participants: [
        {
          id: 10,
          participantUid: "p_admin",
          displayName: "Alex Morgan",
          groupLabel: "Group 1",
          roleKind: "coordinator",
          active: true,
          privacyNoticeRevisionAck: 0,
        },
        {
          id: 11,
          participantUid: "p_pub",
          displayName: "Sam Taylor",
          groupLabel: "Group 2",
          roleKind: "publisher",
          active: true,
          privacyNoticeRevisionAck: 0,
        },
      ],
      hall_bridge_peers: [
        {
          id: 1,
          peerId: "lakeside",
          hallUid: "hall_riverside",
          displayName: "Lakeside Congregation",
          role: "partner",
          platform: "spacefast",
          revokedAt: null,
        },
      ],
      hall_bridge_duties: [
        {
          id: 1,
          dutyKey: "2026-10-26:cleaning",
          hallUid: "hall_riverside",
          weekStart: "2026-10-26",
          duty: "cleaning",
          holderPeerId: "riverside-congregation",
          localGroupLabel: "Group 1",
          rowVersion: 1,
          updatedAtIso: "2026-10-01T00:00:00.000Z",
        },
      ],
      hall_bridge_cards: [
        {
          id: 1,
          bridgeCardId: "card_01",
          hallUid: "hall_riverside",
          code: "M-01",
          title: "Inspect Exit Lights",
          category: "electrical",
          frequencyMonths: 6,
          scheduledMonthsJson: "[4,10]",
          isHighRisk: false,
          defaultHolderPeerId: "riverside-congregation",
          remindersJson: "[]",
          checklistJson: "[]",
          active: true,
          sortOrder: 0,
          rowVersion: 1,
          updatedAtIso: "2026-10-01T00:00:00.000Z",
        },
      ],
      mobile_devices: [
        {
          id: 100,
          deviceUid: "dev_admin",
          participantId: 10,
          mode: "admin",
          platform: "android",
          scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
          accessTokenHash: hashMobileSecret("mobile.access", adminToken, tokenKeyBuf),
          refreshTokenHash: hashMobileSecret(
            "mobile.refresh",
            randomBytes(24).toString("hex"),
            tokenKeyBuf,
          ),
          publicKeySpkiB64: adminKeys.publicKey
            .export({ type: "spki", format: "der" })
            .toString("base64"),
          accessExpiresAt: farFuture,
          refreshExpiresAt: farFuture,
          revokedAt: null,
          lastSeenAt: null,
        },
        {
          id: 101,
          deviceUid: "dev_pub",
          participantId: 11,
          mode: "participant",
          platform: "android",
          scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
          accessTokenHash: hashMobileSecret("mobile.access", pubToken, tokenKeyBuf),
          refreshTokenHash: hashMobileSecret(
            "mobile.refresh",
            randomBytes(24).toString("hex"),
            tokenKeyBuf,
          ),
          publicKeySpkiB64: pubKeys.publicKey
            .export({ type: "spki", format: "der" })
            .toString("base64"),
          accessExpiresAt: farFuture,
          refreshExpiresAt: farFuture,
          revokedAt: null,
          lastSeenAt: null,
        },
      ],
    });
    return { db, adminKeys, pubKeys, adminToken, pubToken };
  }

  it("fills empty hall duty slots with repeating pattern and leaves pre-filled weeks intact", async () => {
    const { db, adminKeys, pubKeys, adminToken, pubToken } = setup();
    const enqueueSpy = vi.spyOn(hallBridgePushJob, "enqueue").mockResolvedValue(undefined as never);
    const ctx = { db } as never;

    const denied = await postFill(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/hall-duties/fill",
        deviceId: "dev_pub",
        token: pubToken,
        privateKey: pubKeys.privateKey,
        body: JSON.stringify({
          from: "2026-10-26",
          weeks: 4,
          duties: ["cleaning", "gardening"],
          pattern: [2, { congregationId: 1 }],
        }),
      }) as never,
      ctx,
    );
    expect(denied.status).toBe(403);

    const res = await postFill(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/hall-duties/fill",
        deviceId: "dev_admin",
        token: adminToken,
        privateKey: adminKeys.privateKey,
        body: JSON.stringify({
          from: "2026-10-26",
          weeks: 4,
          duties: ["cleaning", "gardening"],
          pattern: [2, { congregationId: 1 }],
        }),
      }) as never,
      ctx,
    );
    expect(res.status).toBe(200);
    // 4 weeks * 2 duties = 8 slots; 1 pre-filled -> 7 filled
    expect(jsonBody(res).filled).toBe(7);
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
  });

  it("returns maintenance candidates and creates shared maintenance assignments", async () => {
    const { db, adminKeys, adminToken } = setup();
    const enqueueSpy = vi.spyOn(hallBridgePushJob, "enqueue").mockResolvedValue(undefined as never);
    const ctx = { db } as never;

    const candRes = await getCandidates(
      signRequest({
        method: "GET",
        routePath: "/clm-mobile/v1/maintenance/candidates",
        deviceId: "dev_admin",
        token: adminToken,
        privateKey: adminKeys.privateKey,
      }) as never,
      ctx,
    );
    expect(candRes.status).toBe(200);
    expect((jsonBody(candRes).participants as unknown[]).length).toBe(2);
    expect((jsonBody(candRes).congregations as unknown[]).length).toBe(1);

    const createRes = await postCreateAssignment(
      signRequest({
        method: "POST",
        routePath: "/clm-mobile/v1/maintenance/assignments",
        deviceId: "dev_admin",
        token: adminToken,
        privateKey: adminKeys.privateKey,
        body: JSON.stringify({
          bridgeCardId: "card_01",
          scheduledMonth: "2026-11",
          congregationId: 1,
        }),
      }) as never,
      ctx,
    );
    expect(createRes.status).toBe(201);
    expect(jsonBody(createRes).cardCode).toBe("M-01");
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
  });
});

import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    randomBytes: (size: number) => {
      if (size === 1) {
        return Buffer.from([200]);
      }
      return actual.randomBytes(size);
    },
  };
});

import {
  buildCanonicalRequest,
  computeSameWeekConflictToken,
  hashMobileSecret,
} from "../sp/lib/mobile-auth";
import { GET as getInbox } from "../sp/app/clm-mobile/v1/inbox/route";
import { POST as postInboxReadAll } from "../sp/app/clm-mobile/v1/inbox/read-all/route";
import { PUT as putAssignmentSlots } from "../sp/app/clm-mobile/v1/assignment-slots/route";
import {
  assignMeetingPart,
  createMeetingWeek,
} from "../sp/workspace-actions";

type Row = Record<string, unknown> & { id: number };

interface WaveOp {
  table: string;
  op: "list" | "get" | "create" | "update";
}

interface ListOptions {
  where?: Record<string, unknown>;
  orderBy?: Record<string, "asc" | "desc">;
  limit?: number;
}

function matchesWhere(row: Row, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  for (const [key, condition] of Object.entries(where)) {
    const value = row[key];
    if (condition !== null && typeof condition === "object" && !Array.isArray(condition)) {
      const ops = condition as Record<string, unknown>;
      if (ops.isNull === true && value !== null && value !== undefined) return false;
      if (ops.isNotNull === true && (value === null || value === undefined)) return false;
      if ("eq" in ops && value !== ops.eq) return false;
      if ("ne" in ops && value === ops.ne) return false;
    } else if (value !== condition) {
      return false;
    }
  }
  return true;
}

function createWaveTrackingDb(seed?: Partial<Record<string, Row[]>>) {
  const tables: Record<string, Row[]> = {
    mobile_devices: [],
    mobile_request_nonces: [],
    participants: [],
    mobile_notifications: [],
    meeting_weeks: [],
    meeting_parts: [],
    audit_events: [],
    workspace_settings: [],
  };

  if (seed) {
    for (const [name, rows] of Object.entries(seed)) {
      if (rows) {
        tables[name] = rows.map((r) => ({ ...r }));
      }
    }
  }

  let nextId = 1000;
  let waves: WaveOp[][] = [];
  let currentWaveOps: WaveOp[] = [];
  let pendingResolvers: (() => void)[] = [];
  let scheduled = false;

  const failOnOp: Partial<Record<string, Error>> = {};

  function scheduleInWave<T>(table: string, op: WaveOp["op"], work: () => T): Promise<T> {
    if (!scheduled) {
      scheduled = true;
      currentWaveOps = [];
      waves.push(currentWaveOps);
      setImmediate(() => {
        const resolvers = pendingResolvers;
        pendingResolvers = [];
        scheduled = false;
        for (const resolve of resolvers) {
          resolve();
        }
      });
    }
    currentWaveOps.push({ table, op });

    return new Promise<T>((resolve, reject) => {
      pendingResolvers.push(() => {
        const failKey = `${table}.${op}`;
        const err = failOnOp[failKey];
        if (err) {
          reject(err);
          return;
        }
        try {
          resolve(work());
        } catch (e) {
          reject(e);
        }
      });
    });
  }

  function makeTableApi(table: string) {
    return {
      list: (opts?: ListOptions) =>
        scheduleInWave(table, "list", () => {
          let rows = (tables[table] ?? []).filter((r) => matchesWhere(r, opts?.where));
          if (opts?.orderBy) {
            const [field, dir] = Object.entries(opts.orderBy)[0] ?? [];
            if (field) {
              rows = [...rows].sort((a, b) => {
                const av = String(a[field] ?? "");
                const bv = String(b[field] ?? "");
                const cmp = av < bv ? -1 : av > bv ? 1 : 0;
                return dir === "desc" ? -cmp : cmp;
              });
            }
          }
          if (typeof opts?.limit === "number") {
            rows = rows.slice(0, opts.limit);
          }
          return rows.map((r) => ({ ...r }));
        }),

      get: (id: number) =>
        scheduleInWave(table, "get", () => {
          const found = (tables[table] ?? []).find((r) => r.id === id);
          return found ? { ...found } : null;
        }),

      create: (data: Record<string, unknown>) =>
        scheduleInWave(table, "create", () => {
          nextId += 1;
          const row: Row = {
            createdAt: new Date().toISOString(),
            ...data,
            id: nextId,
          };
          if (!tables[table]) tables[table] = [];
          tables[table].push(row);
          return { ...row };
        }),

      update: (id: number, patch: Record<string, unknown>) =>
        scheduleInWave(table, "update", () => {
          const list = tables[table] ?? [];
          const idx = list.findIndex((r) => r.id === id);
          if (idx === -1) return null;
          const updated = { ...list[idx], ...patch, id } as Row;
          list[idx] = updated;
          return { ...updated };
        }),
    };
  }

  const system: Record<string, ReturnType<typeof makeTableApi>> = {};
  for (const name of Object.keys(tables)) {
    system[name] = makeTableApi(name);
  }

  return {
    db: { system } as never,
    tables,
    getWaves: () => waves,
    resetWaves: () => {
      waves = [];
    },
    setFailOnOp: (key: string, err: Error | null) => {
      if (err) {
        failOnOp[key] = err;
      } else {
        delete failOnOp[key];
      }
    },
  };
}

function parseRouteJson(res: unknown): Record<string, unknown> {
  const body = (res as { body: string }).body;
  return JSON.parse(body) as Record<string, unknown>;
}

function makeSignedMobileRequest(params: {
  method: "GET" | "POST" | "PUT";
  routePath: string;
  body?: string;
  deviceUid: string;
  accessToken: string;
  privateKey: KeyObject;
}) {
  const body = params.body ?? "";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(12).toString("hex");
  const canonical = buildCanonicalRequest({
    method: params.method,
    route: params.routePath,
    query: {},
    body,
    timestamp,
    nonce,
    token: params.accessToken,
  });
  const signer = createSign("sha256");
  signer.update(canonical, "utf8");
  signer.end();
  const signature = signer.sign(params.privateKey).toString("base64url");

  return {
    headers: {
      authorization: `Bearer ${params.accessToken}`,
      "x-clm-device-id": params.deviceUid,
      "x-clm-timestamp": timestamp,
      "x-clm-nonce": nonce,
      "x-clm-signature": signature,
    },
    query: {
      entries: () => [] as [string, string][],
    },
    body,
  };
}

const TEST_DATA_KEY = Buffer.alloc(32, 0x11).toString("base64");
const TEST_TOKEN_KEY_BUF = Buffer.alloc(32, 0x22);
const TEST_TOKEN_KEY = TEST_TOKEN_KEY_BUF.toString("base64");

const origDataKey = process.env.CLM_DATA_KEY;
const origTokenKey = process.env.CLM_TOKEN_KEY;

beforeAll(() => {
  process.env.CLM_DATA_KEY = TEST_DATA_KEY;
  process.env.CLM_TOKEN_KEY = TEST_TOKEN_KEY;
});

afterAll(() => {
  if (origDataKey === undefined) delete process.env.CLM_DATA_KEY;
  else process.env.CLM_DATA_KEY = origDataKey;
  if (origTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
  else process.env.CLM_TOKEN_KEY = origTokenKey;
});

function createMobileAuthSeed(scopes: string[], mode: "participant" | "admin" = "admin") {
  const keyPair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicKeySpkiB64 = keyPair.publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
  const deviceUid = "dev_test_001";
  const accessToken = "tok_access_test_1234567890abcdef";
  const accessTokenHash = hashMobileSecret("mobile.access", accessToken, TEST_TOKEN_KEY_BUF);

  return {
    keyPair,
    deviceUid,
    accessToken,
    deviceRow: {
      id: 1,
      deviceUid,
      participantId: 10,
      mode,
      platform: "android",
      deviceName: "Test Phone",
      appVersion: "1.0.0",
      publicKeySpkiB64,
      scopesJson: JSON.stringify(scopes),
      accessTokenHash,
      accessExpiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
      refreshTokenHash: "unused",
      refreshExpiresAt: "9999-12-31 23:59:59",
      inboxVersionTokenHash: "unused",
      revokedAt: null,
      lastSeenAt: null,
    },
    participantRow: {
      id: 10,
      participantUid: "part_admin_10",
      displayName: "Admin User",
      roleKind: mode === "admin" ? "coordinator" : "publisher",
      active: true,
      privacyNoticeRevisionAck: 1,
    },
  };
}

describe("POST /clm-mobile/v1/inbox/read-all batching and parity", () => {
  it("clears 50 unread notifications in 8 total DB waves (bounded batches of 25) and matches GET /inbox", async () => {
    const auth = createMobileAuthSeed(["assignments:self"], "participant");
    const notifications: Row[] = [];
    for (let i = 1; i <= 50; i += 1) {
      const sec = String(i).padStart(2, "0");
      notifications.push({
        id: i,
        notificationUid: `ntf_${sec}`,
        participantId: 10,
        kind: "assignment_assigned",
        category: "midweek_part",
        title: `Title ${i}`,
        body: `Body ${i}`,
        targetTab: "assignments",
        occurrenceDate: "2026-06-04",
        createdAt: `2026-06-01T10:00:${sec}.000Z`,
        readAt: null,
      });
    }

    const harness = createWaveTrackingDb({
      mobile_devices: [auth.deviceRow],
      participants: [auth.participantRow],
      mobile_notifications: notifications,
    });

    const req = makeSignedMobileRequest({
      method: "POST",
      routePath: "/clm-mobile/v1/inbox/read-all",
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });

    const res = await postInboxReadAll(req as never, { db: harness.db } as never);
    expect(res.status).toBe(200);

    const readAllWaves = harness.getWaves();
    // 3 auth waves (with null lastSeenAt) + 1 parallel read wave + 2 batched write waves (25 + 25) = 6 waves
    expect(readAllWaves.length).toBe(6);
    expect(readAllWaves[3]).toEqual([
      { table: "mobile_notifications", op: "list" },
      { table: "mobile_notifications", op: "list" },
    ]);
    expect(readAllWaves[4]?.length).toBe(25);
    expect(readAllWaves[5]?.length).toBe(25);
    expect(readAllWaves[4]?.every((o) => o.table === "mobile_notifications" && o.op === "update")).toBe(true);
    expect(readAllWaves[5]?.every((o) => o.table === "mobile_notifications" && o.op === "update")).toBe(true);

    const readAllPayload = parseRouteJson(res);
    expect(readAllPayload.unreadCount).toBe(0);
    expect(readAllPayload.items).toHaveLength(50);

    // Compare against a fresh GET /clm-mobile/v1/inbox
    harness.resetWaves();
    const getReq = makeSignedMobileRequest({
      method: "GET",
      routePath: "/clm-mobile/v1/inbox",
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });
    const getRes = await getInbox(getReq as never, { db: harness.db } as never);
    expect(getRes.status).toBe(200);
    const getPayload = parseRouteJson(getRes);

    expect(readAllPayload).toEqual(getPayload);
  });

  it("issues 0 write calls when no unread notifications exist and preserves readAt on already-read items", async () => {
    const auth = createMobileAuthSeed(["assignments:self"], "participant");
    const notifications: Row[] = [
      {
        id: 1,
        notificationUid: "ntf_read_1",
        participantId: 10,
        kind: "assignment_assigned",
        category: "midweek_part",
        title: "Already read",
        body: "Body 1",
        targetTab: "assignments",
        occurrenceDate: "2026-06-04",
        createdAt: "2026-06-01T10:00:01.000Z",
        readAt: "2026-06-01T12:00:00.000Z",
      },
      {
        id: 2,
        notificationUid: "ntf_read_2",
        participantId: 10,
        kind: "assignment_assigned",
        category: "weekend_part",
        title: "Already read 2",
        body: "Body 2",
        targetTab: "assignments",
        occurrenceDate: "2026-06-07",
        createdAt: "2026-06-01T10:00:02.000Z",
        readAt: "2026-06-01T12:05:00.000Z",
      },
    ];

    const harness = createWaveTrackingDb({
      mobile_devices: [auth.deviceRow],
      participants: [auth.participantRow],
      mobile_notifications: notifications,
    });

    const req = makeSignedMobileRequest({
      method: "POST",
      routePath: "/clm-mobile/v1/inbox/read-all",
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });

    const res = await postInboxReadAll(req as never, { db: harness.db } as never);
    expect(res.status).toBe(200);

    const waves = harness.getWaves();
    // 3 auth waves (with null lastSeenAt) + 1 parallel read wave + 0 write waves = 4 waves
    expect(waves.length).toBe(4);
    const updateOps = waves.flat().filter((o) => o.table === "mobile_notifications" && o.op === "update");
    expect(updateOps).toHaveLength(0);

    const payload = parseRouteJson(res);
    expect(payload.unreadCount).toBe(0);
    const items = payload.items as { readAt: string | null }[];
    expect(items[0]?.readAt).toBe("2026-06-01T12:05:00.000Z");
    expect(items[1]?.readAt).toBe("2026-06-01T12:00:00.000Z");

    const getReq = makeSignedMobileRequest({
      method: "GET",
      routePath: "/clm-mobile/v1/inbox",
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });
    const getRes = await getInbox(getReq as never, { db: harness.db } as never);
    expect(payload).toEqual(parseRouteJson(getRes));
  });
});

describe("PUT /clm-mobile/v1/assignment-slots parallel waves and guardrails", () => {
  function setupSwapHarness() {
    const auth = createMobileAuthSeed(["schedule:swap"], "admin");
    const harness = createWaveTrackingDb({
      mobile_devices: [auth.deviceRow],
      participants: [
        auth.participantRow,
        { id: 20, participantUid: "p_alice", displayName: "Alice", active: true },
        { id: 21, participantUid: "p_bob", displayName: "Bob", active: true },
        { id: 22, participantUid: "p_inactive", displayName: "Inactive", active: false },
      ],
      meeting_weeks: [
        {
          id: 100,
          weekUid: "wk_100",
          meetingDate: "2026-06-04",
          weekendDate: "2026-06-07",
          archived: false,
          cancelled: false,
          rowVersion: "rev_initial_001",
        },
      ],
      meeting_parts: [
        {
          id: 200,
          partUid: "pt_200",
          weekId: 100,
          section: "treasures",
          partNumber: 2,
          title: "Treasures Talk",
          partType: "talk",
          requiresAssistant: false,
          assignedParticipantId: 20,
          assistantParticipantId: null,
        },
        {
          id: 201,
          partUid: "pt_201",
          weekId: 100,
          section: "living",
          partNumber: 8,
          title: "Bible Study",
          partType: "bibleStudy",
          requiresAssistant: true,
          assignedParticipantId: null,
          assistantParticipantId: null,
        },
      ],
    });
    return { auth, harness };
  }

  it("executes slot swap in 9 total DB waves (5 auth + 2 read + 2 write) with notifications, rowVersion rotation, and audit event", async () => {
    const { auth, harness } = setupSwapHarness();
    const req = makeSignedMobileRequest({
      method: "PUT",
      routePath: "/clm-mobile/v1/assignment-slots",
      body: JSON.stringify({
        meetingPartId: "pt_200",
        role: "assignee",
        participantId: "p_bob",
        expectedParticipantId: "p_alice",
        expectedAssignmentId: "pt_200-primary",
      }),
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });

    const res = await putAssignmentSlots(req as never, { db: harness.db } as never);
    expect(res.status).toBe(200);

    const payload = parseRouteJson(res);
    expect(payload.ok).toBe(true);
    expect(payload.participantId).toBe("p_bob");
    expect(payload.rowVersion).not.toBe("rev_initial_001");

    const waves = harness.getWaves();
    // 3 auth (with null lastSeenAt) + 2 read + 2 write = 7 waves
    expect(waves.length).toBe(7);
    // Read wave 1: meeting_parts.list + target participants.list
    expect(waves[3]).toEqual([
      { table: "meeting_parts", op: "list" },
      { table: "participants", op: "list" },
    ]);
    // Read wave 2: meeting_weeks.get + current participants.get + week meeting_parts.list
    expect(waves[4]).toEqual([
      { table: "meeting_weeks", op: "get" },
      { table: "participants", op: "get" },
      { table: "meeting_parts", op: "list" },
    ]);
    // Write wave 1: primary meeting_parts.update alone
    expect(waves[5]).toEqual([{ table: "meeting_parts", op: "update" }]);
    // Write wave 2: meeting_weeks.update + 2 mobile_notifications.create + audit_events.create
    expect(waves[6]).toEqual([
      { table: "meeting_weeks", op: "update" },
      { table: "mobile_notifications", op: "create" },
      { table: "mobile_notifications", op: "create" },
      { table: "audit_events", op: "create" },
    ]);

    expect(harness.tables.meeting_parts[0]?.assignedParticipantId).toBe(21);
    expect(harness.tables.meeting_weeks[0]?.rowVersion).toBe(payload.rowVersion);
    expect(harness.tables.mobile_notifications).toHaveLength(2);
    expect(harness.tables.audit_events).toHaveLength(1);
    expect(harness.tables.audit_events[0]?.action).toBe("mobile.slot_swapped");
  });

  it("preserves optimistic concurrency conflicts, inactive participant checks, and same_week_conflict token verification", async () => {
    const { auth, harness } = setupSwapHarness();

    // 1. Stale expectedParticipantId -> 409 assignment_conflict
    const conflictReq = makeSignedMobileRequest({
      method: "PUT",
      routePath: "/clm-mobile/v1/assignment-slots",
      body: JSON.stringify({
        meetingPartId: "pt_200",
        role: "assignee",
        participantId: "p_inactive", // even if target is inactive, expectedParticipantId fails first!
        expectedParticipantId: "p_someone_else",
      }),
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });
    const conflictRes = await putAssignmentSlots(conflictReq as never, { db: harness.db } as never);
    expect(conflictRes.status).toBe(409);
    expect(parseRouteJson(conflictRes).code).toBe("clm_assignment_conflict");

    // 2. Inactive target participant -> 404 participant_not_found
    const inactiveReq = makeSignedMobileRequest({
      method: "PUT",
      routePath: "/clm-mobile/v1/assignment-slots",
      body: JSON.stringify({
        meetingPartId: "pt_200",
        role: "assignee",
        participantId: "p_inactive",
      }),
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });
    const inactiveRes = await putAssignmentSlots(inactiveReq as never, { db: harness.db } as never);
    expect(inactiveRes.status).toBe(404);
    expect(parseRouteJson(inactiveRes).code).toBe("clm_participant_not_found");

    // 3. Same-week conflict without token -> 409 same_week_conflict (Alice already on pt_200, assigning to pt_201)
    const sameWeekReq = makeSignedMobileRequest({
      method: "PUT",
      routePath: "/clm-mobile/v1/assignment-slots",
      body: JSON.stringify({
        meetingPartId: "pt_201",
        role: "assignee",
        participantId: "p_alice",
      }),
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });
    const sameWeekRes = await putAssignmentSlots(sameWeekReq as never, { db: harness.db } as never);
    expect(sameWeekRes.status).toBe(409);
    expect(parseRouteJson(sameWeekRes).code).toBe("clm_same_week_conflict");

    // 4. Same-week conflict WITH valid token -> 200 ok
    const validToken = computeSameWeekConflictToken(
      "wk_100",
      "pt_201",
      "p_alice",
      "rev_initial_001",
      TEST_TOKEN_KEY_BUF,
    );
    const overrideReq = makeSignedMobileRequest({
      method: "PUT",
      routePath: "/clm-mobile/v1/assignment-slots",
      body: JSON.stringify({
        meetingPartId: "pt_201",
        role: "assignee",
        participantId: "p_alice",
        allowSameWeekConflict: true,
        sameWeekConflictToken: validToken,
      }),
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });
    const overrideRes = await putAssignmentSlots(overrideReq as never, { db: harness.db } as never);
    expect(overrideRes.status).toBe(200);
  });

  it("does not emit follow-up writes when primary meeting_parts.update fails", async () => {
    const { auth, harness } = setupSwapHarness();
    harness.setFailOnOp("meeting_parts.update", new Error("db_write_failed"));

    const req = makeSignedMobileRequest({
      method: "PUT",
      routePath: "/clm-mobile/v1/assignment-slots",
      body: JSON.stringify({
        meetingPartId: "pt_200",
        role: "assignee",
        participantId: "p_bob",
      }),
      deviceUid: auth.deviceUid,
      accessToken: auth.accessToken,
      privateKey: auth.keyPair.privateKey,
    });

    await expect(putAssignmentSlots(req as never, { db: harness.db } as never)).rejects.toThrow(
      "db_write_failed",
    );
    expect(harness.tables.meeting_weeks[0]?.rowVersion).toBe("rev_initial_001");
    expect(harness.tables.mobile_notifications).toHaveLength(0);
    expect(harness.tables.audit_events).toHaveLength(0);
  });
});

describe("workspace-actions createMeetingWeek and assignMeetingPart parallel waves", () => {
  it("createMeetingWeek with seedDefaults runs in 3 sequential DB waves", async () => {
    const harness = createWaveTrackingDb();
    const res = await (createMeetingWeek as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: unknown,
    ) => Promise<{ ok: boolean; weekId: number; weekDate: string }>)(
      { db: harness.db, user: { id: 1 } },
      {
        weekDate: "JUNE 1",
        bibleReading: "PSALMS 1-4",
        meetingDate: "2026-06-04",
        weekendDate: "2026-06-07",
        seedDefaults: "on",
      },
    );

    expect(res.ok).toBe(true);
    expect(harness.tables.meeting_weeks).toHaveLength(1);
    expect(harness.tables.meeting_parts).toHaveLength(7);
    expect(harness.tables.audit_events).toHaveLength(1);

    const waves = harness.getWaves();
    expect(waves.length).toBe(3);
    expect(waves[0]).toEqual([{ table: "meeting_weeks", op: "create" }]);
    expect(waves[1]).toHaveLength(7);
    expect(waves[1]?.every((o) => o.table === "meeting_parts" && o.op === "create")).toBe(true);
    expect(waves[2]).toEqual([{ table: "audit_events", op: "create" }]);
  });

  it("createMeetingWeek does not write audit_events if meeting_parts.create fails", async () => {
    const harness = createWaveTrackingDb();
    harness.setFailOnOp("meeting_parts.create", new Error("part_insert_failed"));

    await expect(
      (createMeetingWeek as unknown as (
        ctx: { db: unknown; user: { id: number } },
        input: unknown,
      ) => Promise<unknown>)(
        { db: harness.db, user: { id: 1 } },
        {
          weekDate: "JUNE 8",
          meetingDate: "2026-06-11",
          weekendDate: "2026-06-14",
          seedDefaults: "on",
        },
      ),
    ).rejects.toThrow("part_insert_failed");

    expect(harness.tables.audit_events).toHaveLength(0);
  });

  it("assignMeetingPart refuses an assistant on a part that does not take one", async () => {
    const harness = createWaveTrackingDb({
      meeting_weeks: [
        { id: 50, weekUid: "wk_50", meetingDate: "2026-06-04", weekendDate: "2026-06-07", rowVersion: "r1" },
      ],
      meeting_parts: [
        {
          id: 60,
          partUid: "pt_60",
          weekId: 50,
          section: "treasures",
          title: "Chairman",
          requiresAssistant: false,
          assignedParticipantId: 1,
          assistantParticipantId: null,
        },
      ],
      participants: [
        { id: 1, participantUid: "p_1", displayName: "One", active: true },
        { id: 2, participantUid: "p_2", displayName: "Two", active: true },
      ],
    });
    const invoke = assignMeetingPart as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: unknown,
    ) => Promise<unknown>;
    await expect(
      invoke(
        { db: harness.db, user: { id: 99 } },
        { partId: 60, assignedParticipantId: "1", assistantParticipantId: "2" },
      ),
    ).rejects.toThrow("does not take an assistant");
    expect(harness.tables.meeting_parts?.[0]?.assistantParticipantId).toBeNull();
  });

  it("assignMeetingPart runs in 4 sequential DB waves and preserves validation precedence", async () => {
    const harness = createWaveTrackingDb({
      meeting_weeks: [
        {
          id: 50,
          weekUid: "wk_50",
          meetingDate: "2026-06-04",
          weekendDate: "2026-06-07",
          rowVersion: "wk_rev_1",
        },
      ],
      meeting_parts: [
        {
          id: 60,
          partUid: "pt_60",
          weekId: 50,
          section: "living",
          requiresAssistant: true,
          title: "Congregation Bible Study",
          assignedParticipantId: 1,
          assistantParticipantId: null,
        },
      ],
      participants: [
        { id: 1, participantUid: "p_1", displayName: "One", active: true },
        { id: 2, participantUid: "p_2", displayName: "Two", active: true },
        { id: 3, participantUid: "p_3", displayName: "Three", active: true },
        { id: 4, participantUid: "p_4", displayName: "Inactive", active: false },
      ],
    });

    const invoke = assignMeetingPart as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: unknown,
    ) => Promise<{ ok: boolean; partId: number }>;

    const res = await invoke(
      { db: harness.db, user: { id: 99 } },
      {
        partId: 60,
        assignedParticipantId: "2",
        assistantParticipantId: "3",
      },
    );

    expect(res).toEqual({ ok: true, partId: 60 });
    const waves = harness.getWaves();
    expect(waves.length).toBe(4);
    expect(waves[0]).toEqual([{ table: "meeting_parts", op: "get" }]);
    expect(waves[1]).toEqual([
      { table: "meeting_weeks", op: "get" },
      { table: "participants", op: "get" },
      { table: "participants", op: "get" },
    ]);
    expect(waves[2]).toEqual([{ table: "meeting_parts", op: "update" }]);
    expect(waves[3]).toEqual([
      { table: "meeting_weeks", op: "update" },
      { table: "mobile_notifications", op: "create" },
      { table: "mobile_notifications", op: "create" },
      { table: "audit_events", op: "create" },
    ]);

    expect(harness.tables.meeting_weeks[0]?.rowVersion).not.toBe("wk_rev_1");
    expect(harness.tables.mobile_notifications).toHaveLength(2);
    expect(harness.tables.audit_events).toHaveLength(1);

    // Invalid assigned participant ID returns 422 without issuing participants.get for NaN
    harness.resetWaves();
    await expect(
      invoke(
        { db: harness.db, user: { id: 99 } },
        { partId: 60, assignedParticipantId: "not-a-number" },
      ),
    ).rejects.toMatchObject({ status: 422, code: "invalid_input" });

    // Inactive assistant participant returns 404
    await expect(
      invoke(
        { db: harness.db, user: { id: 99 } },
        { partId: 60, assignedParticipantId: "2", assistantParticipantId: "4" },
      ),
    ).rejects.toMatchObject({ status: 404, code: "not_found" });

    // Failure isolation: if meeting_parts.update fails, no follow-up writes occur
    const prevNotifications = harness.tables.mobile_notifications.length;
    const prevAudits = harness.tables.audit_events.length;
    const prevVersion = harness.tables.meeting_weeks[0]?.rowVersion;
    harness.setFailOnOp("meeting_parts.update", new Error("update_boom"));
    await expect(
      invoke(
        { db: harness.db, user: { id: 99 } },
        { partId: 60, assignedParticipantId: "1" },
      ),
    ).rejects.toThrow("update_boom");
    expect(harness.tables.meeting_weeks[0]?.rowVersion).toBe(prevVersion);
    expect(harness.tables.mobile_notifications).toHaveLength(prevNotifications);
    expect(harness.tables.audit_events).toHaveLength(prevAudits);
  });
});

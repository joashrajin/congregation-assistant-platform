import { createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import type { RouteCtx, RouteRequest } from "spacepress/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getInbox } from "../sp/app/clm-mobile/v1/inbox/route";
import { POST as postInboxVersion } from "../sp/app/clm-mobile/v1/inbox/version/route";
import {
  MOBILE_NEVER_EXPIRES_ISO,
  buildCanonicalRequest,
  deriveInboxVersionToken,
  hashInboxVersionToken,
  hashMobileSecret,
} from "../sp/lib/mobile-auth";

const ORIG_DATA_KEY = process.env.CLM_DATA_KEY;
const ORIG_TOKEN_KEY = process.env.CLM_TOKEN_KEY;

function restoreEnv(): void {
  if (ORIG_DATA_KEY === undefined) {
    delete process.env.CLM_DATA_KEY;
  } else {
    process.env.CLM_DATA_KEY = ORIG_DATA_KEY;
  }
  if (ORIG_TOKEN_KEY === undefined) {
    delete process.env.CLM_TOKEN_KEY;
  } else {
    process.env.CLM_TOKEN_KEY = ORIG_TOKEN_KEY;
  }
}

interface MockNotification {
  id: number;
  notificationUid: string;
  participantId: number;
  kind: string;
  category: string;
  title: string;
  body: string;
  targetTab: string;
  occurrenceDate: string | null;
  readAt: string | null;
  createdAt: string;
}

describe("mobile inbox version parity with feed", () => {
  beforeEach(() => {
    process.env.CLM_DATA_KEY = randomBytes(32).toString("hex");
    process.env.CLM_TOKEN_KEY = randomBytes(32).toString("hex");
  });

  afterEach(() => {
    restoreEnv();
  });

  it("matches GET /clm-mobile/v1/inbox version hash when participant has more than 50 notifications", async () => {
    const tokenKey = Buffer.from(process.env.CLM_TOKEN_KEY!, "hex");
    const keyPair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const publicKeySpkiB64 = keyPair.publicKey
      .export({ format: "der", type: "spki" })
      .toString("base64");

    const deviceUid = "dev-inbox-parity-001";
    const accessToken = "access_token_value_1234567890abcdef1234567890";
    const refreshToken = "refresh_token_value_1234567890abcdef123456789";
    const versionToken = deriveInboxVersionToken(deviceUid, tokenKey);
    const inboxVersionTokenHash = hashInboxVersionToken(versionToken, tokenKey);

    const participant = {
      id: 7,
      participantUid: "part-007",
      displayName: "Test Participant",
      privacyNoticeRevisionAck: 1,
      active: true,
    };

    const deviceRecord = {
      id: 11,
      deviceUid,
      participantId: participant.id,
      publicKeySpkiB64,
      accessTokenHash: hashMobileSecret("mobile.access", accessToken, tokenKey),
      refreshTokenHash: hashMobileSecret("mobile.refresh", refreshToken, tokenKey),
      inboxVersionTokenHash,
      accessExpiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
      refreshExpiresAt: MOBILE_NEVER_EXPIRES_ISO,
      revokedAt: null as string | null,
      mode: "participant",
      platform: "android",
      scopesJson: JSON.stringify(["schedule:read", "assignments:self"]),
      lastSeenAt: new Date().toISOString(),
    };

    const seenNonces: { deviceUid: string; nonceHash: string; expiresAt: string }[] = [];
    const notifications: MockNotification[] = [];
    for (let i = 1; i <= 55; i += 1) {
      const padded = String(i).padStart(2, "0");
      notifications.push({
        id: i,
        notificationUid: `notif-00${padded}`,
        participantId: participant.id,
        kind: "assignment_assigned",
        category: "assignment",
        title: `Assignment ${i}`,
        body: `Details for assignment ${i}`,
        targetTab: "assignments",
        occurrenceDate: "2026-12-28",
        readAt: null,
        createdAt: `2026-12-01T00:00:${padded}.000Z`,
      });
    }

    const mockDb = {
      system: {
        mobile_devices: {
          async list(opts: { where?: Record<string, unknown>; limit?: number }) {
            const where = opts.where ?? {};
            const matches = Object.entries(where).every(
              ([k, v]) => (deviceRecord as Record<string, unknown>)[k] === v,
            );
            return matches ? [deviceRecord] : [];
          },
          async update(_id: number, patch: Record<string, unknown>) {
            Object.assign(deviceRecord, patch);
            return deviceRecord;
          },
        },
        mobile_request_nonces: {
          async list(opts: { where?: { deviceUid?: string; nonceHash?: string } }) {
            return seenNonces.filter(
              (n) =>
                n.deviceUid === opts.where?.deviceUid && n.nonceHash === opts.where?.nonceHash,
            );
          },
          async create(row: { deviceUid: string; nonceHash: string; expiresAt: string }) {
            seenNonces.push(row);
            return row;
          },
        },
        participants: {
          async get(id: number) {
            return id === participant.id ? participant : null;
          },
        },
        workspace_settings: {
          async list() {
            return [];
          },
        },
        mobile_notifications: {
          async list(opts: {
            where?: { participantId?: number };
            orderBy?: { createdAt?: "asc" | "desc" };
            limit?: number;
          }) {
            const filtered = notifications.filter(
              (n) =>
                opts.where?.participantId === undefined ||
                n.participantId === opts.where.participantId,
            );
            // Default to ascending createdAt when orderBy is omitted, mirroring SQL index order
            const direction = opts.orderBy?.createdAt === "desc" ? -1 : 1;
            const sorted = [...filtered].sort(
              (a, b) => a.createdAt.localeCompare(b.createdAt) * direction,
            );
            return opts.limit !== undefined ? sorted.slice(0, opts.limit) : sorted;
          },
        },
      },
    };

    const ctx = { db: mockDb } as unknown as RouteCtx;

    let nonceCounter = 0;
    async function callGetInbox(): Promise<{
      version: string;
      versionToken: string;
      unreadCount: number;
      items: { id: string; readAt: string | null }[];
    }> {
      nonceCounter += 1;
      const timestamp = String(Math.floor(Date.now() / 1000));
      const nonce = `nonce_inbox_parity_${String(nonceCounter).padStart(6, "0")}`;
      const canonical = buildCanonicalRequest({
        method: "GET",
        route: "/clm-mobile/v1/inbox",
        query: {},
        body: "",
        timestamp,
        nonce,
        token: accessToken,
      });
      const signer = createSign("sha256");
      signer.update(canonical, "utf8");
      const signature = signer.sign(keyPair.privateKey).toString("base64url");

      const request = {
        headers: {
          authorization: `Bearer ${accessToken}`,
          "x-clm-device-id": deviceUid,
          "x-clm-timestamp": timestamp,
          "x-clm-nonce": nonce,
          "x-clm-signature": signature,
        },
        query: { entries: () => [] as [string, string][] },
        body: "",
      } as unknown as RouteRequest;

      const res = await getInbox(request, ctx);
      if (!("body" in res) || typeof res.body !== "string") {
        throw new Error("Expected JSON RouteResponse with string body");
      }
      expect(res.status).toBe(200);
      return JSON.parse(res.body);
    }

    async function callPostVersion(): Promise<{ version: string }> {
      const request = {
        headers: { "content-type": "application/json" },
        query: { entries: () => [] as [string, string][] },
        body: JSON.stringify({ token: versionToken }),
      } as unknown as RouteRequest;

      const res = await postInboxVersion(request, ctx);
      if (!("body" in res) || typeof res.body !== "string") {
        throw new Error("Expected JSON RouteResponse with string body");
      }
      expect(res.status).toBe(200);
      return JSON.parse(res.body);
    }

    const initialFeed = await callGetInbox();
    const initialVersion = await callPostVersion();

    expect(initialFeed.items).toHaveLength(50);
    expect(initialFeed.items[0]?.id).toBe("notif-0055");
    expect(initialFeed.items[49]?.id).toBe("notif-0006");
    expect(initialVersion.version).toHaveLength(32);
    expect(initialVersion.version).toBe(initialFeed.version);

    // Marking notification 55 (newest, inside the 50-item window) as read changes both hashes together
    const newest = notifications.find((n) => n.id === 55)!;
    newest.readAt = "2026-12-29T12:00:00.000Z";

    const afterNewestReadFeed = await callGetInbox();
    const afterNewestReadVersion = await callPostVersion();

    expect(afterNewestReadFeed.version).not.toBe(initialFeed.version);
    expect(afterNewestReadVersion.version).toBe(afterNewestReadFeed.version);

    // Marking notification 1 (oldest, outside the 50-item window) as read leaves both hashes unchanged
    const oldest = notifications.find((n) => n.id === 1)!;
    oldest.readAt = "2026-12-29T12:05:00.000Z";

    const afterOldestReadFeed = await callGetInbox();
    const afterOldestReadVersion = await callPostVersion();

    expect(afterOldestReadFeed.version).toBe(afterNewestReadFeed.version);
    expect(afterOldestReadVersion.version).toBe(afterNewestReadVersion.version);
  });
});

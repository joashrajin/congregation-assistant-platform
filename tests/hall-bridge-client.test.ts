import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SystemDb } from "spacepress/server";
import { encryptEnvelope } from "../sp/lib/crypto";
import {
  buildSignedBridgeHeaders,
  extractBridgePath,
  parseHallRotaLink,
  parsePairingPayload,
  pullChangesFromHost,
  slugifyPeerId,
} from "../sp/lib/hall-bridge-client";
import { BRIDGE_SECRET_PURPOSE, verifyBridgeSignature } from "../sp/lib/hall-bridge";
import { setOutboundDnsResolver } from "../sp/lib/outbound-http";
import { hallBridgeSyncCron } from "../sp/hall-bridge-sync";
import { resolveNodeDnsRecords } from "./setup-outbound-dns";

describe("sp/lib/hall-bridge-client", () => {
  const originalDataKey = process.env.CLM_DATA_KEY;
  const originalTokenKey = process.env.CLM_TOKEN_KEY;

  afterEach(() => {
    vi.unstubAllGlobals();
    setOutboundDnsResolver(resolveNodeDnsRecords);
    if (originalDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = originalDataKey;
    if (originalTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = originalTokenKey;
  });

  it("slugifies congregation display names safely", () => {
    expect(slugifyPeerId("Lakeside South")).toBe("lakeside-south");
    expect(slugifyPeerId("  Riverside (Main Hall)! ")).toBe("riverside-main-hall");
    expect(slugifyPeerId("A")).toBe("congregation");
  });

  it("validates pairing JSON strictly and requires https://", () => {
    const valid = parsePairingPayload(
      JSON.stringify({
        hostBaseUrl: "https://riverside.example.org/wp-json/clm-hall-bridge/v1/",
        hostPeerId: "Riverside",
        hallUid: "hall_riverside_001",
        hallName: "Riverside Kingdom Hall",
        token: "abcdefghijklmnopqrstuvwxyz012345",
      }),
    );
    expect(valid).toEqual({
      hostBaseUrl: "https://riverside.example.org/wp-json/clm-hall-bridge/v1",
      hostPeerId: "riverside",
      hallUid: "hall_riverside_001",
      hallName: "Riverside Kingdom Hall",
      token: "abcdefghijklmnopqrstuvwxyz012345",
    });

    expect(
      parsePairingPayload(
        JSON.stringify({
          hostBaseUrl: "http://insecure.example.org/clm-hall-bridge/v1",
          hostPeerId: "riverside",
          hallUid: "hall_riverside_001",
          token: "abcdefghijklmnopqrstuvwxyz012345",
        }),
      ),
    ).toBeNull();
    expect(parsePairingPayload("not-json")).toBeNull();
  });

  it("parses legacy WordPress Hall_Rota_Link URLs with #k= fragment", () => {
    const key = "A".repeat(43);
    const parsed = parseHallRotaLink(`https://riverside.example.org/clm/hall-rota/#k=${key}`);
    expect(parsed).toEqual({
      origin: "https://riverside.example.org",
      endpointUrl: "https://riverside.example.org/wp-json/clm-mobile/v1/hall-rota",
      key,
    });

    expect(parseHallRotaLink(`http://riverside.example.org/clm/hall-rota/#k=${key}`)).toBeNull();
    expect(parseHallRotaLink("https://riverside.example.org/clm/hall-rota/#k=too-short")).toBeNull();
  });

  it("extracts bridge paths and builds verifiable CLM-HALL-BRIDGE-V1 headers", () => {
    const path = extractBridgePath(
      "https://riverside.example.org/wp-json/clm-hall-bridge/v1/",
      "/changes",
    );
    expect(path).toBe("/wp-json/clm-hall-bridge/v1/changes");

    const headers = buildSignedBridgeHeaders({
      secret: "shared-secret-value",
      peerId: "lakeside-south",
      method: "GET",
      pathAndQuery: `${path}?since=2026-12-28T00%3A00%3A00Z`,
      rawBody: "",
      timestampSec: 1766935800,
      nonce: "nonce-1234567890abcdef",
    });

    expect(headers["x-clm-bridge-version"]).toBe("1");
    expect(headers["x-clm-bridge-peer"]).toBe("lakeside-south");
    expect(
      verifyBridgeSignature(
        "shared-secret-value",
        "GET",
        `${path}?since=2026-12-28T00%3A00%3A00Z`,
        headers["x-clm-bridge-timestamp"] ?? "",
        headers["x-clm-bridge-nonce"] ?? "",
        "",
        headers["x-clm-bridge-signature"] ?? "",
      ),
    ).toBe(true);
  });

  it("passes AbortSignal to pullChangesFromHost fetch and propagates timeout errors", async () => {
    setOutboundDnsResolver(async () => ["93.184.216.34"]);
    const updatedPeers: { id: number; patch: Record<string, unknown> }[] = [];
    const mockDb = {
      hall_bridge_duties: { list: async () => [], create: async () => ({ id: 1 }), update: async () => ({ id: 1 }) },
      hall_bridge_cards: { list: async () => [], create: async () => ({ id: 1 }), update: async () => ({ id: 1 }) },
      hall_bridge_assignments: { list: async () => [], create: async () => ({ id: 1 }), update: async () => ({ id: 1 }) },
      hall_bridge_peers: {
        update: async (id: number, patch: Record<string, unknown>) => {
          updatedPeers.push({ id, patch });
          return { id, ...patch };
        },
      },
    } as unknown as SystemDb;

    const hostPeer = {
      id: 7,
      peerId: "riverside",
      hallUid: "hall_riverside_001",
      baseUrl: "https://riverside.example.org/wp-json/clm-hall-bridge/v1",
      secretEncrypted: "enc",
      lastWatermark: null,
    };

    let receivedSignal: unknown;
    vi.stubGlobal("fetch", async (_url: string, init?: { signal?: AbortSignal }) => {
      receivedSignal = init?.signal;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          hallDuties: [],
          maintenanceCards: [],
          maintenanceAssignments: [],
          watermark: "2026-12-30T12:00:00.000Z",
        }),
      };
    });

    const result = await pullChangesFromHost(
      mockDb,
      hostPeer,
      randomBytes(32),
      "lakeside-south",
      () => "shared-secret",
    );
    expect(receivedSignal).toBeInstanceOf(AbortSignal);
    expect(result).toEqual({
      applied: 0,
      skipped: 0,
      watermark: "2026-12-30T12:00:00.000Z",
    });
    expect(updatedPeers).toHaveLength(1);
    expect(updatedPeers[0]?.patch.lastWatermark).toBe("2026-12-30T12:00:00.000Z");

    // Timeout / abort error propagates
    vi.stubGlobal("fetch", async (_url: string, init?: { signal?: AbortSignal }) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });

    await expect(
      pullChangesFromHost(mockDb, hostPeer, randomBytes(32), "lakeside-south", () => "shared-secret"),
    ).rejects.toThrow(/timed out/);
  });

  it("batches hallBridgeSyncCron host pulls concurrently (max 5) and isolates failed hosts", async () => {
    setOutboundDnsResolver(async () => ["93.184.216.34"]);
    const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const dataKeyHex = randomBytes(32).toString("hex");
    const tokenKeyHex = randomBytes(32).toString("hex");
    const dataKeyBuf = Buffer.from(dataKeyHex, "hex");
    process.env.CLM_DATA_KEY = dataKeyHex;
    process.env.CLM_TOKEN_KEY = tokenKeyHex;

    const hostPeers = Array.from({ length: 10 }, (_, idx) => ({
      id: idx + 1,
      peerId: `host-${idx + 1}`,
      hallUid: `hall_${idx + 1}`,
      role: "host",
      baseUrl: `https://host-${idx + 1}.example.org/wp-json/clm-hall-bridge/v1`,
      secretEncrypted: encryptEnvelope(
        `secret-${idx + 1}`,
        { purpose: BRIDGE_SECRET_PURPOSE, recordId: `host-${idx + 1}` },
        dataKeyBuf,
      ),
      lastWatermark: null as string | null,
      revokedAt: null as string | null,
    }));

    const allPeers = [
      ...hostPeers,
      {
        id: 101,
        peerId: "host-revoked",
        hallUid: "hall_revoked",
        role: "host",
        baseUrl: "https://revoked.example.org/wp-json/clm-hall-bridge/v1",
        secretEncrypted: "unused",
        lastWatermark: null,
        revokedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: 102,
        peerId: "partner-1",
        hallUid: "hall_partner",
        role: "partner",
        baseUrl: "https://partner.example.org/wp-json/clm-hall-bridge/v1",
        secretEncrypted: "unused",
        lastWatermark: null,
        revokedAt: null,
      },
      {
        id: 103,
        peerId: "host-http",
        hallUid: "hall_http",
        role: "host",
        baseUrl: "http://insecure.example.org/wp-json/clm-hall-bridge/v1",
        secretEncrypted: "unused",
        lastWatermark: null,
        revokedAt: null,
      },
    ];

    const updatedPeerIds: number[] = [];
    const mockDb = {
      hall_bridge_peers: {
        list: async () => allPeers,
        update: async (id: number, patch: Record<string, unknown>) => {
          updatedPeerIds.push(id);
          return { id, ...patch };
        },
      },
      workspace_settings: {
        list: async () => [{ id: 1, singletonKey: "default", congregationName: "Lakeside South" }],
      },
      hall_bridge_duties: { list: async () => [], create: async () => ({ id: 1 }), update: async () => ({ id: 1 }) },
      hall_bridge_cards: { list: async () => [], create: async () => ({ id: 1 }), update: async () => ({ id: 1 }) },
      hall_bridge_assignments: { list: async () => [], create: async () => ({ id: 1 }), update: async () => ({ id: 1 }) },
    };

    let inFlight = 0;
    let maxInFlight = 0;
    const requestedUrls: string[] = [];

    vi.stubGlobal("fetch", async (url: string, init?: { signal?: AbortSignal }) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      requestedUrls.push(url);
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await delay(40);
      inFlight -= 1;

      if (url.includes("host-2.example.org")) {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }
      if (url.includes("host-7.example.org")) {
        return { ok: false, status: 500 };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          hallDuties: [],
          maintenanceCards: [],
          maintenanceAssignments: [],
          watermark: "2026-12-30T12:30:00.000Z",
        }),
      };
    });

    const runCron = (
      hallBridgeSyncCron as unknown as {
        handler: (ctx: { db: unknown }) => Promise<void>;
      }
    ).handler;

    const startedAt = Date.now();
    await runCron({ db: mockDb });
    const elapsedMs = Date.now() - startedAt;

    expect(requestedUrls).toHaveLength(10);
    expect(
      requestedUrls.some(
        (u) =>
          u.includes("revoked.example.org") ||
          u.includes("partner.example.org") ||
          u.includes("insecure.example.org"),
      ),
    ).toBe(false);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(5);
    // 10 hosts x 40ms in 2 batches of 5 should finish well under sequential 400ms
    expect(elapsedMs).toBeLessThan(280);
    // All 8 healthy hosts updated despite host-2 timeout and host-7 HTTP 500
    expect(updatedPeerIds.sort((a, b) => a - b)).toEqual([1, 3, 4, 5, 6, 8, 9, 10]);
  });
});

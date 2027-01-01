import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import { execFileSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as pairCompletePost } from "../sp/app/clm-hall-bridge/v1/pair/complete/route";
import { decryptEnvelope, encryptEnvelope } from "../sp/lib/crypto";
import { BRIDGE_SECRET_PURPOSE, hashBridgePairingToken } from "../sp/lib/hall-bridge";
import {
  parseHallRotaLink,
  parsePairingPayload,
  pullChangesFromHost,
} from "../sp/lib/hall-bridge-client";
import { pushBridgeChangesToPeers } from "../sp/lib/hall-bridge-push";
import {
  isNonPublicIp,
  isValidOutboundHttpsUrl,
  OutboundHttpError,
  safeOutboundFetch,
  setOutboundDnsResolver,
  validateOutboundHttpsUrl,
} from "../sp/lib/outbound-http";
import { joinHallBridge, syncHallRotaLink } from "../sp/workspace-actions";
import { resolveNodeDnsRecords } from "./setup-outbound-dns";

function generateSelfSignedCert(): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), "clm-ssrf-cert-"));
  const keyPath = join(dir, "key.pem");
  const certPath = join(dir, "cert.pem");
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-subj",
        "/CN=127.0.0.1",
        "-days",
        "1",
      ],
      { stdio: "pipe" },
    );
    return {
      key: readFileSync(keyPath, "utf8"),
      cert: readFileSync(certPath, "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("sp/lib/outbound-http validation", () => {
  it("rejects non-public IPv4, IPv6, and IPv4-mapped IPv6 literals", () => {
    const blockedIps = [
      "0.0.0.0",
      "0.1.2.3",
      "10.0.0.1",
      "10.255.255.254",
      "100.64.0.1",
      "100.127.255.254",
      "127.0.0.1",
      "127.255.255.254",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.0.1",
      "192.168.255.254",
      "198.18.0.1",
      "224.0.0.1",
      "240.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "0:0:0:0:0:0:0:1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.1",
      "::ffff:192.168.1.1",
      "fe80::1",
      "febf::1",
      "fc00::1",
      "fd12:3456:789a::1",
      "ff02::1",
      "fe80::1%eth0",
    ];
    for (const ip of blockedIps) {
      expect(isNonPublicIp(ip), `expected ${ip} to be blocked`).toBe(true);
    }

    const publicIps = [
      "1.1.1.1",
      "8.8.8.8",
      "93.184.216.34",
      "100.63.255.255",
      "100.128.0.1",
      "172.15.255.255",
      "172.32.0.1",
      "2606:2800:220:1:248:1893:25c8:1946",
      "::ffff:93.184.216.34",
    ];
    for (const ip of publicIps) {
      expect(isNonPublicIp(ip), `expected ${ip} to be public`).toBe(false);
    }
  });

  it("validates public https:// URLs on port 443 and rejects SSRF vectors", () => {
    expect(
      validateOutboundHttpsUrl("https://riverside.example.org/clm-hall-bridge/v1"),
    ).toMatchObject({
      origin: "https://riverside.example.org",
      hostname: "riverside.example.org",
      pathname: "/clm-hall-bridge/v1",
      isIpLiteral: false,
    });
    expect(
      isValidOutboundHttpsUrl("https://riverside.example.org:443/wp-json/clm-hall-bridge/v1"),
    ).toBe(true);
    expect(isValidOutboundHttpsUrl("https://93.184.216.34/clm-hall-bridge/v1")).toBe(true);

    const invalidUrls = [
      "",
      "not-a-url",
      "http://riverside.example.org/clm-hall-bridge/v1",
      "https://user:pass@riverside.example.org/clm-hall-bridge/v1",
      "https://user@riverside.example.org/clm-hall-bridge/v1",
      "https://:pass@riverside.example.org/clm-hall-bridge/v1",
      "https://riverside.example.org:8443/clm-hall-bridge/v1",
      "https://riverside.example.org:80/clm-hall-bridge/v1",
      "https://localhost/clm-hall-bridge/v1",
      "https://LOCALHOST./clm-hall-bridge/v1",
      "https://sub.localhost/clm-hall-bridge/v1",
      "https://printer.local/clm-hall-bridge/v1",
      "https://metadata.google.internal/computeMetadata/v1",
      "https://127.0.0.1/clm-hall-bridge/v1",
      "https://127.1/clm-hall-bridge/v1",
      "https://2130706433/clm-hall-bridge/v1",
      "https://0x7f000001/clm-hall-bridge/v1",
      "https://0.0.0.0/clm-hall-bridge/v1",
      "https://10.0.0.5/clm-hall-bridge/v1",
      "https://172.16.0.1/clm-hall-bridge/v1",
      "https://192.168.1.10/clm-hall-bridge/v1",
      "https://100.64.0.1/clm-hall-bridge/v1",
      "https://169.254.169.254/latest/meta-data/",
      "https://[::1]/clm-hall-bridge/v1",
      "https://[::]/clm-hall-bridge/v1",
      "https://[::ffff:127.0.0.1]/clm-hall-bridge/v1",
      "https://[::ffff:169.254.169.254]/clm-hall-bridge/v1",
      "https://[fe80::1]/clm-hall-bridge/v1",
      "https://[fc00::1]/clm-hall-bridge/v1",
      "https://[fd00::1]/clm-hall-bridge/v1",
    ];
    for (const url of invalidUrls) {
      expect(isValidOutboundHttpsUrl(url), `expected ${url} to be rejected`).toBe(false);
    }
  });

  it("enforces validator in parsePairingPayload and parseHallRotaLink", () => {
    const key = "A".repeat(43);
    const makePayload = (hostBaseUrl: string) =>
      JSON.stringify({
        hostBaseUrl,
        hostPeerId: "riverside",
        hallUid: "hall_riverside_001",
        hallName: "Riverside Hall",
        token: "abcdefghijklmnopqrstuvwxyz012345",
      });

    const badUrls = [
      "https://127.0.0.1/clm-hall-bridge/v1",
      "https://[::1]/clm-hall-bridge/v1",
      "https://[::ffff:127.0.0.1]/clm-hall-bridge/v1",
      "https://localhost/clm-hall-bridge/v1",
      "https://169.254.169.254/clm-hall-bridge/v1",
      "https://10.0.0.2/clm-hall-bridge/v1",
      "https://192.168.1.2/clm-hall-bridge/v1",
      "https://user:pass@riverside.example.org/clm-hall-bridge/v1",
      "https://riverside.example.org:8443/clm-hall-bridge/v1",
      "https://hall.internal/clm-hall-bridge/v1",
      "https://hall.local/clm-hall-bridge/v1",
    ];

    for (const url of badUrls) {
      expect(parsePairingPayload(makePayload(url)), `pairing ${url}`).toBeNull();
      expect(parseHallRotaLink(`${url}#k=${key}`), `rota ${url}`).toBeNull();
    }

    expect(parseHallRotaLink(`https://169.254.169.254/clm/hall-rota/#k=${key}`)).toBeNull();
    expect(parseHallRotaLink(`https://riverside.example.org:443/clm/hall-rota/#k=${key}`)).toEqual({
      origin: "https://riverside.example.org",
      endpointUrl: "https://riverside.example.org/wp-json/clm-mobile/v1/hall-rota",
      key,
    });
  });
});

describe("safeOutboundFetch DNS and redirect protections", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setOutboundDnsResolver(resolveNodeDnsRecords);
  });

  it("rejects hostnames resolving to loopback, private, link-local, or mixed IPs without calling fetch", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const dnsCases: string[][] = [
      ["127.0.0.1"],
      ["::1"],
      ["::ffff:127.0.0.1"],
      ["10.0.0.5"],
      ["169.254.169.254"],
      ["fe80::1"],
      ["fc00::1"],
      ["93.184.216.34", "192.168.1.5"],
    ];

    for (const ips of dnsCases) {
      await expect(
        safeOutboundFetch("https://peer.example.org/clm-hall-bridge/v1/snapshot", {
          resolveHost: async () => ips,
        }),
      ).rejects.toMatchObject({
        name: "OutboundHttpError",
        code: "blocked_host",
      });
    }

    await expect(
      safeOutboundFetch("https://unresolvable.example.org/clm-hall-bridge/v1/snapshot", {
        resolveHost: async () => [],
      }),
    ).rejects.toMatchObject({
      name: "OutboundHttpError",
      code: "dns_failed",
    });

    await expect(
      safeOutboundFetch("https://error.example.org/clm-hall-bridge/v1/snapshot", {
        resolveHost: async () => {
          throw new Error("ENOTFOUND internal-dns.corp.local");
        },
      }),
    ).rejects.toThrow("Outbound host could not be resolved.");

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("allows valid HTTPS hosts when no DNS resolver is registered while still blocking invalid literals/schemes and failing closed when a resolver is installed", async () => {
    setOutboundDnsResolver(null);
    const fetchSpy = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    const res = await safeOutboundFetch("https://push.example/send/demo");
    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fetchSpy.mockClear();

    // Private/loopback IP literals and invalid schemes remain blocked without a resolver.
    await expect(
      safeOutboundFetch("https://127.0.0.1/push-endpoint"),
    ).rejects.toMatchObject({
      name: "OutboundHttpError",
      code: "invalid_url",
    });
    await expect(
      safeOutboundFetch("http://push.example/send/demo"),
    ).rejects.toMatchObject({
      name: "OutboundHttpError",
      code: "invalid_url",
    });

    // Explicit per-call resolveHost override still fails closed on private IPs and resolver errors.
    await expect(
      safeOutboundFetch("https://loopback-canary.example.test/push-endpoint", {
        resolveHost: async () => ["127.0.0.1"],
      }),
    ).rejects.toMatchObject({
      name: "OutboundHttpError",
      code: "blocked_host",
    });
    await expect(
      safeOutboundFetch("https://loopback-canary.example.test/push-endpoint", {
        resolveHost: async () => {
          throw new Error("ENOTFOUND");
        },
      }),
    ).rejects.toMatchObject({
      name: "OutboundHttpError",
      code: "dns_failed",
    });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects HTTP 3xx redirects without following them", async () => {
    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      return new Response(null, {
        status: 302,
        headers: { location: "http://127.0.0.1:8080/internal-http-target" },
      });
    });
    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      safeOutboundFetch("https://peer.example.org/clm-hall-bridge/v1/snapshot", {
        resolveHost: async () => ["93.184.216.34"],
      }),
    ).rejects.toMatchObject({
      name: "OutboundHttpError",
      code: "redirect_blocked",
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("allows public HTTPS requests that resolve to public IPs and return 200", async () => {
    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      expect(init?.signal).toBeDefined();
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const res = await safeOutboundFetch("https://peer.example.org/clm-hall-bridge/v1/snapshot", {
      resolveHost: async () => ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"],
    });
    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("SSRF regression check against local loopback HTTPS and HTTP servers", () => {
  let httpsServer: HttpsServer;
  let httpServer: HttpServer;
  let httpsPort = 0;
  let httpPort = 0;
  let httpsHits = 0;
  let httpHits = 0;

  const originalDataKey = process.env.CLM_DATA_KEY;
  const originalTokenKey = process.env.CLM_TOKEN_KEY;
  const dataKey = randomBytes(32);
  const tokenKey = randomBytes(32);

  beforeAll(async () => {
    process.env.CLM_DATA_KEY = dataKey.toString("base64");
    process.env.CLM_TOKEN_KEY = tokenKey.toString("base64");

    const { key, cert } = generateSelfSignedCert();
    httpsServer = createHttpsServer({ key, cert }, (_req, res) => {
      httpsHits += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    httpServer = createHttpServer((_req, res) => {
      httpHits += 1;
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("internal-secret");
    });

    await new Promise<void>((resolve) => {
      httpsServer.listen(0, "127.0.0.1", () => {
        httpsPort = (httpsServer.address() as AddressInfo).port;
        resolve();
      });
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, "127.0.0.1", () => {
        httpPort = (httpServer.address() as AddressInfo).port;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (originalDataKey === undefined) {
      delete process.env.CLM_DATA_KEY;
    } else {
      process.env.CLM_DATA_KEY = originalDataKey;
    }
    if (originalTokenKey === undefined) {
      delete process.env.CLM_TOKEN_KEY;
    } else {
      process.env.CLM_TOKEN_KEY = originalTokenKey;
    }
    await new Promise<void>((resolve) => httpsServer.close(() => resolve()));
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setOutboundDnsResolver(resolveNodeDnsRecords);
  });

  it("blocks POST /clm-hall-bridge/v1/pair/complete for loopback/private/userinfo/non-443 partnerBaseUrl and persists no peer", async () => {
    const rawToken = "abcdefghijklmnopqrstuvwxyz012345";
    const tokenHash = hashBridgePairingToken(rawToken, tokenKey);
    const createdPeers: unknown[] = [];
    const updatedTokens: unknown[] = [];

    const mockDb = {
      system: {
        hall_bridge_pairing_tokens: {
          list: async () => [
            {
              id: 1,
              tokenHash,
              hallUid: "hall_riverside_001",
              hallName: "Riverside Hall",
              hostPeerId: "riverside",
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
              consumedAt: null,
              revokedAt: null,
            },
          ],
          update: async (_id: number, patch: unknown) => {
            updatedTokens.push(patch);
          },
        },
        hall_bridge_peers: {
          list: async () => [],
          create: async (row: unknown) => {
            createdPeers.push(row);
          },
          update: async () => {},
        },
      },
    };

    const maliciousBaseUrls = [
      `https://127.0.0.1:${httpsPort}/clm-hall-bridge/v1`,
      "https://127.0.0.1/clm-hall-bridge/v1",
      "https://[::1]/clm-hall-bridge/v1",
      "https://localhost/clm-hall-bridge/v1",
      "https://169.254.169.254/clm-hall-bridge/v1",
      "https://10.0.0.1/clm-hall-bridge/v1",
      "https://192.168.1.1/clm-hall-bridge/v1",
      "https://user:pass@partner.example.org/clm-hall-bridge/v1",
      "https://partner.example.org:8443/clm-hall-bridge/v1",
    ];

    for (const partnerBaseUrl of maliciousBaseUrls) {
      const response = await pairCompletePost(
        {
          body: JSON.stringify({
            token: rawToken,
            partnerPeerId: "probe-partner",
            partnerName: "Probe Partner",
            partnerBaseUrl,
          }),
        } as never,
        { db: mockDb } as never,
      );
      expect(response.status, `expected 400 for ${partnerBaseUrl}`).toBe(400);
    }

    expect(createdPeers).toHaveLength(0);
    expect(updatedTokens).toHaveLength(0);
    expect(httpsHits).toBe(0);
  });

  it("blocks pushBridgeChangesToPeers from reaching loopback targets", async () => {
    const secretEncrypted = encryptEnvelope(
      "shared-secret-value-for-push-test",
      { purpose: BRIDGE_SECRET_PURPOSE, recordId: "probe-partner" },
      dataKey,
    );

    const mockSystemDb = {
      hall_bridge_peers: {
        list: async () => [
          {
            id: 1,
            peerId: "probe-partner",
            hallUid: "hall_riverside_001",
            baseUrl: `https://127.0.0.1:${httpsPort}/clm-hall-bridge/v1`,
            secretEncrypted,
            revokedAt: null,
          },
        ],
      },
    };

    await expect(
      pushBridgeChangesToPeers(
        mockSystemDb as never,
        dataKey,
        "riverside",
        decryptEnvelope,
        { hallUid: "hall_riverside_001", hallDuties: [] },
      ),
    ).rejects.toThrow(/Bridge push failed/);

    expect(httpsHits).toBe(0);
  });

  it("blocks joinHallBridge with 422 before calling fetch()", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const joinHandler = joinHallBridge as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: { pairingPayload: string; partnerPeerId: string; partnerName: string },
    ) => Promise<unknown>;

    await expect(
      joinHandler(
        { db: { system: {} }, user: { id: 1 } },
        {
          pairingPayload: JSON.stringify({
            hostBaseUrl: `https://127.0.0.1:${httpsPort}/clm-hall-bridge/v1`,
            hostPeerId: "riverside",
            hallUid: "hall_riverside_001",
            hallName: "Riverside Hall",
            token: "abcdefghijklmnopqrstuvwxyz012345",
          }),
          partnerPeerId: "lakeside-south",
          partnerName: "Lakeside South",
        },
      ),
    ).rejects.toMatchObject({ status: 422, code: "invalid_input" });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(httpsHits).toBe(0);
  });

  it("blocks pullChangesFromHost for loopback targets and 302 redirect downgrades to local HTTP", async () => {
    const secretEncrypted = encryptEnvelope(
      "shared-secret-value-for-pull-test",
      { purpose: BRIDGE_SECRET_PURPOSE, recordId: "riverside" },
      dataKey,
    );

    const mockSystemDb = {
      hall_bridge_peers: {
        update: async () => {},
      },
    };

    // 1. Direct loopback target is rejected before any connection.
    await expect(
      pullChangesFromHost(
        mockSystemDb as never,
        {
          id: 1,
          peerId: "riverside",
          hallUid: "hall_riverside_001",
          baseUrl: `https://127.0.0.1:${httpsPort}/clm-hall-bridge/v1`,
          secretEncrypted,
          lastWatermark: null,
        },
        dataKey,
        "lakeside-south",
        decryptEnvelope,
      ),
    ).rejects.toThrow(/valid public https:\/\//i);

    // 2. Public hostname returning a 302 redirect to local HTTP server is rejected without following.
    setOutboundDnsResolver(async () => ["93.184.216.34"]);
    const redirectFetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      return new Response(null, {
        status: 302,
        headers: { location: `http://127.0.0.1:${httpPort}/internal-http-target` },
      });
    });
    vi.stubGlobal("fetch", redirectFetchSpy);

    await expect(
      pullChangesFromHost(
        mockSystemDb as never,
        {
          id: 1,
          peerId: "riverside",
          hallUid: "hall_riverside_001",
          baseUrl: "https://redirecting-host.example.org/clm-hall-bridge/v1",
          secretEncrypted,
          lastWatermark: null,
        },
        dataKey,
        "lakeside-south",
        decryptEnvelope,
      ),
    ).rejects.toBeInstanceOf(OutboundHttpError);

    expect(httpsHits).toBe(0);
    expect(httpHits).toBe(0);
  });

  it("blocks syncHallRotaLink with 422 before calling fetch()", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const rotaHandler = syncHallRotaLink as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: { rotaLinkUrl: string; rotaKey?: string },
    ) => Promise<unknown>;

    await expect(
      rotaHandler(
        { db: { system: {} }, user: { id: 1 } },
        {
          rotaLinkUrl: `https://127.0.0.1:${httpsPort}/clm/hall-rota/#k=${"A".repeat(43)}`,
        },
      ),
    ).rejects.toMatchObject({ status: 422, code: "invalid_input" });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(httpsHits).toBe(0);
    expect(httpHits).toBe(0);
  });
});

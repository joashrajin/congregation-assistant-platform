import { describe, expect, it, vi } from "vitest";
import { formatSmokeTable, runLiveSmoke, type SmokeCheck } from "../scripts/smoke-live.mjs";

const VALID_VERSION = "0123456789abcdef0123456789abcdef";

function mockResponse(status: number, body?: unknown): Response {
  const payload = body === undefined ? "" : JSON.stringify(body);
  return new Response(payload, {
    status,
    headers: { "content-type": body === undefined ? "text/plain" : "application/json" },
  });
}

function makeDefaultFetch(overrides: Record<string, () => Response | Promise<Response>> = {}) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    expect(init?.method).toBe("GET");
    expect(init?.redirect).toBe("manual");
    const url = new URL(String(input));
    const custom = overrides[url.pathname];
    if (custom) {
      return custom();
    }
    if (url.pathname === "/") {
      return mockResponse(200, undefined);
    }
    if (url.pathname === "/clm-mobile/v1/messages/version") {
      return mockResponse(200, { version: VALID_VERSION });
    }
    return mockResponse(401, { code: "clm_mobile_auth_failed" });
  }) as unknown as typeof fetch;
}

describe("smoke-live harness", () => {
  it("passes when root is 200, version is 32-hex JSON, and protected routes fail closed", async () => {
    const fetchImpl = makeDefaultFetch({
      "/clm-hall-bridge/v1/changes": () => mockResponse(403, { code: "clm_bridge_auth_failed" }),
    });

    const report = await runLiveSmoke({
      baseUrl: "https://riverside.example.org/",
      fetchImpl,
    });

    expect(report.ok).toBe(true);
    expect(report.baseUrl).toBe("https://riverside.example.org");
    expect(report.checks.every((c: SmokeCheck) => c.ok)).toBe(true);
    const table = formatSmokeTable(report);
    expect(table).toContain("PASS");
    expect(table).toContain("/clm-mobile/v1/messages/version");
    expect(table).toContain("/clm-hall-bridge/v1/snapshot");
  });

  it("enforces expectPrivateRoot strictly on GET /", async () => {
    const fetch403 = makeDefaultFetch({
      "/": () => mockResponse(403, undefined),
    });
    const privateOk = await runLiveSmoke({
      baseUrl: "https://riverside.example.org",
      expectPrivateRoot: true,
      fetchImpl: fetch403,
    });
    expect(privateOk.ok).toBe(true);

    const fetch200 = makeDefaultFetch({
      "/": () => mockResponse(200, undefined),
    });
    const privateFail = await runLiveSmoke({
      baseUrl: "https://riverside.example.org",
      expectPrivateRoot: true,
      fetchImpl: fetch200,
    });
    expect(privateFail.ok).toBe(false);
    expect(privateFail.checks[0]?.ok).toBe(false);
    expect(privateFail.checks[0]?.status).toBe(200);
  });

  it("fails on fail-closed violation when a protected endpoint returns 200 or 500", async () => {
    const fetchImpl = makeDefaultFetch({
      "/clm-mobile/v1/me": () => mockResponse(200, { leaked: true }),
      "/clm-hall-bridge/v1/snapshot": () => mockResponse(500, { error: "boom" }),
    });

    const report = await runLiveSmoke({
      baseUrl: "https://riverside.example.org",
      fetchImpl,
    });

    expect(report.ok).toBe(false);
    const meCheck = report.checks.find((c: SmokeCheck) => c.path === "/clm-mobile/v1/me");
    const snapCheck = report.checks.find(
      (c: SmokeCheck) => c.path === "/clm-hall-bridge/v1/snapshot",
    );
    expect(meCheck?.ok).toBe(false);
    expect(meCheck?.detail).toContain("FAIL-CLOSED VIOLATION");
    expect(snapCheck?.ok).toBe(false);
    expect(snapCheck?.detail).toContain("FAIL-CLOSED VIOLATION");
  });

  it("rejects non-localhost http:// URLs and allows localhost only when opted in", async () => {
    const fetchImpl = makeDefaultFetch();

    await expect(
      runLiveSmoke({
        baseUrl: "http://riverside.example.org",
        fetchImpl,
      }),
    ).rejects.toThrow(/http:\/\//i);

    await expect(
      runLiveSmoke({
        baseUrl: "http://riverside.example.org",
        allowHttpLocalhost: true,
        fetchImpl,
      }),
    ).rejects.toThrow(/http:\/\//i);

    await expect(
      runLiveSmoke({
        baseUrl: "http://127.0.0.1:8787",
        fetchImpl,
      }),
    ).rejects.toThrow(/http:\/\//i);

    const localOk = await runLiveSmoke({
      baseUrl: "http://127.0.0.1:8787",
      allowHttpLocalhost: true,
      fetchImpl,
    });
    expect(localOk.ok).toBe(true);
  });

  it("handles request timeouts cleanly via AbortController", async () => {
    const hangingFetch = vi.fn((_input: string | URL | Request, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const abortErr = new Error("Aborted");
          abortErr.name = "AbortError";
          reject(abortErr);
        });
      });
    }) as unknown as typeof fetch;

    const report = await runLiveSmoke({
      baseUrl: "https://riverside.example.org",
      timeoutMs: 15,
      fetchImpl: hangingFetch,
    });

    expect(report.ok).toBe(false);
    expect(report.checks[0]?.status).toBeNull();
    expect(report.checks[0]?.detail).toContain("Timed out");
  });

  it("never echoes embedded credentials, query tokens, or response body secrets", async () => {
    const secretToken = "SUPER_SECRET_TOKEN_SHOULD_NOT_APPEAR_987654";
    const fetchImpl = makeDefaultFetch({
      "/clm-mobile/v1/me": () => mockResponse(200, { token: secretToken }),
      "/clm-mobile/v1/messages/version": () => mockResponse(200, { version: secretToken }),
    });

    await expect(
      runLiveSmoke({
        baseUrl: `https://admin:${secretToken}@riverside.example.org`,
        fetchImpl,
      }),
    ).rejects.toThrow(/credentials/i);

    const report = await runLiveSmoke({
      baseUrl: `https://riverside.example.org/?token=${secretToken}`,
      fetchImpl,
    });

    const serialized = JSON.stringify(report) + "\n" + formatSmokeTable(report);
    expect(serialized).not.toContain(secretToken);
  });
});

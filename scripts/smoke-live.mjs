#!/usr/bin/env node
/**
 * Read-only live smoke-test harness for Congregation Assistant Platform.
 *
 * Performs strictly safe GET requests (redirect: "manual", bounded timeout)
 * against a deployed Spacefast or WordPress instance:
 *   1. Root path `/` (200 or 403; requires 403 when --expect-private-root is set)
 *   2. Public notice version endpoint `/clm-mobile/v1/messages/version` (200 JSON)
 *   3. Unauthenticated protected `/clm-mobile/v1/*` and `/clm-hall-bridge/v1/*`
 *      routes must fail closed with 401 or 403 (never 200 or 500).
 *
 * Zero external dependencies. Never logs secrets, query strings, credentials,
 * or raw response bodies.
 */

import { pathToFileURL } from "node:url";

const DEFAULT_TIMEOUT_MS = 10_000;
const HEX32_PATTERN = /^[a-f0-9]{32}$/i;

const PROTECTED_PATHS = [
  "/clm-mobile/v1/me",
  "/clm-mobile/v1/assignments",
  "/clm-mobile/v1/schedule",
  "/clm-mobile/v1/messages",
  "/clm-mobile/v1/push/status",
  "/clm-hall-bridge/v1/snapshot",
  "/clm-hall-bridge/v1/changes",
];

/**
 * Validate and normalize the target base URL without exposing userinfo or query secrets.
 * @param {string} rawBaseUrl
 * @param {boolean} allowHttpLocalhost
 * @returns {string} origin without trailing slash
 */
export function validateBaseUrl(rawBaseUrl, allowHttpLocalhost = false) {
  const trimmed = typeof rawBaseUrl === "string" ? rawBaseUrl.trim() : "";
  if (trimmed === "") {
    throw new Error("Missing base URL. Pass --base-url https://... or set SMOKE_BASE_URL.");
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid base URL format.");
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("Base URL must not contain embedded credentials.");
  }

  const isLocalhost =
    parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "[::1]";

  if (parsed.protocol === "https:") {
    // Allowed for all hosts.
  } else if (parsed.protocol === "http:" && allowHttpLocalhost && isLocalhost) {
    // Allowed only for explicit local testing.
  } else if (parsed.protocol === "http:") {
    throw new Error(
      "Insecure http:// base URL rejected. Use https:// (or pass --allow-http-localhost for localhost/127.0.0.1).",
    );
  } else {
    throw new Error("Unsupported URL scheme. Only https:// is allowed.");
  }

  // Strip query/hash/path trailing slashes so probes always hit the canonical origin paths.
  const basePath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${basePath}`;
}

/**
 * @param {typeof fetch} fetchFn
 * @param {string} url
 * @param {number} timeoutMs
 * @returns {Promise<{ ok: true, response: Response } | { ok: false, detail: string }>}
 */
async function safeGet(fetchFn, url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchFn(url, {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
      headers: {
        Accept: "application/json, text/html;q=0.8",
      },
    });
    return { ok: true, response };
  } catch (err) {
    if (err && typeof err === "object" && "name" in err && err.name === "AbortError") {
      return { ok: false, detail: `Timed out after ${timeoutMs}ms` };
    }
    return { ok: false, detail: "Network request failed" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Execute read-only live smoke checks against a base URL.
 *
 * @param {{
 *   baseUrl: string;
 *   expectPrivateRoot?: boolean;
 *   allowHttpLocalhost?: boolean;
 *   timeoutMs?: number;
 *   fetchImpl?: typeof fetch;
 * }} options
 * @returns {Promise<{
 *   ok: boolean;
 *   baseUrl: string;
 *   checks: Array<{ path: string; status: number | null; expected: string; ok: boolean; detail: string }>;
 * }>}
 */
export async function runLiveSmoke(options) {
  const expectPrivateRoot = Boolean(options?.expectPrivateRoot);
  const allowHttpLocalhost = Boolean(options?.allowHttpLocalhost);
  const timeoutMs =
    typeof options?.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : DEFAULT_TIMEOUT_MS;
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;

  if (typeof fetchFn !== "function") {
    throw new Error("Global fetch is not available in this Node.js runtime.");
  }

  const baseUrl = validateBaseUrl(options?.baseUrl ?? "", allowHttpLocalhost);
  const checks = [];

  // 1. Root boundary check
  {
    const path = "/";
    const expected = expectPrivateRoot ? "403" : "200 or 403";
    const result = await safeGet(fetchFn, `${baseUrl}${path}`, timeoutMs);
    if (!result.ok) {
      checks.push({ path, status: null, expected, ok: false, detail: result.detail });
    } else {
      const status = result.response.status;
      if (expectPrivateRoot) {
        checks.push({
          path,
          status,
          expected,
          ok: status === 403,
          detail:
            status === 403 ? "Private root gated" : `Expected 403 for private root, got ${status}`,
        });
      } else {
        const ok = status === 200 || status === 403;
        const detail =
          status === 200
            ? "Public root reachable"
            : status === 403
              ? "Root gated (403 private)"
              : `Unexpected status ${status}`;
        checks.push({ path, status, expected, ok, detail });
      }
    }
  }

  // 2. Real public read-only API probe (/clm-mobile/v1/messages/version)
  {
    const path = "/clm-mobile/v1/messages/version";
    const expected = "200 JSON (32-hex version)";
    const result = await safeGet(fetchFn, `${baseUrl}${path}`, timeoutMs);
    if (!result.ok) {
      checks.push({ path, status: null, expected, ok: false, detail: result.detail });
    } else {
      const status = result.response.status;
      if (status !== 200) {
        checks.push({
          path,
          status,
          expected,
          ok: false,
          detail: `Expected 200 JSON, got ${status}`,
        });
      } else {
        let validJson = false;
        let hasHexVersion = false;
        try {
          const data = await result.response.json();
          if (data && typeof data === "object" && !Array.isArray(data)) {
            validJson = true;
            const version = data.version;
            if (typeof version === "string" && HEX32_PATTERN.test(version)) {
              hasHexVersion = true;
            }
          }
        } catch {
          validJson = false;
        }
        const ok = validJson && hasHexVersion;
        const detail = ok
          ? "Valid 32-hex version token"
          : validJson
            ? "JSON response missing 32-hex version token"
            : "Response body was not valid JSON";
        checks.push({ path, status, expected, ok, detail });
      }
    }
  }

  // 3. Unauthenticated protected endpoints must fail closed (401 or 403)
  for (let i = 0; i < PROTECTED_PATHS.length; i += 1) {
    const path = PROTECTED_PATHS[i];
    const expected = "401 or 403";
    const result = await safeGet(fetchFn, `${baseUrl}${path}`, timeoutMs);
    if (!result.ok) {
      checks.push({ path, status: null, expected, ok: false, detail: result.detail });
      continue;
    }
    const status = result.response.status;
    const ok = status === 401 || status === 403;
    const detail = ok ? "Failed closed" : `FAIL-CLOSED VIOLATION: got ${status}`;
    checks.push({ path, status, expected, ok, detail });
  }

  return {
    ok: checks.every((c) => c.ok),
    baseUrl,
    checks,
  };
}

/**
 * Format smoke check results as a clean plain-text PASS/FAIL table.
 * @param {{ ok: boolean; baseUrl: string; checks: Array<{ path: string; status: number | null; expected: string; ok: boolean; detail: string }> }} report
 * @returns {string}
 */
export function formatSmokeTable(report) {
  const lines = [];
  lines.push(`Live read-only smoke check: ${report.baseUrl}`);
  lines.push("");
  lines.push(
    "RESULT  STATUS  PATH                                EXPECTED                   DETAIL",
  );
  lines.push(
    "------  ------  ----------------------------------  -------------------------  --------------------------------",
  );
  for (let i = 0; i < report.checks.length; i += 1) {
    const c = report.checks[i];
    const res = c.ok ? "PASS  " : "FAIL  ";
    const st = c.status === null ? "ERR   " : String(c.status).padEnd(6);
    const p = c.path.padEnd(34);
    const exp = c.expected.padEnd(25);
    lines.push(`${res}  ${st}  ${p}  ${exp}  ${c.detail}`);
  }
  lines.push("");
  const passCount = report.checks.filter((c) => c.ok).length;
  lines.push(`Summary: ${passCount}/${report.checks.length} checks passed.`);
  return lines.join("\n");
}

function parseCliArgs(argv) {
  let baseUrl = process.env.SMOKE_BASE_URL ?? "";
  let expectPrivateRoot = false;
  let allowHttpLocalhost = false;
  let timeoutMs = DEFAULT_TIMEOUT_MS;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--base-url" && i + 1 < argv.length) {
      baseUrl = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--base-url=")) {
      baseUrl = arg.slice("--base-url=".length);
    } else if (arg === "--expect-private-root") {
      expectPrivateRoot = true;
    } else if (arg === "--allow-http-localhost") {
      allowHttpLocalhost = true;
    } else if (arg === "--timeout-ms" && i + 1 < argv.length) {
      timeoutMs = Number(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--timeout-ms=")) {
      timeoutMs = Number(arg.slice("--timeout-ms=".length));
    } else if (arg === "--help" || arg === "-h") {
      return { help: true };
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { help: false, baseUrl, expectPrivateRoot, allowHttpLocalhost, timeoutMs };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      [
        "Usage: node scripts/smoke-live.mjs --base-url https://your-site.example [options]",
        "",
        "Options:",
        "  --base-url <url>          Target HTTPS origin (or set SMOKE_BASE_URL)",
        "  --expect-private-root     Require GET / to return 403",
        "  --allow-http-localhost    Allow http:// only for localhost / 127.0.0.1",
        "  --timeout-ms <ms>         Per-request timeout (default: 10000)",
        "  -h, --help                Show this help",
      ].join("\n"),
    );
    return 0;
  }

  const report = await runLiveSmoke({
    baseUrl: args.baseUrl,
    expectPrivateRoot: args.expectPrivateRoot,
    allowHttpLocalhost: args.allowHttpLocalhost,
    timeoutMs: args.timeoutMs,
  });
  console.log(formatSmokeTable(report));
  return report.ok ? 0 : 1;
}

const isDirectExecution =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : "Smoke check failed.";
      console.error(`Error: ${msg}`);
      process.exitCode = 1;
    });
}

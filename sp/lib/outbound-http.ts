export type OutboundDnsResolver = (hostname: string) => Promise<string[]>;

const dnsResolverHolder: { resolve: OutboundDnsResolver | null } = { resolve: null };

export function setOutboundDnsResolver(resolver: OutboundDnsResolver | null): void {
  dnsResolverHolder.resolve = resolver;
}

export type OutboundHttpErrorCode =
  | "invalid_url"
  | "blocked_host"
  | "dns_failed"
  | "redirect_blocked"
  | "timeout"
  | "network_error";

export class OutboundHttpError extends Error {
  readonly code: OutboundHttpErrorCode;

  constructor(code: OutboundHttpErrorCode, message: string) {
    super(message);
    this.name = "OutboundHttpError";
    this.code = code;
  }
}

export interface ValidatedOutboundUrl {
  href: string;
  origin: string;
  hostname: string;
  pathname: string;
  search: string;
  hash: string;
  isIpLiteral: boolean;
}

export interface SafeOutboundFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  timeoutMs?: number;
  resolveHost?: OutboundDnsResolver;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 30_000;
const IPV4_OCTET_PATTERN = /^(?:0|[1-9]\d{0,2})$/;
const HEX_GROUP_PATTERN = /^[0-9a-f]{1,4}$/;
const NUMERIC_OR_HEX_HOST_PATTERN = /^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i;

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    const part = parts[i] ?? "";
    if (!IPV4_OCTET_PATTERN.test(part)) {
      return null;
    }
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      return null;
    }
    octets.push(value);
  }
  return [octets[0] ?? 0, octets[1] ?? 0, octets[2] ?? 0, octets[3] ?? 0];
}

function isNonPublicIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  void c;
  void d;
  // 0.0.0.0/8 (unspecified / "this network")
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC 1918 private)
  if (a === 10) return true;
  // 100.64.0.0/10 (RFC 6598 shared address space / CGNAT)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC 1918 private)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16 (RFC 1918 private)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast)
  if (a >= 224) return true;
  return false;
}

export function isNonPublicIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip.trim());
  if (!octets) {
    return true;
  }
  return isNonPublicIpv4Octets(
    octets[0] ?? 0,
    octets[1] ?? 0,
    octets[2] ?? 0,
    octets[3] ?? 0,
  );
}

const HEX_DIGITS = "0123456789abcdef";

function toHex16(value: number): string {
  const n = value & 0xffff;
  const d3 = HEX_DIGITS.charAt((n >> 12) & 0xf);
  const d2 = HEX_DIGITS.charAt((n >> 8) & 0xf);
  const d1 = HEX_DIGITS.charAt((n >> 4) & 0xf);
  const d0 = HEX_DIGITS.charAt(n & 0xf);
  return `${d3}${d2}${d1}${d0}`;
}

function parseHex16(part: string): number | null {
  if (!HEX_GROUP_PATTERN.test(part)) {
    return null;
  }
  let acc = 0;
  for (let i = 0; i < part.length; i += 1) {
    const digit = HEX_DIGITS.indexOf(part.charAt(i));
    if (digit < 0) {
      return null;
    }
    acc = (acc << 4) | digit;
  }
  return acc;
}

function parseIpv6Groups(raw: string): number[] | null {
  const trimmed = raw.trim().toLowerCase();
  const unwrapped =
    trimmed.startsWith("[") && trimmed.endsWith("]")
      ? trimmed.slice(1, trimmed.length - 1)
      : trimmed;

  if (unwrapped === "" || unwrapped.indexOf("%") >= 0 || unwrapped.indexOf(":") < 0) {
    return null;
  }

  let working = unwrapped;
  const lastColon = working.lastIndexOf(":");
  if (lastColon >= 0 && working.slice(lastColon + 1).indexOf(".") >= 0) {
    const ipv4Part = working.slice(lastColon + 1);
    const embeddedIpv4 = parseIpv4Octets(ipv4Part);
    if (!embeddedIpv4) {
      return null;
    }
    const high = toHex16(((embeddedIpv4[0] ?? 0) << 8) | (embeddedIpv4[1] ?? 0));
    const low = toHex16(((embeddedIpv4[2] ?? 0) << 8) | (embeddedIpv4[3] ?? 0));
    working = `${working.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const doubleColonParts = working.split("::");
  if (doubleColonParts.length > 2) {
    return null;
  }

  const leftRaw = doubleColonParts[0] ?? "";
  const rightRaw = doubleColonParts.length === 2 ? (doubleColonParts[1] ?? "") : "";
  const leftParts = leftRaw === "" ? ([] as string[]) : leftRaw.split(":");
  const rightParts = rightRaw === "" ? ([] as string[]) : rightRaw.split(":");

  const groups: number[] = [];
  for (let i = 0; i < leftParts.length; i += 1) {
    const parsedGroup = parseHex16(leftParts[i] ?? "");
    if (parsedGroup === null) {
      return null;
    }
    groups.push(parsedGroup);
  }

  if (doubleColonParts.length === 2) {
    const missing = 8 - (leftParts.length + rightParts.length);
    if (missing < 1) {
      return null;
    }
    for (let i = 0; i < missing; i += 1) {
      groups.push(0);
    }
    for (let i = 0; i < rightParts.length; i += 1) {
      const parsedGroup = parseHex16(rightParts[i] ?? "");
      if (parsedGroup === null) {
        return null;
      }
      groups.push(parsedGroup);
    }
  } else if (groups.length !== 8) {
    return null;
  }

  if (groups.length !== 8) {
    return null;
  }
  return groups;
}

export function isNonPublicIpv6(ip: string): boolean {
  const groups = parseIpv6Groups(ip);
  if (!groups) {
    return true;
  }
  const g0 = groups[0] ?? 0;
  const g1 = groups[1] ?? 0;
  const g2 = groups[2] ?? 0;
  const g3 = groups[3] ?? 0;
  const g4 = groups[4] ?? 0;
  const g5 = groups[5] ?? 0;
  const g6 = groups[6] ?? 0;
  const g7 = groups[7] ?? 0;

  const firstFiveZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;

  // :: (unspecified) and ::1 (loopback) and ::/96 (deprecated IPv4-compatible)
  if (firstFiveZero && g5 === 0) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6) -> check embedded IPv4 address
  if (firstFiveZero && g5 === 0xffff) {
    const a = (g6 >> 8) & 0xff;
    const b = g6 & 0xff;
    const c = (g7 >> 8) & 0xff;
    const d = g7 & 0xff;
    return isNonPublicIpv4Octets(a, b, c, d);
  }

  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return true;
  }

  // 100::/64 (discard-only)
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) {
    return true;
  }

  // fc00::/7 (Unique Local Address)
  if ((g0 & 0xfe00) === 0xfc00) {
    return true;
  }

  // fe80::/10 (link-local)
  if ((g0 & 0xffc0) === 0xfe80) {
    return true;
  }

  // fec0::/10 (deprecated site-local)
  if ((g0 & 0xffc0) === 0xfec0) {
    return true;
  }

  // ff00::/8 (multicast)
  if ((g0 & 0xff00) === 0xff00) {
    return true;
  }

  return false;
}

export function isNonPublicIp(ip: string): boolean {
  const trimmed = ip.trim();
  if (trimmed === "") {
    return true;
  }
  if (trimmed.indexOf(":") >= 0) {
    return isNonPublicIpv6(trimmed);
  }
  return isNonPublicIpv4(trimmed);
}

function stripIpv6Brackets(hostname: string): string {
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    return hostname.slice(1, hostname.length - 1);
  }
  return hostname;
}

function isIpLiteralHostname(unwrappedHostname: string): boolean {
  if (unwrappedHostname.indexOf(":") >= 0) {
    return true;
  }
  if (parseIpv4Octets(unwrappedHostname) !== null) {
    return true;
  }
  return false;
}

const ALLOWED_DOMAIN_PATTERN = /^[a-z0-9.-]+$/;

function isBlockedHostname(unwrappedHostname: string): boolean {
  if (unwrappedHostname === "" || !ALLOWED_DOMAIN_PATTERN.test(unwrappedHostname)) {
    return true;
  }

  const normalizedDomain = unwrappedHostname.replace(/\.+$/, "");
  if (normalizedDomain === "") {
    return true;
  }
  if (
    normalizedDomain === "localhost" ||
    normalizedDomain.endsWith(".localhost") ||
    normalizedDomain.endsWith(".local") ||
    normalizedDomain.endsWith(".internal")
  ) {
    return true;
  }

  // Reject single-label numeric/hex/octal IPv4 obfuscations if not normalized by URL parser.
  if (NUMERIC_OR_HEX_HOST_PATTERN.test(normalizedDomain)) {
    return true;
  }

  return false;
}

export function validateOutboundHttpsUrl(rawUrl: string): ValidatedOutboundUrl | null {
  const trimmed = rawUrl.trim();
  if (trimmed === "") {
    return null;
  }

  let parsed: URL | null = null;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!parsed) {
    return null;
  }

  if (parsed.protocol !== "https:") {
    return null;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return null;
  }
  if (parsed.port !== "" && parsed.port !== "443") {
    return null;
  }

  const rawHostname = parsed.hostname.toLowerCase();
  const unwrapped = stripIpv6Brackets(rawHostname);
  if (unwrapped === "") {
    return null;
  }

  const isIpLiteral = isIpLiteralHostname(unwrapped);
  if (isIpLiteral) {
    if (isNonPublicIp(unwrapped)) {
      return null;
    }
  } else if (isBlockedHostname(unwrapped)) {
    return null;
  }

  return {
    href: parsed.href,
    origin: parsed.origin,
    hostname: unwrapped,
    pathname: parsed.pathname,
    search: parsed.search,
    hash: parsed.hash,
    isIpLiteral,
  };
}

export function isValidOutboundHttpsUrl(rawUrl: string): boolean {
  return validateOutboundHttpsUrl(rawUrl) !== null;
}

export async function safeOutboundFetch(
  url: string,
  init?: SafeOutboundFetchInit,
): Promise<Response> {
  const validated = validateOutboundHttpsUrl(url);
  if (!validated) {
    throw new OutboundHttpError(
      "invalid_url",
      "Outbound URL must be a public https:// URL on port 443.",
    );
  }

  if (!validated.isIpLiteral) {
    const resolver = init?.resolveHost ?? dnsResolverHolder.resolve;
    if (!resolver) {
      throw new OutboundHttpError("dns_failed", "Outbound host could not be resolved.");
    }
    let resolvedIps: string[] = [];
    try {
      resolvedIps = await resolver(validated.hostname);
    } catch {
      throw new OutboundHttpError("dns_failed", "Outbound host could not be resolved.");
    }
    if (resolvedIps.length === 0) {
      throw new OutboundHttpError("dns_failed", "Outbound host could not be resolved.");
    }
    for (let i = 0; i < resolvedIps.length; i += 1) {
      const ip = resolvedIps[i] ?? "";
      if (isNonPublicIp(ip)) {
        throw new OutboundHttpError("blocked_host", "Outbound host is not allowed.");
      }
    }
  }

  const requestedTimeout = init?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timeoutMs =
    Number.isFinite(requestedTimeout) && requestedTimeout > 0
      ? Math.min(Math.floor(requestedTimeout), MAX_TIMEOUT_MS)
      : DEFAULT_TIMEOUT_MS;

  const rawBody = init?.body;
  let response: Response | null = null;
  try {
    if (typeof rawBody === "string") {
      response = await fetch(validated.href, {
        method: init?.method ?? "GET",
        headers: init?.headers,
        body: rawBody,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } else if (rawBody) {
      const copy = new Uint8Array(rawBody.byteLength);
      copy.set(rawBody);
      response = await fetch(validated.href, {
        method: init?.method ?? "GET",
        headers: init?.headers,
        body: copy,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } else {
      response = await fetch(validated.href, {
        method: init?.method ?? "GET",
        headers: init?.headers,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    }
  } catch (err) {
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new OutboundHttpError("timeout", "Outbound request timed out.");
    }
    throw new OutboundHttpError("network_error", "Outbound request failed.");
  }

  if (!response) {
    throw new OutboundHttpError("network_error", "Outbound request failed.");
  }

  if (response.status === 0 || (response.status >= 300 && response.status < 400)) {
    throw new OutboundHttpError("redirect_blocked", "Outbound request redirects are not allowed.");
  }

  return response;
}

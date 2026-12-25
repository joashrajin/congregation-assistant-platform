import {
  createHash,
  createPublicKey,
  createVerify,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { hashOpaqueToken } from "./crypto";

export const PAIRING_CONTRACT_VERSION = 2;
export const MOBILE_NEVER_EXPIRES = "9999-12-31 23:59:59";
export const MOBILE_NEVER_EXPIRES_ISO = "9999-12-31T23:59:59.000Z";
export const MOBILE_ACCESS_TTL_MS = 15 * 60 * 1000;
export const MOBILE_PAIRING_TTL_MS = 24 * 60 * 60 * 1000;
export const MOBILE_TIMESTAMP_SKEW_SEC = 300;
export const MOBILE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export interface CanonicalRequestParams {
  method: string;
  route: string;
  query: Record<string, string>;
  body: string;
  timestamp: string;
  nonce: string;
  token: string;
}

export interface DevicePlan {
  mode: "participant" | "admin";
  scopes: string[];
}

export interface InboxVersionItem {
  notificationUid: string;
  readAt: string | null;
}

function pad2(n: number): string {
  return n < 10 ? `0${String(n)}` : String(n);
}

export function formatMobileDateTime(date: Date): string {
  const y = String(date.getUTCFullYear());
  const mo = pad2(date.getUTCMonth() + 1);
  const d = pad2(date.getUTCDate());
  const h = pad2(date.getUTCHours());
  const mi = pad2(date.getUTCMinutes());
  const s = pad2(date.getUTCSeconds());
  return `${y}-${mo}-${d} ${h}:${mi}:${s}`;
}

export function parseMobileDateTimeMs(value: string): number {
  const trimmed = value.trim();
  if (trimmed === "") return NaN;
  const isoCandidate = trimmed.includes("T") ? trimmed : `${trimmed.replace(" ", "T")}Z`;
  return Date.parse(isoCandidate);
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex") as string;
}

function escapeJsonString(value: string): string {
  return JSON.stringify(value);
}

export function canonicalJsonEncode(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value === "string") {
    return escapeJsonString(value);
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("canonical_json_invalid: Non-finite number.");
    }
    return String(value);
  }
  if (Array.isArray(value)) {
    const items = value as unknown[];
    const parts: string[] = [];
    for (let i = 0; i < items.length; i += 1) {
      parts.push(canonicalJsonEncode(items[i]));
    }
    return `[${parts.join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const entries: string[] = [];
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i] ?? "";
      entries.push(`${escapeJsonString(k)}:${canonicalJsonEncode(record[k])}`);
    }
    return `{${entries.join(",")}}`;
  }
  throw new Error("canonical_json_invalid: Unsupported value type.");
}

export function buildCanonicalRequest(params: CanonicalRequestParams): string {
  const lines: string[] = [
    "CLM-MOBILE-V1",
    params.method.toUpperCase(),
    params.route,
    canonicalJsonEncode(params.query),
    sha256Hex(params.body),
    params.timestamp,
    params.nonce,
    sha256Hex(params.token),
  ];
  return lines.join("\n");
}

function decodeStrictBase64(input: string): Buffer | null {
  const trimmed = input.trim();
  if (trimmed === "" || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    return null;
  }
  const buf = Buffer.from(trimmed, "base64");
  const reencoded = buf.toString("base64") as string;
  if (reencoded !== trimmed) {
    return null;
  }
  return buf;
}

export function validateCanonicalP256PublicKey(base64Der: string): string | null {
  const der = decodeStrictBase64(base64Der);
  if (!der || der.length < 80 || der.length > 200) {
    return null;
  }
  try {
    const keyObj = createPublicKey({
      key: der,
      format: "der",
      type: "spki",
    });
    if (keyObj.asymmetricKeyType !== "ec") {
      return null;
    }
    const details = keyObj.asymmetricKeyDetails;
    if (!details || details.namedCurve !== "prime256v1") {
      return null;
    }
    const exported = keyObj.export({ format: "der", type: "spki" });
    const canonicalDer = Buffer.from(exported);
    if (canonicalDer.length !== der.length) {
      return null;
    }
    if (!timingSafeEqual(canonicalDer, der)) {
      return null;
    }
    return canonicalDer.toString("base64") as string;
  } catch {
    return null;
  }
}

export function verifyMobileSignature(
  publicKeyB64Der: string,
  canonicalPayload: string,
  signatureB64Url: string,
): boolean {
  const canonicalKey = validateCanonicalP256PublicKey(publicKeyB64Der);
  if (!canonicalKey) {
    return false;
  }
  const sigTrimmed = signatureB64Url.trim();
  if (sigTrimmed === "" || !/^[A-Za-z0-9_-]+$/.test(sigTrimmed)) {
    return false;
  }
  try {
    const keyDer = Buffer.from(canonicalKey, "base64");
    const keyObj = createPublicKey({
      key: keyDer,
      format: "der",
      type: "spki",
    });
    const sigBuf = Buffer.from(sigTrimmed, "base64url");
    if (sigBuf.length === 0 || sigBuf.length > 128) {
      return false;
    }
    const verifier = createVerify("sha256");
    verifier.update(canonicalPayload, "utf8");
    return Boolean(verifier.verify(keyObj, sigBuf));
  } catch {
    return false;
  }
}

export function hashMobileSecret(
  purpose: string,
  rawSecret: string,
  tokenKeyOverride?: Buffer,
): string {
  return hashOpaqueToken(`${purpose}\0${rawSecret}`, tokenKeyOverride);
}

export function deriveInboxVersionToken(
  deviceUid: string,
  tokenKeyOverride?: Buffer,
): string {
  return hashMobileSecret("mobile.inbox-check-token", deviceUid, tokenKeyOverride);
}

export function hashInboxVersionToken(
  rawVersionToken: string,
  tokenKeyOverride?: Buffer,
): string {
  return hashMobileSecret("mobile.inbox-check", rawVersionToken, tokenKeyOverride);
}

export function computeSameWeekConflictToken(
  weekUid: string,
  partUid: string,
  participantUid: string,
  rowVersion: string,
  tokenKeyOverride?: Buffer,
): string {
  return hashMobileSecret(
    "mobile.same-week-conflict",
    `${weekUid}\0${partUid}\0${participantUid}\0${rowVersion}`,
    tokenKeyOverride,
  );
}

export function roleLabelForRole(role: string): string {
  if (role === "chairman") return "Chairman";
  if (role === "assistant") return "Assistant";
  if (role === "assignee") return "Assigned";
  return role;
}

export function generateMobileToken(): string {
  return randomBytes(32).toString("base64url") as string;
}

export function generateInboxVersionToken(): string {
  return randomBytes(32).toString("hex") as string;
}

export function defaultPlanForParticipant(
  roleKind: string,
  clientType: "android" | "web",
): DevicePlan {
  if (roleKind === "coordinator" || roleKind === "secretary") {
    const adminScopes: string[] = [
      "schedule:read",
      "assignments:self",
      "schedule:candidates",
      "schedule:swap",
      "service-schedule:candidates",
      "service-schedule:swap",
      "field-service:read",
      "field-service:write",
      "attendance:read",
      "attendance:write",
      "participants:read",
      "participants:write",
    ];
    if (roleKind === "coordinator") {
      adminScopes.push("public-talks:candidates");
      adminScopes.push("public-talks:swap");
      adminScopes.push("support-roster:candidates");
      adminScopes.push("support-roster:swap");
    }
    if (clientType === "web") {
      return { mode: "admin", scopes: ["session:self", ...adminScopes] };
    }
    return { mode: "admin", scopes: adminScopes };
  }

  if (clientType === "web") {
    return { mode: "participant", scopes: ["session:self", "assignments:self"] };
  }
  return { mode: "participant", scopes: ["schedule:read", "assignments:self"] };
}

export function computeInboxVersion(items: readonly InboxVersionItem[]): string {
  const entries: string[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item) {
      entries.push(`${item.notificationUid}:${item.readAt ?? ""}`);
    }
  }
  entries.sort();
  return sha256Hex(entries.join("|")).slice(0, 32);
}

export function parseScopesJson(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const items = parsed as unknown[];
    const out: string[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const entry = items[i];
      if (typeof entry === "string" && entry !== "") {
        out.push(entry);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function formatDayLabel(day: string): string {
  if (day.length === 0) return day;
  return `${day.charAt(0).toUpperCase()}${day.slice(1)}`;
}

export function isValidIsoDate(raw: string): boolean {
  if (!ISO_DATE_PATTERN.test(raw)) return false;
  const ms = Date.parse(`${raw}T00:00:00.000Z`);
  return Number.isFinite(ms);
}

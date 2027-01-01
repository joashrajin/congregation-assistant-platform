import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const HEX_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;
const DEFAULT_KEY_ID = "k1";
const KEY_ID_PATTERN = /^[a-zA-Z0-9_-]{1,24}$/;

export interface ConfiguredKeys {
  dataKey: Buffer | null;
  tokenKey: Buffer | null;
  keysDistinct: boolean;
}

export interface ValidConfiguredKeys {
  dataKey: Buffer;
  tokenKey: Buffer;
}

export interface EnvelopeContext {
  purpose: string;
  recordId: string;
  keyId?: string;
}

export interface CryptoSelfTestResult {
  dataKeyConfigured: boolean;
  tokenKeyConfigured: boolean;
  keysDistinct: boolean;
  roundTripVerified: boolean;
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

function decodeStrictBase64Key(payload: string): Buffer | null {
  if (!BASE64_PATTERN.test(payload)) {
    return null;
  }
  const buf = Buffer.from(payload, "base64");
  if (buf.length !== 32) {
    return null;
  }
  const reencoded = buf.toString("base64") as string;
  return reencoded === payload ? buf : null;
}

export function decodeKeyMaterial(raw: string | undefined): Buffer | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;

  if (trimmed.startsWith("hex:")) {
    const hexPayload = trimmed.slice(4);
    if (!HEX_KEY_PATTERN.test(hexPayload)) return null;
    const hexBuf = Buffer.from(hexPayload, "hex");
    return hexBuf.length === 32 ? hexBuf : null;
  }

  if (trimmed.startsWith("base64:")) {
    return decodeStrictBase64Key(trimmed.slice(7));
  }

  if (HEX_KEY_PATTERN.test(trimmed)) {
    const hexBuf = Buffer.from(trimmed, "hex");
    return hexBuf.length === 32 ? hexBuf : null;
  }

  return decodeStrictBase64Key(trimmed);
}

export function readConfiguredKeys(): ConfiguredKeys {
  const dataKey = decodeKeyMaterial(process.env.CLM_DATA_KEY);
  const tokenKey = decodeKeyMaterial(process.env.CLM_TOKEN_KEY);
  const keysDistinct = dataKey !== null && tokenKey !== null && !timingSafeEqual(dataKey, tokenKey);
  return { dataKey, tokenKey, keysDistinct };
}

export function readValidConfiguredKeys(): ValidConfiguredKeys | null {
  const keys = readConfiguredKeys();
  if (!keys.dataKey || !keys.tokenKey || !keys.keysDistinct) {
    return null;
  }
  return { dataKey: keys.dataKey, tokenKey: keys.tokenKey };
}

function resolveConfiguredKey(kind: "data" | "token", override?: Buffer): Buffer {
  if (override) {
    if (override.length !== 32) {
      const envName = kind === "data" ? "CLM_DATA_KEY" : "CLM_TOKEN_KEY";
      throw new Error(`crypto_key_invalid: ${envName} must be 32 bytes.`);
    }
    return override;
  }
  const keys = readValidConfiguredKeys();
  if (!keys) {
    throw new Error(
      "crypto_key_unavailable: Distinct 32-byte CLM_DATA_KEY and CLM_TOKEN_KEY are required.",
    );
  }
  return kind === "data" ? keys.dataKey : keys.tokenKey;
}

export function deriveEnvelopeKey(masterKey: Buffer, purpose: string, keyId: string): Buffer {
  if (masterKey.length !== 32) {
    throw new Error("crypto_key_invalid: Master key must be 32 bytes.");
  }
  if (!KEY_ID_PATTERN.test(keyId)) {
    throw new Error("crypto_key_invalid: Invalid key ID.");
  }
  if (purpose.trim() === "") {
    throw new Error("crypto_context_invalid: Purpose is required.");
  }
  const salt = Buffer.from(`clm-platform:${keyId}`, "utf8");
  const info = Buffer.from(purpose, "utf8");
  const derived = hkdfSync("sha256", masterKey, salt, info, 32);
  return Buffer.from(derived);
}

function buildAad(keyId: string, purpose: string, recordId: string): Buffer {
  return Buffer.from(`v1|${keyId}|${purpose}|${recordId}`, "utf8");
}

export function encryptEnvelope(
  plaintext: string,
  ctx: EnvelopeContext,
  masterKeyOverride?: Buffer,
): string {
  const keyId = ctx.keyId ?? DEFAULT_KEY_ID;
  const masterKey = resolveConfiguredKey("data", masterKeyOverride);
  if (ctx.recordId.trim() === "") {
    throw new Error("crypto_context_invalid: recordId is required.");
  }
  const subkey = deriveEnvelopeKey(masterKey, ctx.purpose, keyId);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", subkey, iv);
  cipher.setAAD(buildAad(keyId, ctx.purpose, ctx.recordId));
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:${keyId}:${iv.toString("base64")}:${authTag.toString("base64")}:${encrypted.toString("base64")}`;
}

export function decryptEnvelope(
  payload: string,
  ctx: { purpose: string; recordId: string },
  masterKeyOverride?: Buffer,
): string {
  const parts = payload.split(":");
  if (parts.length !== 5 || parts[0] !== "v1") {
    throw new Error("crypto_envelope_invalid: Malformed envelope payload.");
  }
  const keyId = parts[1] ?? "";
  const ivB64 = parts[2] ?? "";
  const tagB64 = parts[3] ?? "";
  const ctB64 = parts[4] ?? "";
  if (
    keyId === "" ||
    ivB64 === "" ||
    tagB64 === "" ||
    ctB64 === "" ||
    !KEY_ID_PATTERN.test(keyId)
  ) {
    throw new Error("crypto_envelope_invalid: Invalid key identifier.");
  }
  const masterKey = resolveConfiguredKey("data", masterKeyOverride);
  const subkey = deriveEnvelopeKey(masterKey, ctx.purpose, keyId);
  const iv = Buffer.from(ivB64, "base64");
  const authTag = Buffer.from(tagB64, "base64");
  const ciphertext = Buffer.from(ctB64, "base64");
  if (iv.length !== 12 || authTag.length !== 16) {
    throw new Error("crypto_envelope_invalid: Invalid IV or authentication tag length.");
  }
  const decipher = createDecipheriv("aes-256-gcm", subkey, iv);
  decipher.setAAD(buildAad(keyId, ctx.purpose, ctx.recordId));
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8") as string;
}

export function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex") as string;
}

export function generateOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashOpaqueToken(rawToken: string, tokenKeyOverride?: Buffer): string {
  const token = rawToken.trim();
  if (token === "") {
    throw new Error("crypto_token_invalid: Token must not be empty.");
  }
  const tokenKey = resolveConfiguredKey("token", tokenKeyOverride);
  return createHmac("sha256", tokenKey).update(token, "utf8").digest("hex") as string;
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length === 0 || a.length !== b.length) {
    return false;
  }
  const bufA = Buffer.from(a.toLowerCase(), "utf8");
  const bufB = Buffer.from(b.toLowerCase(), "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function runCryptoSelfTest(): CryptoSelfTestResult {
  const keys = readConfiguredKeys();
  const dataKeyConfigured = keys.dataKey !== null;
  const tokenKeyConfigured = keys.tokenKey !== null;
  const keysDistinct = keys.keysDistinct;

  if (!dataKeyConfigured || !tokenKeyConfigured || !keysDistinct || !keys.dataKey) {
    return {
      dataKeyConfigured,
      tokenKeyConfigured,
      keysDistinct,
      roundTripVerified: false,
    };
  }

  let roundTripVerified = false;
  try {
    const probe = "clm-platform-selftest";
    const ctx = { purpose: "selftest", recordId: "probe-1" };
    const sealed = encryptEnvelope(probe, ctx, keys.dataKey);
    const opened = decryptEnvelope(sealed, ctx, keys.dataKey);
    let wrongContextRejected = false;
    try {
      decryptEnvelope(sealed, { purpose: "selftest", recordId: "probe-2" }, keys.dataKey);
    } catch {
      wrongContextRejected = true;
    }
    roundTripVerified = opened === probe && wrongContextRejected;
  } catch {
    roundTripVerified = false;
  }

  return {
    dataKeyConfigured,
    tokenKeyConfigured,
    keysDistinct,
    roundTripVerified,
  };
}

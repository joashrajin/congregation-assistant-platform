import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  constantTimeEqualHex,
  decodeKeyMaterial,
  decryptEnvelope,
  encryptEnvelope,
  generateOpaqueToken,
  hashOpaqueToken,
  runCryptoSelfTest,
} from "../sp/lib/crypto";

const ORIG_DATA_KEY = process.env.CLM_DATA_KEY;
const ORIG_TOKEN_KEY = process.env.CLM_TOKEN_KEY;

function freshHexKey(): string {
  return randomBytes(32).toString("hex");
}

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

describe("crypto envelope and token helpers", () => {
  beforeEach(() => {
    process.env.CLM_DATA_KEY = freshHexKey();
    process.env.CLM_TOKEN_KEY = freshHexKey();
  });

  afterEach(() => {
    restoreEnv();
  });

  it("decodes 32-byte hex and base64 keys (with optional prefixes) and rejects invalid ones", () => {
    const raw = randomBytes(32);
    expect(decodeKeyMaterial(raw.toString("hex"))?.equals(raw)).toBe(true);
    expect(decodeKeyMaterial(`hex:${raw.toString("hex")}`)?.equals(raw)).toBe(true);
    expect(decodeKeyMaterial(`  ${raw.toString("base64")}  `)?.equals(raw)).toBe(true);
    expect(decodeKeyMaterial(`base64:${raw.toString("base64")}`)?.equals(raw)).toBe(true);
    expect(decodeKeyMaterial("")).toBeNull();
    expect(decodeKeyMaterial(undefined)).toBeNull();
    expect(decodeKeyMaterial("short")).toBeNull();
    expect(decodeKeyMaterial("hex:short")).toBeNull();
    expect(decodeKeyMaterial("base64:short")).toBeNull();
    expect(decodeKeyMaterial(randomBytes(16).toString("hex"))).toBeNull();
    expect(decodeKeyMaterial("this-is-not-a-valid-32-byte-base64-secret!!!")).toBeNull();
    expect(decodeKeyMaterial(`base64:${raw.toString("base64").slice(0, -1)}`)).toBeNull();
  });

  it("round-trips AES-256-GCM envelopes with HKDF and context-bound AAD", () => {
    const plaintext = "Sensitive verification note for Central Congregation.";
    const ctx = { purpose: "application-note", recordId: "42" };
    const sealed = encryptEnvelope(plaintext, ctx);
    expect(sealed.startsWith("v1:k1:")).toBe(true);
    expect(sealed).not.toContain(plaintext);
    expect(decryptEnvelope(sealed, ctx)).toBe(plaintext);
  });

  it("rejects tampered ciphertext, tampered auth tag, wrong purpose, wrong recordId, and wrong key", () => {
    const ctx = { purpose: "application-note", recordId: "42" };
    const sealed = encryptEnvelope("private payload", ctx);
    const parts = sealed.split(":");

    const badTag = Buffer.from(parts[3], "base64");
    badTag[0] ^= 0xff;
    expect(() =>
      decryptEnvelope(`${parts[0]}:${parts[1]}:${parts[2]}:${badTag.toString("base64")}:${parts[4]}`, ctx),
    ).toThrow();

    const badCt = Buffer.from(parts[4], "base64");
    badCt[0] ^= 0x01;
    expect(() =>
      decryptEnvelope(`${parts[0]}:${parts[1]}:${parts[2]}:${parts[3]}:${badCt.toString("base64")}`, ctx),
    ).toThrow();

    expect(() =>
      decryptEnvelope(sealed, { purpose: "other-purpose", recordId: "42" }),
    ).toThrow();

    expect(() =>
      decryptEnvelope(sealed, { purpose: "application-note", recordId: "43" }),
    ).toThrow();

    expect(() => decryptEnvelope(sealed, ctx, randomBytes(32))).toThrow();
  });

  it("fails closed when keys are missing, malformed, or identical", () => {
    delete process.env.CLM_DATA_KEY;
    expect(() => encryptEnvelope("x", { purpose: "p", recordId: "1" })).toThrow();
    expect(() => hashOpaqueToken("tok")).toThrow();
    expect(runCryptoSelfTest()).toEqual({
      dataKeyConfigured: false,
      tokenKeyConfigured: true,
      keysDistinct: false,
      roundTripVerified: false,
    });

    const same = freshHexKey();
    process.env.CLM_DATA_KEY = same;
    process.env.CLM_TOKEN_KEY = same;
    expect(() => encryptEnvelope("x", { purpose: "p", recordId: "1" })).toThrow();
    expect(() => hashOpaqueToken("tok")).toThrow();
    expect(runCryptoSelfTest().keysDistinct).toBe(false);
    expect(runCryptoSelfTest().roundTripVerified).toBe(false);

    process.env.CLM_DATA_KEY = "not-a-valid-key";
    process.env.CLM_TOKEN_KEY = freshHexKey();
    expect(runCryptoSelfTest().dataKeyConfigured).toBe(false);
  });

  it("passes self-test with distinct 32-byte keys", () => {
    expect(runCryptoSelfTest()).toEqual({
      dataKeyConfigured: true,
      tokenKeyConfigured: true,
      keysDistinct: true,
      roundTripVerified: true,
    });
  });

  it("hashes opaque tokens with HMAC-SHA256 and compares digests in constant time", () => {
    const token = generateOpaqueToken();
    expect(token.length).toBeGreaterThanOrEqual(40);
    const keyA = randomBytes(32);
    const keyB = randomBytes(32);
    const digestA1 = hashOpaqueToken(token, keyA);
    const digestA2 = hashOpaqueToken(token, keyA);
    const digestB = hashOpaqueToken(token, keyB);

    expect(digestA1).toMatch(/^[0-9a-f]{64}$/);
    expect(constantTimeEqualHex(digestA1, digestA2)).toBe(true);
    expect(constantTimeEqualHex(digestA1, digestA2.toUpperCase())).toBe(true);
    expect(constantTimeEqualHex(digestA1, digestB)).toBe(false);
    expect(constantTimeEqualHex(digestA1, "short")).toBe(false);
  });
});

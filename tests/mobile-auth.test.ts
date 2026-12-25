import { createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  MOBILE_TOKEN_PATTERN,
  buildCanonicalRequest,
  canonicalJsonEncode,
  computeInboxVersion,
  computeSameWeekConflictToken,
  defaultPlanForParticipant,
  deriveInboxVersionToken,
  formatMobileDateTime,
  generateMobileToken,
  hashInboxVersionToken,
  hashMobileSecret,
  roleLabelForRole,
  sha256Hex,
  validateCanonicalP256PublicKey,
  verifyMobileSignature,
} from "../sp/lib/mobile-auth";
import { createHmac } from "node:crypto";

function makeP256KeyPair() {
  return generateKeyPairSync("ec", { namedCurve: "prime256v1" });
}

describe("mobile-auth protocol helpers", () => {
  it("encodes canonical JSON with sorted keys and standard escaping", () => {
    expect(canonicalJsonEncode({})).toBe("{}");
    expect(
      canonicalJsonEncode({
        z: true,
        a: "hi\n\"there\"",
        b: [1, null, false],
      }),
    ).toBe('{"a":"hi\\n\\"there\\"","b":[1,null,false],"z":true}');
  });

  it("builds exact 8-line CLM-MOBILE-V1 canonical request string", () => {
    const body = '{"revision":3}';
    const token = "example-access-token";
    const canonical = buildCanonicalRequest({
      method: "post",
      route: "/clm-mobile/v1/privacy-notice/acknowledgement",
      query: { to: "2030-01-31", from: "2030-01-01" },
      body,
      timestamp: "1700000000",
      nonce: "nonce_value_1234567890",
      token,
    });
    const lines = canonical.split("\n");
    expect(lines).toHaveLength(8);
    expect(lines[0]).toBe("CLM-MOBILE-V1");
    expect(lines[1]).toBe("POST");
    expect(lines[2]).toBe("/clm-mobile/v1/privacy-notice/acknowledgement");
    expect(lines[3]).toBe('{"from":"2030-01-01","to":"2030-01-31"}');
    expect(lines[4]).toBe(sha256Hex(body));
    expect(lines[5]).toBe("1700000000");
    expect(lines[6]).toBe("nonce_value_1234567890");
    expect(lines[7]).toBe(sha256Hex(token));
  });

  it("accepts canonical P-256 SPKI keys and rejects trailing bytes or other curves", () => {
    const p256 = makeP256KeyPair();
    const der = p256.publicKey.export({ format: "der", type: "spki" });
    const b64 = der.toString("base64");
    expect(validateCanonicalP256PublicKey(b64)).toBe(b64);

    const withTrailing = Buffer.concat([der, Buffer.from([0x00])]).toString("base64");
    expect(validateCanonicalP256PublicKey(withTrailing)).toBeNull();

    const p384 = generateKeyPairSync("ec", { namedCurve: "secp384r1" });
    expect(
      validateCanonicalP256PublicKey(
        p384.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
      ),
    ).toBeNull();

    const ed = generateKeyPairSync("ed25519");
    expect(
      validateCanonicalP256PublicKey(
        ed.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
      ),
    ).toBeNull();
  });

  it("verifies ECDSA-SHA256 signatures and rejects modified payloads", () => {
    const p256 = makeP256KeyPair();
    const pubB64 = p256.publicKey.export({ format: "der", type: "spki" }).toString("base64");
    const canonical = buildCanonicalRequest({
      method: "GET",
      route: "/clm-mobile/v1/me",
      query: {},
      body: "",
      timestamp: "1700000000",
      nonce: "1234567890abcdef",
      token: "tok-abc",
    });

    const signer = createSign("sha256");
    signer.update(canonical, "utf8");
    const sigB64Url = signer.sign(p256.privateKey).toString("base64url");

    expect(verifyMobileSignature(pubB64, canonical, sigB64Url)).toBe(true);
    expect(verifyMobileSignature(pubB64, `${canonical}x`, sigB64Url)).toBe(false);
    expect(verifyMobileSignature(pubB64, canonical, sigB64Url.slice(0, -1))).toBe(false);
  });

  it("generates 43-char tokens matching Android PairingPayloadParser regex", () => {
    for (let i = 0; i < 5; i += 1) {
      expect(generateMobileToken()).toMatch(MOBILE_TOKEN_PATTERN);
    }
  });

  it("separates HMAC secrets with NUL matching legacy WP Crypto::token_hash", () => {
    const key = randomBytes(32);
    const raw = generateMobileToken();
    const a = hashMobileSecret("mobile.access", raw, key);
    const expectedWp = createHmac("sha256", key).update(`mobile.access\0${raw}`, "utf8").digest("hex");
    expect(a).toBe(expectedWp);

    const r = hashMobileSecret("mobile.refresh", raw, key);
    expect(a).not.toBe(r);

    const vt = deriveInboxVersionToken("dev-123", key);
    expect(vt).toMatch(/^[0-9a-f]{64}$/);
    expect(deriveInboxVersionToken("dev-123", key)).toBe(vt);
    expect(hashInboxVersionToken(vt, key)).toBe(
      createHmac("sha256", key).update(`mobile.inbox-check\0${vt}`, "utf8").digest("hex"),
    );

    const c1 = computeSameWeekConflictToken("w1", "p1", "u1", "rv1", key);
    const c2 = computeSameWeekConflictToken("w1", "p1", "u1", "rv2", key);
    expect(c1).toMatch(/^[0-9a-f]{64}$/);
    expect(c1).not.toBe(c2);

    const v1 = computeInboxVersion([{ notificationUid: "n1", readAt: null }]);
    const v2 = computeInboxVersion([{ notificationUid: "n1", readAt: "2026-12-25T10:00:00.000Z" }]);
    expect(v1).toHaveLength(32);
    expect(v1).not.toBe(v2);
  });

  it("formats UTC datetimes, role labels, and scopes matching existing fixtures", () => {
    expect(formatMobileDateTime(new Date("2026-11-15T12:15:00.000Z"))).toBe("2026-11-15 12:15:00");
    expect(roleLabelForRole("chairman")).toBe("Chairman");
    expect(roleLabelForRole("assistant")).toBe("Assistant");
    expect(roleLabelForRole("assignee")).toBe("Assigned");
    expect(defaultPlanForParticipant("publisher", "android")).toEqual({
      mode: "participant",
      scopes: ["schedule:read", "assignments:self"],
    });
    expect(defaultPlanForParticipant("publisher", "web")).toEqual({
      mode: "participant",
      scopes: ["session:self", "assignments:self"],
    });
    const coord = defaultPlanForParticipant("coordinator", "android");
    expect(coord.mode).toBe("admin");
    expect(coord.scopes).toContain("public-talks:candidates");
    expect(coord.scopes).toContain("schedule:swap");
  });
});

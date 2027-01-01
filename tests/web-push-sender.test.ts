import {
  createDecipheriv,
  createECDH,
  createVerify,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildVapidAuthHeader,
  encryptWebPushPayload,
  sendWebPushNotification,
} from "../sp/lib/web-push-sender";

function makeVapidPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" }) as { d: string };
  const pubRaw = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from((publicKey.export({ format: "jwk" }) as { x: string }).x, "base64url"),
    Buffer.from((publicKey.export({ format: "jwk" }) as { y: string }).y, "base64url"),
  ]);
  return {
    publicKey,
    publicKeyB64u: pubRaw.toString("base64url"),
    privateKeyRawB64u: jwk.d,
    subject: "mailto:admin@example.invalid",
  };
}

describe("web-push-sender (RFC 8291 aes128gcm & RFC 8292 VAPID)", () => {
  it("encrypts payloads that the subscriber ECDH key decrypts cleanly", async () => {
    const subscriber = createECDH("prime256v1");
    subscriber.generateKeys();
    const uaPublic = subscriber.getPublicKey();
    const authSecret = randomBytes(16);
    const plaintext = JSON.stringify({ type: "test", tag: "clm-test", url: "/app" });

    const body = await encryptWebPushPayload(
      plaintext,
      uaPublic.toString("base64url"),
      authSecret.toString("base64url"),
    );
    const salt = body.subarray(0, 16);
    const idlen = body[20] ?? 0;
    const asPublic = body.subarray(21, 21 + idlen);
    const cipherAndTag = body.subarray(21 + idlen);
    const ciphertext = cipherAndTag.subarray(0, cipherAndTag.length - 16);
    const tag = cipherAndTag.subarray(cipherAndTag.length - 16);

    const sharedSecret = subscriber.computeSecret(asPublic);
    const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "utf8"), uaPublic, asPublic]);
    const ikm = Buffer.from(hkdfSync("sha256", sharedSecret, authSecret, keyInfo, 32));
    const cek = Buffer.from(
      hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16),
    );
    const nonce = Buffer.from(
      hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12),
    );

    const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    expect(decrypted[decrypted.length - 1]).toBe(0x02);
    expect(decrypted.subarray(0, decrypted.length - 1).toString("utf8")).toBe(plaintext);
  });

  it("signs valid RFC 8292 ES256 VAPID Authorization headers", () => {
    const vapid = makeVapidPair();
    const header = buildVapidAuthHeader(
      "https://fcm.googleapis.com/fcm/send/example-token",
      vapid,
      1767000000,
    );
    expect(header.startsWith("vapid t=")).toBe(true);
    const match = header.match(/^vapid t=([^,]+), k=(.+)$/);
    expect(match).not.toBeNull();
    const jwt = match![1]!;
    const keyPart = match![2]!;
    expect(keyPart).toBe(vapid.publicKeyB64u);
    const parts = jwt.split(".");
    expect(parts).toHaveLength(3);
    const claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8"));
    expect(claims.aud).toBe("https://fcm.googleapis.com");
    expect(claims.exp).toBe(1767000000 + 12 * 3600);
    const verifier = createVerify("SHA256");
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    expect(
      verifier.verify(
        { key: vapid.publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(parts[2]!, "base64url"),
      ),
    ).toBe(true);
  });

  it("fails closed with 503 when VAPID keys are not configured", async () => {
    delete process.env.CLM_VAPID_PUBLIC_KEY;
    delete process.env.CLM_VAPID_PRIVATE_KEY;
    const res = await sendWebPushNotification(
      {
        endpoint: "https://fcm.googleapis.com/fcm/send/example",
        p256dh: Buffer.alloc(65, 4).toString("base64url"),
        authSecret: randomBytes(16).toString("base64url"),
      },
      { type: "test" },
    );
    expect(res.ok).toBe(false);
    expect(res.status).toBe(503);
    expect(res.error).toBe("push_not_configured");
  });
});

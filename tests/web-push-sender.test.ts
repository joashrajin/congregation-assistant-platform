import {
  createDecipheriv,
  createECDH,
  createVerify,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SafeOutboundFetchInit } from "../sp/lib/outbound-http";

const mockSafeOutboundFetch = vi.fn<
  (url: string, init?: SafeOutboundFetchInit) => Promise<{ ok: boolean; status: number }>
>();

vi.mock("../sp/lib/outbound-http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../sp/lib/outbound-http")>();
  return {
    ...actual,
    safeOutboundFetch: (url: string, init?: SafeOutboundFetchInit) =>
      mockSafeOutboundFetch(url, init),
  };
});

import {
  buildVapidAuthHeader,
  createWebPushDeliveryContext,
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

function makeSubscriber() {
  const subscriber = createECDH("prime256v1");
  subscriber.generateKeys();
  const uaPublic = subscriber.getPublicKey();
  const authSecret = randomBytes(16);
  return {
    subscriber,
    uaPublic,
    authSecret,
    p256dh: uaPublic.toString("base64url"),
    authSecretB64u: authSecret.toString("base64url"),
  };
}

function decryptWebPushBody(
  body: Uint8Array,
  subscriber: ReturnType<typeof createECDH>,
  uaPublic: Buffer,
  authSecret: Buffer,
): string {
  const buf = Buffer.from(body);
  const salt = buf.subarray(0, 16);
  const idlen = buf[20] ?? 0;
  const asPublic = buf.subarray(21, 21 + idlen);
  const cipherAndTag = buf.subarray(21 + idlen);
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
  return decrypted.subarray(0, decrypted.length - 1).toString("utf8");
}

function verifyVapidHeader(
  header: string,
  expectedAud: string,
  vapid: ReturnType<typeof makeVapidPair>,
): void {
  expect(header.startsWith("vapid t=")).toBe(true);
  const match = header.match(/^vapid t=([^,]+), k=(.+)$/);
  expect(match).not.toBeNull();
  const jwt = match![1]!;
  const keyPart = match![2]!;
  expect(keyPart).toBe(vapid.publicKeyB64u);
  const parts = jwt.split(".");
  expect(parts).toHaveLength(3);
  const jwtHeader = JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8"));
  expect(jwtHeader).toEqual({ typ: "JWT", alg: "ES256" });
  const claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8"));
  expect(claims.aud).toBe(expectedAud);
  expect(claims.sub).toBe(vapid.subject);
  const verifier = createVerify("SHA256");
  verifier.update(`${parts[0]}.${parts[1]}`);
  verifier.end();
  expect(
    verifier.verify(
      { key: vapid.publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(parts[2]!, "base64url"),
    ),
  ).toBe(true);
}

describe("web-push-sender (RFC 8291 aes128gcm & RFC 8292 VAPID)", () => {
  beforeEach(() => {
    mockSafeOutboundFetch.mockReset();
    mockSafeOutboundFetch.mockResolvedValue({ ok: true, status: 201 });
  });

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
    const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
    const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));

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

  it("reuses exact Authorization header per origin, signs distinct tokens across origins, and encrypts per target", async () => {
    const vapid = makeVapidPair();
    const payload = { type: "messages", tag: "msg-42", url: "/app/messages" };
    const ctx = createWebPushDeliveryContext(vapid, payload);
    expect(ctx.payloadJson).toBe(JSON.stringify(payload));
    expect(Object.keys(ctx.authHeaderByOrigin)).toHaveLength(0);

    const subA = makeSubscriber();
    const subB = makeSubscriber();
    const subC = makeSubscriber();

    const resA = await sendWebPushNotification(
      {
        endpoint: "https://fcm.googleapis.com/fcm/send/token-a",
        p256dh: subA.p256dh,
        authSecret: subA.authSecretB64u,
      },
      payload,
      vapid,
      ctx,
    );
    const resB = await sendWebPushNotification(
      {
        endpoint: "https://fcm.googleapis.com/fcm/send/token-b",
        p256dh: subB.p256dh,
        authSecret: subB.authSecretB64u,
      },
      payload,
      vapid,
      ctx,
    );
    const resC = await sendWebPushNotification(
      {
        endpoint: "https://updates.push.services.mozilla.com/wpush/v2/token-c",
        p256dh: subC.p256dh,
        authSecret: subC.authSecretB64u,
      },
      payload,
      vapid,
      ctx,
    );

    expect(resA.ok).toBe(true);
    expect(resB.ok).toBe(true);
    expect(resC.ok).toBe(true);
    expect(mockSafeOutboundFetch).toHaveBeenCalledTimes(3);
    expect(Object.keys(ctx.authHeaderByOrigin).sort()).toEqual([
      "o:https://fcm.googleapis.com",
      "o:https://updates.push.services.mozilla.com",
    ]);

    const initA = mockSafeOutboundFetch.mock.calls[0]?.[1];
    const initB = mockSafeOutboundFetch.mock.calls[1]?.[1];
    const initC = mockSafeOutboundFetch.mock.calls[2]?.[1];

    const authA = initA?.headers?.authorization ?? "";
    const authB = initB?.headers?.authorization ?? "";
    const authC = initC?.headers?.authorization ?? "";

    // Same push origin reuses the exact cached Authorization header
    expect(authA).toBe(authB);
    // Different push origin gets a separate valid ES256 token
    expect(authC).not.toBe(authA);
    verifyVapidHeader(authA, "https://fcm.googleapis.com", vapid);
    verifyVapidHeader(authC, "https://updates.push.services.mozilla.com", vapid);

    // Per-target RFC 8291 encryption remains independent and decryptable per subscriber
    const bodyA = initA?.body as Uint8Array;
    const bodyB = initB?.body as Uint8Array;
    const bodyC = initC?.body as Uint8Array;
    expect(Buffer.from(bodyA).equals(Buffer.from(bodyB))).toBe(false);
    expect(Buffer.from(bodyA).equals(Buffer.from(bodyC))).toBe(false);

    const expectedJson = JSON.stringify(payload);
    expect(decryptWebPushBody(bodyA, subA.subscriber, subA.uaPublic, subA.authSecret)).toBe(
      expectedJson,
    );
    expect(decryptWebPushBody(bodyB, subB.subscriber, subB.uaPublic, subB.authSecret)).toBe(
      expectedJson,
    );
    expect(decryptWebPushBody(bodyC, subC.subscriber, subC.uaPublic, subC.authSecret)).toBe(
      expectedJson,
    );
  });

  it("rejects invalid endpoints with 400 without populating delivery context cache and handles malformed VAPID keys lazily", async () => {
    const badVapid = {
      publicKeyB64u: randomBytes(16).toString("base64url"),
      privateKeyRawB64u: randomBytes(16).toString("base64url"),
      subject: "mailto:admin@example.invalid",
    };
    const ctx = createWebPushDeliveryContext(badVapid, { type: "test" });
    const sub = makeSubscriber();

    const invalidRes = await sendWebPushNotification(
      {
        endpoint: "http://127.0.0.1/not-https",
        p256dh: sub.p256dh,
        authSecret: sub.authSecretB64u,
      },
      { type: "test" },
      badVapid,
      ctx,
    );
    expect(invalidRes).toEqual({
      ok: false,
      status: 400,
      gone: false,
      error: "invalid_endpoint",
    });
    expect(Object.keys(ctx.authHeaderByOrigin)).toHaveLength(0);
    expect(mockSafeOutboundFetch).not.toHaveBeenCalled();

    const malformedKeyRes = await sendWebPushNotification(
      {
        endpoint: "https://fcm.googleapis.com/fcm/send/example",
        p256dh: sub.p256dh,
        authSecret: sub.authSecretB64u,
      },
      { type: "test" },
      badVapid,
      ctx,
    );
    expect(malformedKeyRes.ok).toBe(false);
    expect(malformedKeyRes.status).toBe(0);
    expect(malformedKeyRes.gone).toBe(false);
    expect(malformedKeyRes.error).toBeTruthy();
    expect(Object.keys(ctx.authHeaderByOrigin)).toHaveLength(0);
    expect(mockSafeOutboundFetch).not.toHaveBeenCalled();
  });
});

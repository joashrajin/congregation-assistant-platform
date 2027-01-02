import {
  createCipheriv,
  createPrivateKey,
  createSign,
  hkdfSync,
  randomBytes,
  webcrypto,
} from "node:crypto";
import { safeOutboundFetch, validateOutboundHttpsUrl } from "./outbound-http";

export interface VapidConfig {
  publicKeyB64u: string;
  privateKeyRawB64u: string;
  subject: string;
}

export interface WebPushDeliveryContext {
  vapid: VapidConfig;
  payloadJson: string;
  authHeaderByOrigin: Record<string, string>;
  signSigningInput: (signingInput: string) => Buffer;
}

export interface PushSubscriptionTarget {
  endpoint: string;
  p256dh: string;
  authSecret: string;
}

export interface PushSendResult {
  ok: boolean;
  status: number;
  gone: boolean;
  error: string | null;
}

// Pre-encoded base64url({"typ":"JWT","alg":"ES256"})
const VAPID_JWT_HEADER_B64 = "eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9";

function base64UrlEncode(buf: Buffer): string {
  return buf.toString("base64url") as string;
}

function base64UrlDecode(str: string): Buffer {
  return Buffer.from(str, "base64url");
}

export function readVapidConfig(): VapidConfig | null {
  const pub = (process.env.CLM_VAPID_PUBLIC_KEY ?? "").trim();
  const priv = (process.env.CLM_VAPID_PRIVATE_KEY ?? "").trim();
  if (pub === "" || priv === "") return null;
  const rawSubject = (process.env.CLM_VAPID_SUBJECT ?? "").trim();
  const subject = rawSubject !== "" ? rawSubject : "mailto:admin@example.invalid";
  return { publicKeyB64u: pub, privateKeyRawB64u: priv, subject };
}

/**
 * Creates a per-fan-out delivery context that caches serialized payload JSON,
 * lazily imports the VAPID private key once, and reuses signed RFC 8292
 * Authorization headers per distinct push origin.
 */
export function createWebPushDeliveryContext(
  vapid: VapidConfig,
  payload: Record<string, unknown>,
): WebPushDeliveryContext {
  let signWithCachedKey: ((signingInput: string) => Buffer) | null = null;
  return {
    vapid,
    payloadJson: JSON.stringify(payload) ?? "{}",
    authHeaderByOrigin: {},
    signSigningInput: (signingInput: string): Buffer => {
      if (signWithCachedKey !== null) {
        return signWithCachedKey(signingInput);
      }
      const keyObj = importVapidPrivateKey(vapid);
      const signFn = (input: string): Buffer => {
        const signer = createSign("SHA256");
        signer.update(input);
        signer.end();
        return signer.sign({ key: keyObj, dsaEncoding: "ieee-p1363" });
      };
      signWithCachedKey = signFn;
      return signFn(signingInput);
    },
  };
}

/**
 * Encrypts a UTF-8 Web Push payload using RFC 8291 (`aes128gcm`) with zero
 * external dependencies via WebCrypto ECDH P-256, interoperable with WordPress
 * `Web_Push::encrypt_payload` and all modern Android/iOS/desktop push services.
 */
export async function encryptWebPushPayload(
  plaintextUtf8: string,
  subscriberP256dhB64u: string,
  subscriberAuthB64u: string,
): Promise<Buffer> {
  const uaPublic = base64UrlDecode(subscriberP256dhB64u);
  const authSecret = base64UrlDecode(subscriberAuthB64u);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error("Invalid subscriber p256dh public key.");
  }
  if (authSecret.length !== 16) {
    throw new Error("Invalid subscriber auth secret.");
  }

  const salt = randomBytes(16);
  const serverKeyPair = await webcrypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const uaCryptoKey = await webcrypto.subtle.importKey(
    "raw",
    new Uint8Array(uaPublic),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const asPublicRaw = await webcrypto.subtle.exportKey("raw", serverKeyPair.publicKey);
  const asPublic = Buffer.from(asPublicRaw);
  const sharedBits = await webcrypto.subtle.deriveBits(
    { name: "ECDH", public: uaCryptoKey },
    serverKeyPair.privateKey,
    256,
  );
  const sharedSecret = Buffer.from(sharedBits);

  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0", "utf8"),
    uaPublic,
    asPublic,
  ]);
  const ikm = Buffer.from(
    hkdfSync("sha256", sharedSecret, authSecret, keyInfo, 32),
  );
  const cekInfo = Buffer.from("Content-Encoding: aes128gcm\0", "utf8");
  const nonceInfo = Buffer.from("Content-Encoding: nonce\0", "utf8");
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, cekInfo, 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, nonceInfo, 12));

  // RFC 8188 single-record padding delimiter 0x02
  const padded = Buffer.concat([Buffer.from(plaintextUtf8, "utf8"), Buffer.from([0x02])]);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final()]);
  const tag = cipher.getAuthTag();

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const idlen = Buffer.from([asPublic.length]);
  return Buffer.concat([salt, rs, idlen, asPublic, encrypted, tag]);
}

function buildP256Pkcs8FromRaw(rawPrivate: Buffer, rawPublic: Buffer): Buffer {
  // RFC 5958 OneAsymmetricKey / SEC1 ECPrivateKey for prime256v1
  const header = Buffer.from(
    "308187020100301306072a8648ce3d020106082a8648ce3d030107046d306b0201010420",
    "hex",
  );
  const pubPrefix = Buffer.from("a144034200", "hex");
  return Buffer.concat([header, rawPrivate, pubPrefix, rawPublic]);
}

function importVapidPrivateKey(vapid: VapidConfig) {
  const rawPriv = base64UrlDecode(vapid.privateKeyRawB64u);
  const rawPub = base64UrlDecode(vapid.publicKeyB64u);
  const pkcs8 =
    rawPriv.length === 32 && rawPub.length === 65
      ? buildP256Pkcs8FromRaw(rawPriv, rawPub)
      : rawPriv;
  return createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
}

function buildVapidSigningInput(
  aud: string,
  subject: string,
  nowEpochSec?: number,
): string {
  const exp = (nowEpochSec ?? Math.floor(Date.now() / 1000)) + 12 * 3600;
  const claimsB64 = base64UrlEncode(
    Buffer.from(JSON.stringify({ aud, exp, sub: subject }) ?? "{}"),
  );
  return `${VAPID_JWT_HEADER_B64}.${claimsB64}`;
}

function getOrBuildVapidAuthHeader(
  endpoint: string,
  vapid: VapidConfig,
  deliveryContext?: WebPushDeliveryContext,
  nowEpochSec?: number,
): string {
  const url = new URL(endpoint);
  const aud = `${url.protocol}//${url.host}`;
  if (deliveryContext !== undefined) {
    const cacheKey = `o:${aud}`;
    const cached = Object.hasOwn(deliveryContext.authHeaderByOrigin, cacheKey)
      ? deliveryContext.authHeaderByOrigin[cacheKey]
      : undefined;
    if (cached !== undefined) {
      return cached;
    }
    const signingInput = buildVapidSigningInput(aud, vapid.subject, nowEpochSec);
    const sig = deliveryContext.signSigningInput(signingInput);
    const header = `vapid t=${signingInput}.${base64UrlEncode(sig)}, k=${vapid.publicKeyB64u}`;
    deliveryContext.authHeaderByOrigin[cacheKey] = header;
    return header;
  }
  const signingInput = buildVapidSigningInput(aud, vapid.subject, nowEpochSec);
  const keyObj = importVapidPrivateKey(vapid);
  const signer = createSign("SHA256");
  signer.update(signingInput);
  signer.end();
  const sig = signer.sign({ key: keyObj, dsaEncoding: "ieee-p1363" });
  return `vapid t=${signingInput}.${base64UrlEncode(sig)}, k=${vapid.publicKeyB64u}`;
}

/**
 * Signs an RFC 8292 VAPID ES256 JWT Authorization header for the target push origin.
 */
export function buildVapidAuthHeader(
  endpoint: string,
  vapid: VapidConfig,
  nowEpochSec?: number,
): string {
  return getOrBuildVapidAuthHeader(endpoint, vapid, undefined, nowEpochSec);
}

/**
 * Encrypts and delivers a Web Push notification using SSRF-guarded `safeOutboundFetch`.
 * Never logs endpoints, keys, or notification payloads.
 */
export async function sendWebPushNotification(
  target: PushSubscriptionTarget,
  payload: Record<string, unknown>,
  vapidOverride?: VapidConfig,
  deliveryContext?: WebPushDeliveryContext,
): Promise<PushSendResult> {
  const vapid = vapidOverride ?? deliveryContext?.vapid ?? readVapidConfig();
  if (!vapid) {
    return { ok: false, status: 503, gone: false, error: "push_not_configured" };
  }
  const endpoint = target.endpoint.trim();
  if (validateOutboundHttpsUrl(endpoint) === null) {
    return { ok: false, status: 400, gone: false, error: "invalid_endpoint" };
  }

  const activeContext =
    deliveryContext !== undefined &&
    (vapidOverride === undefined || vapidOverride === deliveryContext.vapid)
      ? deliveryContext
      : undefined;

  try {
    const payloadJson =
      deliveryContext !== undefined ? deliveryContext.payloadJson : (JSON.stringify(payload) ?? "{}");
    const body = await encryptWebPushPayload(
      payloadJson,
      target.p256dh,
      target.authSecret,
    );
    const authorization = getOrBuildVapidAuthHeader(endpoint, vapid, activeContext);
    const response = await safeOutboundFetch(endpoint, {
      method: "POST",
      headers: {
        authorization,
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        ttl: "86400",
      },
      body: new Uint8Array(body),
      timeoutMs: 10_000,
    });
    const gone = response.status === 404 || response.status === 410;
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      gone,
      error: response.ok ? null : `HTTP ${response.status}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "push_send_failed";
    return { ok: false, status: 0, gone: false, error: msg };
  }
}

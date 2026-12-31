import { randomUUID } from "node:crypto";
import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { constantTimeEqualHex, readValidConfiguredKeys } from "../../../../lib/crypto";
import {
  MOBILE_ACCESS_TTL_MS,
  MOBILE_NEVER_EXPIRES,
  MOBILE_NEVER_EXPIRES_ISO,
  MOBILE_TOKEN_PATTERN,
  PAIRING_CONTRACT_VERSION,
  deriveInboxVersionToken,
  formatMobileDateTime,
  generateMobileToken,
  hashInboxVersionToken,
  hashMobileSecret,
  parseMobileDateTimeMs,
  parseScopesJson,
  validateCanonicalP256PublicKey,
} from "../../../../lib/mobile-auth";
import { mobileError, mobileJson, parseJsonObject } from "../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const keys = readValidConfiguredKeys();
  if (!keys) {
    return mobileError(503, "mobile_unavailable", "Mobile pairing keys are not configured.");
  }

  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Expected a JSON object body.");
  }

  const version = body.pairingVersion;
  if (version !== PAIRING_CONTRACT_VERSION) {
    return mobileError(
      426,
      "mobile_client_update_required",
      "Update the app before using this pairing code.",
    );
  }

  const modeRaw = body.mode;
  if (modeRaw !== "participant" && modeRaw !== "admin") {
    return mobileError(400, "invalid_pairing", "mode must be participant or admin.");
  }

  const platformRaw = body.platform;
  if (platformRaw !== "android" && platformRaw !== "web") {
    return mobileError(400, "invalid_pairing", "platform must be android or web.");
  }

  const pairingCodeRaw = typeof body.pairingCode === "string" ? body.pairingCode.trim() : "";
  if (!MOBILE_TOKEN_PATTERN.test(pairingCodeRaw)) {
    return mobileError(401, "invalid_pairing", "Invalid pairingCode.");
  }

  const publicKeyRaw = typeof body.publicKey === "string" ? body.publicKey : "";
  const canonicalPubKey = validateCanonicalP256PublicKey(publicKeyRaw);
  if (!canonicalPubKey) {
    return mobileError(400, "invalid_public_key", "publicKey must use canonical P-256 encoding.");
  }

  const deviceName = typeof body.deviceName === "string" ? body.deviceName.trim() : "";
  const appVersion = typeof body.appVersion === "string" ? body.appVersion.trim() : "";
  if (deviceName.length < 1 || deviceName.length > 120) {
    return mobileError(400, "invalid_request", "deviceName must be 1 to 120 characters.");
  }
  if (appVersion.length < 1 || appVersion.length > 40) {
    return mobileError(400, "invalid_request", "appVersion must be 1 to 40 characters.");
  }

  const tokenHash = hashMobileSecret("mobile.pairing", pairingCodeRaw, keys.tokenKey);
  const grants = await db.system.mobile_pairing_grants.list({
    where: { tokenHash },
    limit: 1,
  });
  const grant = grants[0];
  if (!grant || grant.revokedAt || grant.consumedAt) {
    return mobileError(401, "invalid_pairing", "The pairing code is invalid or expired.");
  }
  if (!constantTimeEqualHex(grant.tokenHash, tokenHash)) {
    return mobileError(401, "invalid_pairing", "The pairing code is invalid or expired.");
  }
  const expiresMs = parseMobileDateTimeMs(grant.expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    return mobileError(401, "invalid_pairing", "The pairing code is invalid or expired.");
  }
  if (grant.mode !== modeRaw || grant.clientType !== platformRaw) {
    return mobileError(401, "invalid_pairing", "The pairing code does not match this device.");
  }

  const participant = await db.system.participants.get(grant.participantId);
  if (!participant || !participant.active) {
    return mobileError(401, "invalid_pairing", "The linked participant is no longer active.");
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const accessEndDate = new Date(now.getTime() + MOBILE_ACCESS_TTL_MS);
  const accessEndIso = accessEndDate.toISOString();
  const accessToken = generateMobileToken();
  const refreshToken = generateMobileToken();
  const deviceUid = randomUUID() as string;
  const inboxVersionToken = deriveInboxVersionToken(deviceUid, keys.tokenKey);
  const scopes = parseScopesJson(grant.scopesJson);

  const modeValue: "participant" | "admin" = modeRaw === "admin" ? "admin" : "participant";
  const platformValue: "android" | "web" = platformRaw === "web" ? "web" : "android";

  let deviceId = 0;
  try {
    const device = await db.system.mobile_devices.create({
      deviceUid,
      participantId: participant.id,
      pairingGrantId: grant.id,
      mode: modeValue,
      platform: platformValue,
      deviceName,
      appVersion,
      publicKeySpkiB64: canonicalPubKey,
      scopesJson: JSON.stringify(scopes),
      accessTokenHash: hashMobileSecret("mobile.access", accessToken, keys.tokenKey),
      accessExpiresAt: accessEndIso,
      refreshTokenHash: hashMobileSecret("mobile.refresh", refreshToken, keys.tokenKey),
      refreshExpiresAt: MOBILE_NEVER_EXPIRES_ISO,
      inboxVersionTokenHash: hashInboxVersionToken(inboxVersionToken, keys.tokenKey),
      lastSeenAt: nowIso,
      createdAt: nowIso,
    });
    deviceId = device.id;
  } catch (err) {
    const raw: unknown = err;
    if (typeof raw === "object" && raw !== null) {
      const candidate = raw as { status?: unknown; code?: unknown };
      if (candidate.status === 409 && candidate.code === "unique_violation") {
        return mobileError(401, "invalid_pairing", "The pairing code is invalid or expired.");
      }
    }
    throw err;
  }

  await db.system.mobile_pairing_grants.update(grant.id, { consumedAt: nowIso });

  await db.system.audit_events.create({
    action: "mobile.device_paired",
    targetType: "mobile_device",
    targetId: deviceId,
    outcome: "ok",
    summary: `Connected ${platformValue} ${modeValue} device paired via one-time code.`,
    createdAt: nowIso,
  });

  return mobileJson(201, {
    deviceId: deviceUid,
    mode: modeValue,
    scopes,
    accessToken,
    accessExpiresAt: formatMobileDateTime(accessEndDate),
    refreshToken,
    refreshExpiresAt: MOBILE_NEVER_EXPIRES,
  });
}

import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { encryptEnvelope, generateOpaqueToken, readConfiguredKeys } from "../../../../../lib/crypto";
import {
  BRIDGE_PROTOCOL,
  BRIDGE_SECRET_PURPOSE,
  BRIDGE_VERSION,
  hashBridgePairingToken,
  isValidPeerId,
} from "../../../../../lib/hall-bridge";
import { bridgeError, bridgeJson } from "../../../../../lib/hall-bridge-http";
import { parseJsonObject } from "../../../../../lib/mobile-http";
import { isValidOutboundHttpsUrl } from "../../../../../lib/outbound-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const keys = readConfiguredKeys();
  const dataKey = keys.dataKey;
  const tokenKey = keys.tokenKey;
  if (!dataKey || !tokenKey || !keys.keysDistinct) {
    return bridgeError(503, "clm_bridge_unavailable", "Bridge keys are not configured.");
  }

  const body = parseJsonObject(request.body);
  if (!body) {
    return bridgeError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const rawToken = typeof body.token === "string" ? body.token.trim() : "";
  const partnerPeerId = typeof body.partnerPeerId === "string" ? body.partnerPeerId.trim() : "";
  const partnerName = typeof body.partnerName === "string" ? body.partnerName.trim() : "";
  const partnerPlatform =
    body.partnerPlatform === "spacefast" ? "spacefast" : "wordpress";
  const partnerBaseUrl =
    typeof body.partnerBaseUrl === "string" ? body.partnerBaseUrl.trim() : "";

  if (
    rawToken.length < 20 ||
    !isValidPeerId(partnerPeerId) ||
    partnerName.length < 2 ||
    partnerName.length > 120
  ) {
    return bridgeError(400, "invalid_request", "Valid pairing token, partnerPeerId, and partnerName are required.");
  }

  if (partnerBaseUrl !== "" && !isValidOutboundHttpsUrl(partnerBaseUrl)) {
    return bridgeError(
      400,
      "invalid_request",
      "partnerBaseUrl must be a public https:// URL on port 443.",
    );
  }

  const tokenHash = hashBridgePairingToken(rawToken, tokenKey);
  const rows = await db.system.hall_bridge_pairing_tokens.list({
    where: { tokenHash },
    limit: 1,
  });
  const tokenRow = rows[0];
  if (!tokenRow || tokenRow.consumedAt || tokenRow.revokedAt) {
    return bridgeError(401, "clm_bridge_pairing_invalid", "Pairing token is invalid or already used.");
  }

  const expiresMs = Date.parse(tokenRow.expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    return bridgeError(401, "clm_bridge_pairing_expired", "Pairing token has expired.");
  }

  if (partnerPeerId === tokenRow.hostPeerId) {
    return bridgeError(409, "clm_bridge_peer_conflict", "Peer ID conflicts with the host peer.");
  }

  const existingPeers = await db.system.hall_bridge_peers.list({
    where: { peerId: partnerPeerId },
    limit: 1,
  });
  const existing = existingPeers[0];
  if (existing) {
    if (
      !existing.revokedAt ||
      existing.role !== "partner" ||
      existing.hallUid !== tokenRow.hallUid
    ) {
      return bridgeError(409, "clm_bridge_peer_conflict", "Peer ID is already in use.");
    }
  }

  const nowIso = new Date().toISOString();
  const bridgeSecret = generateOpaqueToken();
  const secretEncrypted = encryptEnvelope(
    bridgeSecret,
    { purpose: BRIDGE_SECRET_PURPOSE, recordId: partnerPeerId },
    dataKey,
  );

  try {
    if (existing) {
      await db.system.hall_bridge_peers.update(existing.id, {
        hallUid: tokenRow.hallUid,
        hallName: tokenRow.hallName,
        displayName: partnerName,
        role: "partner",
        platform: partnerPlatform,
        baseUrl: partnerBaseUrl !== "" ? partnerBaseUrl : null,
        secretEncrypted,
        pairingTokenId: tokenRow.id,
        revokedAt: null,
      });
    } else {
      await db.system.hall_bridge_peers.create({
        peerId: partnerPeerId,
        hallUid: tokenRow.hallUid,
        hallName: tokenRow.hallName,
        displayName: partnerName,
        role: "partner",
        platform: partnerPlatform,
        baseUrl: partnerBaseUrl !== "" ? partnerBaseUrl : null,
        secretEncrypted,
        pairingTokenId: tokenRow.id,
      });
    }
  } catch (err) {
    const raw: unknown = err;
    if (typeof raw === "object" && raw !== null) {
      const candidate = raw as { status?: unknown; code?: unknown };
      if (candidate.status === 409 && candidate.code === "unique_violation") {
        if (!existing) {
          const tokenMatch = await db.system.hall_bridge_peers.list({
            where: { pairingTokenId: tokenRow.id },
            limit: 1,
          });
          if (!tokenMatch[0]) {
            return bridgeError(409, "clm_bridge_peer_conflict", "Peer ID is already in use.");
          }
        }
        return bridgeError(
          401,
          "clm_bridge_pairing_invalid",
          "Pairing token is invalid or already used.",
        );
      }
    }
    throw err;
  }

  await db.system.hall_bridge_pairing_tokens.update(tokenRow.id, {
    consumedAt: nowIso,
  });

  return bridgeJson(200, {
    version: BRIDGE_VERSION,
    protocol: BRIDGE_PROTOCOL,
    hall: {
      hallUid: tokenRow.hallUid,
      name: tokenRow.hallName,
      hostPeerId: tokenRow.hostPeerId,
    },
    peer: {
      peerId: partnerPeerId,
      name: partnerName,
      role: "partner",
      platform: partnerPlatform,
    },
    bridgeSecret,
  });
}

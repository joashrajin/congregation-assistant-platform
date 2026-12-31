import type { Db, RouteResponse } from "spacepress/server";
import { decryptEnvelope, readConfiguredKeys } from "./crypto";
import {
  BRIDGE_SECRET_PURPOSE,
  BRIDGE_TIMESTAMP_SKEW_SEC,
  BRIDGE_VERSION,
  type BridgeAssignmentStatus,
  buildBridgePathAndQuery,
  hashBridgeNonce,
  isBridgeTimestampFresh,
  isValidPeerId,
  serializeAssignmentRow,
  verifyBridgeSignature,
} from "./hall-bridge";
export {
  serializeAssignmentRow,
  serializeCardRow,
  serializeDutyRow,
} from "./hall-bridge";
import { getHeader, type QueryLike } from "./mobile-http";

export const BRIDGE_SECURITY_HEADERS: Record<string, string> = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export function bridgeJson(status: number, payload: unknown): RouteResponse {
  return {
    status,
    headers: BRIDGE_SECURITY_HEADERS,
    body: JSON.stringify(payload),
  };
}

export function bridgeError(
  status: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): RouteResponse {
  const payload: Record<string, unknown> = {
    error: code,
    message,
  };
  if (extra) {
    const entries = Object.entries(extra);
    for (let i = 0; i < entries.length; i += 1) {
      const pair = entries[i];
      if (!pair) continue;
      const key = pair[0];
      if (typeof key === "string") {
        payload[key] = pair[1];
      }
    }
  }
  return bridgeJson(status, payload);
}

export interface AuthenticatedBridgePeer {
  peerRowId: number;
  peerId: string;
  hallUid: string;
  hallName: string;
  displayName: string;
  role: "host" | "partner";
  platform: "wordpress" | "spacefast";
}

export type BridgeAuthResult =
  | { ok: true; peer: AuthenticatedBridgePeer; error: null }
  | { ok: false; peer: null; error: RouteResponse };

export async function authenticateBridgeRequest(params: {
  method: string;
  routePath: string;
  headers: Record<string, string>;
  query: QueryLike;
  body: string;
  db: Db;
}): Promise<BridgeAuthResult> {
  const keys = readConfiguredKeys();
  const dataKey = keys.dataKey;
  const tokenKey = keys.tokenKey;
  if (!dataKey || !tokenKey || !keys.keysDistinct) {
    return {
      ok: false,
      peer: null,
      error: bridgeError(503, "clm_bridge_unavailable", "Bridge keys are not configured."),
    };
  }

  const versionHeader = getHeader(params.headers, "x-clm-bridge-version");
  const peerId = getHeader(params.headers, "x-clm-bridge-peer");
  const timestamp = getHeader(params.headers, "x-clm-bridge-timestamp");
  const nonce = getHeader(params.headers, "x-clm-bridge-nonce");
  const signature = getHeader(params.headers, "x-clm-bridge-signature");

  if (
    versionHeader !== String(BRIDGE_VERSION) ||
    !isValidPeerId(peerId) ||
    nonce.length < 16 ||
    nonce.length > 128 ||
    signature === "" ||
    !isBridgeTimestampFresh(timestamp)
  ) {
    return {
      ok: false,
      peer: null,
      error: bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request."),
    };
  }

  const peerRows = await params.db.system.hall_bridge_peers.list({
    where: { peerId },
    limit: 1,
  });
  const peerRow = peerRows[0];
  if (!peerRow || peerRow.revokedAt) {
    return {
      ok: false,
      peer: null,
      error: bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request."),
    };
  }

  let sharedSecret = "";
  try {
    sharedSecret = decryptEnvelope(
      peerRow.secretEncrypted,
      { purpose: BRIDGE_SECRET_PURPOSE, recordId: peerRow.peerId },
      dataKey,
    );
  } catch {
    return {
      ok: false,
      peer: null,
      error: bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request."),
    };
  }

  const pathAndQuery = buildBridgePathAndQuery(params.routePath, params.query.entries());
  const valid = verifyBridgeSignature(
    sharedSecret,
    params.method,
    pathAndQuery,
    timestamp,
    nonce,
    params.body,
    signature,
  );
  if (!valid) {
    return {
      ok: false,
      peer: null,
      error: bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request."),
    };
  }

  const nonceHash = hashBridgeNonce(peerRow.peerId, nonce, tokenKey);
  const existingNonces = await params.db.system.hall_bridge_nonces.list({
    where: { peerId: peerRow.peerId, nonceHash },
    limit: 1,
  });
  if (existingNonces.length > 0) {
    return {
      ok: false,
      peer: null,
      error: bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request."),
    };
  }

  try {
    await params.db.system.hall_bridge_nonces.create({
      peerId: peerRow.peerId,
      nonceHash,
      expiresAt: new Date(Date.now() + BRIDGE_TIMESTAMP_SKEW_SEC * 2 * 1000).toISOString(),
    });
  } catch {
    return {
      ok: false,
      peer: null,
      error: bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request."),
    };
  }

  return {
    ok: true,
    peer: {
      peerRowId: peerRow.id,
      peerId: peerRow.peerId,
      hallUid: peerRow.hallUid,
      hallName: peerRow.hallName,
      displayName: peerRow.displayName,
      role: peerRow.role,
      platform: peerRow.platform,
    },
    error: null,
  };
}

export interface BridgeAssignmentRowLike {
  bridgeAssignmentId: string;
  bridgeCardId: string;
  code: string;
  scheduledMonth: string;
  dueDate: string | null;
  holderPeerId: string;
  previousHolderPeerId: string | null;
  status: BridgeAssignmentStatus;
  checklistStateJson: string;
  completedDate: string | null;
  durationMinutes: number | null;
  volunteerCount: number | null;
  repairNotes: string;
  completedAtIso: string | null;
  recordedAtIso: string | null;
  rowVersion: number;
  updatedAtIso: string;
}

export function guardBridgeAssignmentMutation(
  peer: AuthenticatedBridgePeer,
  row: BridgeAssignmentRowLike,
): RouteResponse | null {
  if (peer.role !== "host" && row.holderPeerId !== peer.peerId) {
    return bridgeError(
      403,
      "clm_bridge_forbidden",
      "Only the assigned holder congregation or hall host can modify this assignment.",
    );
  }
  if (row.status === "recorded" || row.status === "cancelled") {
    return bridgeError(
      409,
      "bridge_assignment_closed",
      `Bridge assignment is ${row.status} and cannot be modified.`,
      {
        status: row.status,
        current: serializeAssignmentRow(row),
      },
    );
  }
  return null;
}

export function maxIsoWatermark(values: string[]): string {
  let latest = "";
  for (let i = 0; i < values.length; i += 1) {
    const val = values[i];
    if (val && val > latest) {
      latest = val;
    }
  }
  return latest !== "" ? latest : new Date().toISOString();
}

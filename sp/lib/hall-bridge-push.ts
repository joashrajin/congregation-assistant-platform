import { randomBytes } from "node:crypto";
import type { SystemDb } from "spacepress/server";
import {
  BRIDGE_SECRET_PURPOSE,
  BRIDGE_VERSION,
  signBridgeRequest,
  type BridgeAssignmentPayload,
  type BridgeCardPayload,
  type BridgeDutyPayload,
} from "./hall-bridge";
import { isValidOutboundHttpsUrl, safeOutboundFetch } from "./outbound-http";

export function extractBridgePath(baseUrl: string, subPath: string): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  const cleanSub = subPath.startsWith("/") ? subPath : `/${subPath}`;
  const afterScheme = cleanBase.startsWith("https://")
    ? cleanBase.slice("https://".length)
    : cleanBase;
  const slashIndex = afterScheme.indexOf("/");
  const basePath = slashIndex >= 0 ? afterScheme.slice(slashIndex) : "";
  return `${basePath}${cleanSub}`;
}

export function buildSignedBridgeHeaders(params: {
  secret: string;
  peerId: string;
  method: string;
  pathAndQuery: string;
  rawBody: string;
  timestampSec?: number;
  nonce?: string;
}): Record<string, string> {
  const timestamp = String(params.timestampSec ?? Math.floor(Date.now() / 1000));
  const nonce = params.nonce ?? randomBytes(18).toString("base64url");
  const signature = signBridgeRequest(
    params.secret,
    params.method,
    params.pathAndQuery,
    timestamp,
    nonce,
    params.rawBody,
  );
  return {
    "x-clm-bridge-version": String(BRIDGE_VERSION),
    "x-clm-bridge-peer": params.peerId,
    "x-clm-bridge-timestamp": timestamp,
    "x-clm-bridge-nonce": nonce,
    "x-clm-bridge-signature": signature,
    "content-type": "application/json",
    accept: "application/json",
  };
}

const PEER_PUSH_BATCH_SIZE = 5;
const PEER_FETCH_TIMEOUT_MS = 10_000;

interface ActivePushPeer {
  peerId: string;
  baseUrl: string;
  secretEncrypted: string;
}

type PeerPushOutcome =
  | { status: "pushed" }
  | { status: "conflict" }
  | { status: "failed"; error: string };

export async function pushBridgeChangesToPeers(
  db: SystemDb,
  dataKey: Buffer,
  localPeerId: string,
  decryptFn: (payload: string, ctx: { purpose: string; recordId: string }, key: Buffer) => string,
  payload: {
    hallUid: string;
    hallDuties?: BridgeDutyPayload[];
    maintenanceCards?: BridgeCardPayload[];
    maintenanceAssignments?: BridgeAssignmentPayload[];
    watermark?: string;
  },
): Promise<{ pushed: number; conflicts: number }> {
  const peers = await db.hall_bridge_peers.list({
    where: { hallUid: payload.hallUid },
    limit: 20,
  });

  let pushed = 0;
  let conflicts = 0;
  const failures: string[] = [];

  const activePeers: ActivePushPeer[] = [];
  for (let i = 0; i < peers.length; i += 1) {
    const peer = peers[i];
    if (!peer || peer.revokedAt) continue;
    const baseUrl = (peer.baseUrl ?? "").trim().replace(/\/+$/, "");
    if (baseUrl === "") continue;
    if (!isValidOutboundHttpsUrl(baseUrl)) {
      failures.push(`${peer.peerId}: invalid outbound URL`);
      continue;
    }
    activePeers.push({
      peerId: peer.peerId,
      baseUrl,
      secretEncrypted: peer.secretEncrypted,
    });
  }

  const rawBody = JSON.stringify({
    hallUid: payload.hallUid,
    hallDuties: payload.hallDuties ?? [],
    maintenanceCards: payload.maintenanceCards ?? [],
    maintenanceAssignments: payload.maintenanceAssignments ?? [],
    watermark: payload.watermark ?? new Date().toISOString(),
  });

  for (let offset = 0; offset < activePeers.length; offset += PEER_PUSH_BATCH_SIZE) {
    const batch = activePeers.slice(offset, offset + PEER_PUSH_BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map(async (peer): Promise<PeerPushOutcome> => {
        try {
          const secret = decryptFn(
            peer.secretEncrypted,
            { purpose: BRIDGE_SECRET_PURPOSE, recordId: peer.peerId },
            dataKey,
          );
          const pathAndQuery = extractBridgePath(peer.baseUrl, "/sync/push");
          const headers = buildSignedBridgeHeaders({
            secret,
            peerId: localPeerId,
            method: "POST",
            pathAndQuery,
            rawBody,
          });
          const response = await safeOutboundFetch(`${peer.baseUrl}/sync/push`, {
            method: "POST",
            headers,
            body: rawBody,
            timeoutMs: PEER_FETCH_TIMEOUT_MS,
          });
          if (response.status === 409) {
            return { status: "conflict" };
          }
          if (!response.ok) {
            return { status: "failed", error: `${peer.peerId}: HTTP ${response.status}` };
          }
          return { status: "pushed" };
        } catch (err) {
          const msg = err instanceof Error ? err.message : "network error";
          return { status: "failed", error: `${peer.peerId}: ${msg}` };
        }
      }),
    );

    for (let j = 0; j < results.length; j += 1) {
      const result = results[j];
      const peer = batch[j];
      if (!result || !peer) continue;
      if (result.status === "fulfilled") {
        const outcome = result.value;
        if (outcome.status === "conflict") {
          conflicts += 1;
        } else if (outcome.status === "pushed") {
          pushed += 1;
        } else {
          failures.push(outcome.error);
        }
      } else {
        failures.push(`${peer.peerId}: network error`);
      }
    }
  }

  if (failures.length > 0) {
    throw new Error(`Bridge push failed for ${failures.join(", ")}.`);
  }

  return { pushed, conflicts };
}

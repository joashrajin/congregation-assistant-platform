import type { SystemDb } from "spacepress/server";
import {
  BRIDGE_SECRET_PURPOSE,
  buildBridgePathAndQuery,
  isValidBridgeId,
  isValidPeerId,
} from "./hall-bridge";
export { slugifyPeerId } from "./hall-bridge";
import { applyBridgeBatch, type BridgeSyncConflict } from "./hall-bridge-batch";
export type { BridgeSyncConflict } from "./hall-bridge-batch";
import {
  buildSignedBridgeHeaders,
  extractBridgePath,
} from "./hall-bridge-push";
export {
  buildSignedBridgeHeaders,
  extractBridgePath,
  pushBridgeChangesToPeers,
} from "./hall-bridge-push";

const ROTA_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface ParsedPairingPayload {
  hostBaseUrl: string;
  hostPeerId: string;
  hallUid: string;
  hallName: string;
  token: string;
}

export interface ParsedHallRotaLink {
  origin: string;
  endpointUrl: string;
  key: string;
}

export function parsePairingPayload(raw: string): ParsedPairingPayload | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  const rawBase = typeof obj.hostBaseUrl === "string" ? obj.hostBaseUrl.trim() : "";
  const hostBaseUrl = rawBase.replace(/\/+$/, "");
  const hostPeerId = typeof obj.hostPeerId === "string" ? obj.hostPeerId.trim().toLowerCase() : "";
  const hallUid = typeof obj.hallUid === "string" ? obj.hallUid.trim() : "";
  const hallName =
    typeof obj.hallName === "string" && obj.hallName.trim() !== ""
      ? obj.hallName.trim()
      : "Shared Kingdom Hall";
  const token = typeof obj.token === "string" ? obj.token.trim() : "";

  if (
    !hostBaseUrl.startsWith("https://") ||
    !isValidPeerId(hostPeerId) ||
    !isValidBridgeId(hallUid) ||
    hallName.length > 120 ||
    token.length < 20
  ) {
    return null;
  }

  return { hostBaseUrl, hostPeerId, hallUid, hallName, token };
}

export function parseHallRotaLink(rawUrl: string, keyOverride?: string): ParsedHallRotaLink | null {
  const trimmedUrl = rawUrl.trim();
  if (!trimmedUrl.startsWith("https://")) {
    return null;
  }
  const hashIndex = trimmedUrl.indexOf("#");
  const withoutHash = hashIndex >= 0 ? trimmedUrl.slice(0, hashIndex) : trimmedUrl;
  const fragment = hashIndex >= 0 ? trimmedUrl.slice(hashIndex + 1) : "";

  let extractedKey = (keyOverride ?? "").trim();
  if (extractedKey === "" && fragment !== "") {
    const parts = fragment.split("&");
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i] ?? "";
      if (part.startsWith("k=")) {
        extractedKey = part.slice(2).trim();
        break;
      }
    }
  }

  if (!ROTA_KEY_PATTERN.test(extractedKey)) {
    return null;
  }

  const afterScheme = withoutHash.slice("https://".length);
  const slashIndex = afterScheme.indexOf("/");
  const host = slashIndex >= 0 ? afterScheme.slice(0, slashIndex) : afterScheme;
  if (host === "" || host.indexOf(" ") >= 0) {
    return null;
  }
  const origin = `https://${host}`;
  return {
    origin,
    endpointUrl: `${origin}/wp-json/clm-mobile/v1/hall-rota`,
    key: extractedKey,
  };
}

export async function applyBridgeBatchToDb(
  db: SystemDb,
  hallUid: string,
  payload: {
    hallDuties?: unknown[];
    maintenanceCards?: unknown[];
    maintenanceAssignments?: unknown[];
  },
  options?: { trackConflicts?: boolean },
): Promise<{ applied: number; skipped: number; conflicts: BridgeSyncConflict[] }> {
  const trackConflicts = options?.trackConflicts === true;
  return await applyBridgeBatch(db, hallUid, payload, {
    mode: trackConflicts ? "push" : "pull",
  });
}

export async function pullChangesFromHost(
  db: SystemDb,
  hostPeer: {
    id: number;
    peerId: string;
    hallUid: string;
    baseUrl: string | null;
    secretEncrypted: string;
    lastWatermark: string | null;
  },
  dataKey: Buffer,
  localPeerId: string,
  decryptFn: (payload: string, ctx: { purpose: string; recordId: string }, key: Buffer) => string,
): Promise<{ applied: number; skipped: number; watermark: string }> {
  const baseUrl = (hostPeer.baseUrl ?? "").trim().replace(/\/+$/, "");
  if (!baseUrl.startsWith("https://")) {
    throw new Error("Host peer has no https:// baseUrl configured.");
  }

  const secret = decryptFn(
    hostPeer.secretEncrypted,
    { purpose: BRIDGE_SECRET_PURPOSE, recordId: hostPeer.peerId },
    dataKey,
  );

  const since = (hostPeer.lastWatermark ?? "").trim();
  const subPath = since !== "" ? "/changes" : "/snapshot";
  const queryEntries: [string, string][] = since !== "" ? [["since", since]] : [];
  const rawPath = extractBridgePath(baseUrl, subPath);
  const pathAndQuery = buildBridgePathAndQuery(rawPath, queryEntries);
  const targetUrl =
    since !== ""
      ? `${baseUrl}/changes?since=${encodeURIComponent(since)}`
      : `${baseUrl}/snapshot`;

  const headers = buildSignedBridgeHeaders({
    secret,
    peerId: localPeerId,
    method: "GET",
    pathAndQuery,
    rawBody: "",
  });

  const response = await fetch(targetUrl, {
    method: "GET",
    headers,
  });
  if (!response.ok) {
    throw new Error(`Bridge sync failed with HTTP ${response.status}.`);
  }

  const parsed: unknown = await response.json();
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Bridge sync returned invalid JSON.");
  }
  const data = parsed as Record<string, unknown>;

  const appliedResult = await applyBridgeBatchToDb(db, hostPeer.hallUid, {
    hallDuties: Array.isArray(data.hallDuties) ? (data.hallDuties as unknown[]) : [],
    maintenanceCards: Array.isArray(data.maintenanceCards)
      ? (data.maintenanceCards as unknown[])
      : [],
    maintenanceAssignments: Array.isArray(data.maintenanceAssignments)
      ? (data.maintenanceAssignments as unknown[])
      : [],
  });

  let watermark = new Date().toISOString();
  if (typeof data.watermark === "string" && data.watermark.trim() !== "") {
    watermark = data.watermark.trim();
  } else if (typeof data.hall === "object" && data.hall !== null && !Array.isArray(data.hall)) {
    const hallObj = data.hall as Record<string, unknown>;
    if (typeof hallObj.watermark === "string" && hallObj.watermark.trim() !== "") {
      watermark = hallObj.watermark.trim();
    }
  }

  await db.hall_bridge_peers.update(hostPeer.id, {
    lastWatermark: watermark,
    lastSyncAt: new Date().toISOString(),
  });

  return {
    applied: appliedResult.applied,
    skipped: appliedResult.skipped,
    watermark,
  };
}

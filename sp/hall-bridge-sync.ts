import { cron } from "spacepress";
import { decryptEnvelope, readConfiguredKeys } from "./lib/crypto";
import { slugifyPeerId } from "./lib/hall-bridge";
import { pullChangesFromHost } from "./lib/hall-bridge-client";

const HOST_PULL_BATCH_SIZE = 5;

interface ActiveHostPeer {
  id: number;
  peerId: string;
  hallUid: string;
  baseUrl: string | null;
  secretEncrypted: string;
  lastWatermark: string | null;
}

export const hallBridgeSyncCron = cron("*/30 * * * *", async ({ db }) => {
  const keys = readConfiguredKeys();
  const dataKey = keys.dataKey;
  if (!dataKey || !keys.tokenKey || !keys.keysDistinct) {
    return;
  }

  const [peers, settingsRows] = await Promise.all([
    db.hall_bridge_peers.list({ limit: 20 }),
    db.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
  ]);

  const settings = settingsRows[0];
  const localPeerId = settings ? slugifyPeerId(settings.congregationName) : "partner-cong";

  const activeHostPeers: ActiveHostPeer[] = [];
  for (let i = 0; i < peers.length; i += 1) {
    const peer = peers[i];
    if (!peer || peer.revokedAt || peer.role !== "host") continue;
    const baseUrl = (peer.baseUrl ?? "").trim();
    if (!baseUrl.startsWith("https://")) continue;
    activeHostPeers.push(peer);
  }

  for (let offset = 0; offset < activeHostPeers.length; offset += HOST_PULL_BATCH_SIZE) {
    const batch = activeHostPeers.slice(offset, offset + HOST_PULL_BATCH_SIZE);
    await Promise.allSettled(
      batch.map(async (peer) => {
        try {
          await pullChangesFromHost(db, peer, dataKey, localPeerId, decryptEnvelope);
        } catch {
          // Transient outage; next cron tick retries from the previous watermark.
        }
      }),
    );
  }
});

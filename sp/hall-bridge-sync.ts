import { cron } from "spacepress";
import { decryptEnvelope, readConfiguredKeys } from "./lib/crypto";
import { slugifyPeerId } from "./lib/hall-bridge";
import { pullChangesFromHost } from "./lib/hall-bridge-client";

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

  for (let i = 0; i < peers.length; i += 1) {
    const peer = peers[i];
    if (!peer || peer.revokedAt || peer.role !== "host") continue;
    const baseUrl = (peer.baseUrl ?? "").trim();
    if (!baseUrl.startsWith("https://")) continue;
    try {
      await pullChangesFromHost(db, peer, dataKey, localPeerId, decryptEnvelope);
    } catch {
      // Transient outage; next cron tick retries from the previous watermark.
    }
  }
});

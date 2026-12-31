import { job } from "spacepress";
import { decryptEnvelope, readConfiguredKeys } from "./lib/crypto";
import {
  serializeAssignmentRow,
  serializeCardRow,
  serializeDutyRow,
  slugifyPeerId,
  type BridgeAssignmentPayload,
  type BridgeCardPayload,
  type BridgeDutyPayload,
} from "./lib/hall-bridge";
import { pushBridgeChangesToPeers } from "./lib/hall-bridge-push";

const DUTY_KEY_QUERY_CHUNK_SIZE = 250;

export interface HallBridgePushInput {
  hallUid: string;
  dutyKey?: string;
  dutyKeys?: string[];
  bridgeCardId?: string;
  bridgeAssignmentId?: string;
}

export const hallBridgePushJob = job(
  { retries: 3 },
  async ({ db }, input: HallBridgePushInput) => {
    const keys = readConfiguredKeys();
    const dataKey = keys.dataKey;
    if (!dataKey || !keys.tokenKey || !keys.keysDistinct) {
      return;
    }

    const hallUid = (input.hallUid ?? "").trim();
    if (hallUid === "") {
      return;
    }

    const settingsRows = await db.workspace_settings.list({
      where: { singletonKey: "default" },
      limit: 1,
    });
    const settings = settingsRows[0];
    const localPeerId = settings ? slugifyPeerId(settings.congregationName) : "partner-cong";

    const hallDuties: BridgeDutyPayload[] = [];
    const maintenanceCards: BridgeCardPayload[] = [];
    const maintenanceAssignments: BridgeAssignmentPayload[] = [];

    const dutyKeysToFetch: string[] = [];
    const seenDutyKeys: Record<string, true> = {};

    const singleDutyKey = (input.dutyKey ?? "").trim();
    if (singleDutyKey !== "") {
      const seenKey = `d:${singleDutyKey}`;
      if (!Object.hasOwn(seenDutyKeys, seenKey)) {
        seenDutyKeys[seenKey] = true;
        dutyKeysToFetch.push(singleDutyKey);
      }
    }

    const inputDutyKeys = input.dutyKeys;
    if (inputDutyKeys) {
      for (let i = 0; i < inputDutyKeys.length; i += 1) {
        const rawKey = inputDutyKeys[i];
        if (!rawKey) continue;
        const trimmed = rawKey.trim();
        if (trimmed === "") continue;
        const seenKey = `d:${trimmed}`;
        if (!Object.hasOwn(seenDutyKeys, seenKey)) {
          seenDutyKeys[seenKey] = true;
          dutyKeysToFetch.push(trimmed);
        }
      }
    }

    for (let start = 0; start < dutyKeysToFetch.length; start += DUTY_KEY_QUERY_CHUNK_SIZE) {
      const end =
        start + DUTY_KEY_QUERY_CHUNK_SIZE < dutyKeysToFetch.length
          ? start + DUTY_KEY_QUERY_CHUNK_SIZE
          : dutyKeysToFetch.length;
      const chunk: string[] = [];
      for (let j = start; j < end; j += 1) {
        const key = dutyKeysToFetch[j];
        if (key !== undefined) {
          chunk.push(key);
        }
      }
      if (chunk.length === 0) continue;
      const rows = await db.hall_bridge_duties.list({
        where: { hallUid, dutyKey: { in: chunk } },
        limit: chunk.length,
      });
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        if (row && row.hallUid === hallUid) {
          hallDuties.push(serializeDutyRow(row));
        }
      }
    }

    const bridgeCardId = (input.bridgeCardId ?? "").trim();
    if (bridgeCardId !== "") {
      const rows = await db.hall_bridge_cards.list({
        where: { hallUid, bridgeCardId },
        limit: 1,
      });
      const row = rows[0];
      if (row && row.hallUid === hallUid) {
        maintenanceCards.push(serializeCardRow(row));
      }
    }

    const bridgeAssignmentId = (input.bridgeAssignmentId ?? "").trim();
    if (bridgeAssignmentId !== "") {
      const rows = await db.hall_bridge_assignments.list({
        where: { hallUid, bridgeAssignmentId },
        limit: 1,
      });
      const row = rows[0];
      if (row && row.hallUid === hallUid) {
        maintenanceAssignments.push(serializeAssignmentRow(row));
      }
    }

    if (
      hallDuties.length === 0 &&
      maintenanceCards.length === 0 &&
      maintenanceAssignments.length === 0
    ) {
      return;
    }

    await pushBridgeChangesToPeers(db, dataKey, localPeerId, decryptEnvelope, {
      hallUid,
      hallDuties,
      maintenanceCards,
      maintenanceAssignments,
      watermark: new Date().toISOString(),
    });
  },
);

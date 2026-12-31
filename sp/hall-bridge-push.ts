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

    const bridgeCardId = (input.bridgeCardId ?? "").trim();
    const bridgeAssignmentId = (input.bridgeAssignmentId ?? "").trim();
    if (dutyKeysToFetch.length === 0 && bridgeCardId === "" && bridgeAssignmentId === "") {
      return;
    }

    const loadDuties = async (): Promise<BridgeDutyPayload[]> => {
      const duties: BridgeDutyPayload[] = [];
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
            duties.push(serializeDutyRow(row));
          }
        }
      }
      return duties;
    };

    const loadCard = async (): Promise<BridgeCardPayload | null> => {
      if (bridgeCardId === "") return null;
      const rows = await db.hall_bridge_cards.list({
        where: { hallUid, bridgeCardId },
        limit: 1,
      });
      const row = rows[0];
      return row && row.hallUid === hallUid ? serializeCardRow(row) : null;
    };

    const loadAssignment = async (): Promise<BridgeAssignmentPayload | null> => {
      if (bridgeAssignmentId === "") return null;
      const rows = await db.hall_bridge_assignments.list({
        where: { hallUid, bridgeAssignmentId },
        limit: 1,
      });
      const row = rows[0];
      return row && row.hallUid === hallUid ? serializeAssignmentRow(row) : null;
    };

    const [settingsRows, hallDuties, cardPayload, assignmentPayload] = await Promise.all([
      db.workspace_settings.list({
        where: { singletonKey: "default" },
        limit: 1,
      }),
      loadDuties(),
      loadCard(),
      loadAssignment(),
    ]);

    const settings = settingsRows[0];
    const localPeerId = settings ? slugifyPeerId(settings.congregationName) : "partner-cong";

    const maintenanceCards: BridgeCardPayload[] = [];
    const maintenanceAssignments: BridgeAssignmentPayload[] = [];

    if (cardPayload) {
      maintenanceCards.push(cardPayload);
    }
    if (assignmentPayload) {
      maintenanceAssignments.push(assignmentPayload);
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

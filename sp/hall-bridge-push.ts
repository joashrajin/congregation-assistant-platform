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

export interface HallBridgePushInput {
  hallUid: string;
  dutyKey?: string;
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

    const dutyKey = (input.dutyKey ?? "").trim();
    if (dutyKey !== "") {
      const rows = await db.hall_bridge_duties.list({
        where: { hallUid, dutyKey },
        limit: 1,
      });
      const row = rows[0];
      if (row && row.hallUid === hallUid) {
        hallDuties.push(serializeDutyRow(row));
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

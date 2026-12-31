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

    const dutyKey = (input.dutyKey ?? "").trim();
    const bridgeCardId = (input.bridgeCardId ?? "").trim();
    const bridgeAssignmentId = (input.bridgeAssignmentId ?? "").trim();
    if (dutyKey === "" && bridgeCardId === "" && bridgeAssignmentId === "") {
      return;
    }

    const loadDuty = async (): Promise<BridgeDutyPayload | null> => {
      if (dutyKey === "") return null;
      const rows = await db.hall_bridge_duties.list({
        where: { dutyKey },
        limit: 1,
      });
      const row = rows[0];
      return row ? serializeDutyRow(row) : null;
    };

    const loadCard = async (): Promise<BridgeCardPayload | null> => {
      if (bridgeCardId === "") return null;
      const rows = await db.hall_bridge_cards.list({
        where: { bridgeCardId },
        limit: 1,
      });
      const row = rows[0];
      return row ? serializeCardRow(row) : null;
    };

    const loadAssignment = async (): Promise<BridgeAssignmentPayload | null> => {
      if (bridgeAssignmentId === "") return null;
      const rows = await db.hall_bridge_assignments.list({
        where: { bridgeAssignmentId },
        limit: 1,
      });
      const row = rows[0];
      return row ? serializeAssignmentRow(row) : null;
    };

    const [settingsRows, dutyPayload, cardPayload, assignmentPayload] = await Promise.all([
      db.workspace_settings.list({
        where: { singletonKey: "default" },
        limit: 1,
      }),
      loadDuty(),
      loadCard(),
      loadAssignment(),
    ]);

    const settings = settingsRows[0];
    const localPeerId = settings ? slugifyPeerId(settings.congregationName) : "partner-cong";

    const hallDuties: BridgeDutyPayload[] = [];
    const maintenanceCards: BridgeCardPayload[] = [];
    const maintenanceAssignments: BridgeAssignmentPayload[] = [];

    if (dutyPayload) {
      hallDuties.push(dutyPayload);
    }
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

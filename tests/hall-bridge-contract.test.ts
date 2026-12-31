import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface BridgePeer {
  peerId: string;
  name: string;
  role: "host" | "partner";
  platform: "wordpress" | "spacefast";
}

interface BridgeChecklistEntry {
  status: "done" | "na" | "";
  updatedAt: string;
}

interface BridgeDuty {
  weekStart: string;
  duty: "cleaning" | "gardening";
  holderPeerId: string;
  rowVersion: number;
  updatedAt: string;
}

interface BridgeMaintenanceCard {
  bridgeCardId: string;
  code: string;
  title: string;
  category: string;
  frequencyMonths: number;
  scheduledMonths: number[];
  isHighRisk: boolean;
  defaultHolderPeerId: string;
  reminders: string[];
  checklist: Array<{
    heading: string;
    items: Array<{ id: string; text: string }>;
    notes: string[];
  }>;
  active: boolean;
  sortOrder: number;
  rowVersion: number;
  updatedAt: string;
}

interface BridgeMaintenanceAssignment {
  bridgeAssignmentId: string;
  bridgeCardId: string;
  code: string;
  scheduledMonth: string;
  dueDate: string | null;
  holderPeerId: string;
  previousHolderPeerId: string | null;
  status: "assigned" | "in_progress" | "completed" | "recorded" | "cancelled";
  checklistState: Record<string, BridgeChecklistEntry>;
  completedDate: string | null;
  durationMinutes: number | null;
  volunteerCount: number | null;
  repairNotes: string;
  completedAt: string | null;
  recordedAt: string | null;
  rowVersion: number;
  updatedAt: string;
}

interface HallBridgeFixture {
  version: number;
  protocol: string;
  hall: {
    hallUid: string;
    name: string;
    hostPeerId: string;
    watermark: string;
  };
  peers: BridgePeer[];
  hallDuties: BridgeDuty[];
  maintenanceCards: BridgeMaintenanceCard[];
  maintenanceAssignments: BridgeMaintenanceAssignment[];
  syncPushExample: {
    hallUid: string;
    watermark: string;
    hallDuties: BridgeDuty[];
    maintenanceCards: BridgeMaintenanceCard[];
    maintenanceAssignments: BridgeMaintenanceAssignment[];
  };
  conflictResponseExample: {
    error: string;
    expectedVersion: number;
    currentVersion: number;
    current: {
      bridgeAssignmentId: string;
      holderPeerId: string;
      previousHolderPeerId: string | null;
      rowVersion: number;
    };
  };
}

const FORBIDDEN_PII_KEYS = new Set([
  "participantId",
  "participant_id",
  "mainAssigneeId",
  "main_assignee_id",
  "mainAssigneeName",
  "helperIds",
  "helper_ids_json",
  "helpers",
  "completedByParticipantId",
  "completed_by_participant_id",
  "instructionsNote",
  "instructions_note",
  "helperRequests",
  "requestedParticipantIds",
  "requestedById",
  "requestedByName",
  "groupId",
  "group_id",
  "groupLabel",
]);

function collectKeys(value: unknown, out: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectKeys(item, out);
    }
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      out.push(key);
      collectKeys(nested, out);
    }
  }
}

function signCanonicalRequest(
  secret: string,
  method: string,
  pathAndQuery: string,
  timestamp: string,
  nonce: string,
  rawBody: string,
): string {
  const bodyHash = createHash("sha256").update(rawBody, "utf8").digest("hex");
  const canonical = [
    "CLM-HALL-BRIDGE-V1",
    method.toUpperCase(),
    pathAndQuery,
    timestamp,
    nonce,
    bodyHash,
  ].join("\n");
  return createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
}

const fixture = JSON.parse(
  readFileSync(new URL("../contracts/fixtures/hall-bridge-v1.json", import.meta.url), "utf8"),
) as HallBridgeFixture;

describe("clm-hall-bridge/v1 contract fixture", () => {
  it("contains zero forbidden publisher/group PII keys", () => {
    const keys: string[] = [];
    collectKeys(fixture, keys);
    const leaked = keys.filter((key) => FORBIDDEN_PII_KEYS.has(key));
    expect(leaked).toEqual([]);
  });

  it("links duties, cards, and assignments strictly to declared peers", () => {
    const peerIds = new Set(fixture.peers.map((peer) => peer.peerId));
    expect(peerIds.has(fixture.hall.hostPeerId)).toBe(true);
    expect(fixture.protocol).toBe("clm-hall-bridge/v1");
    expect(fixture.version).toBe(1);

    for (const duty of fixture.hallDuties) {
      expect(peerIds.has(duty.holderPeerId)).toBe(true);
      expect(duty.weekStart).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(duty.rowVersion).toBeGreaterThanOrEqual(1);
    }

    const cardIds = new Set<string>();
    for (const card of fixture.maintenanceCards) {
      cardIds.add(card.bridgeCardId);
      expect(peerIds.has(card.defaultHolderPeerId)).toBe(true);
      expect(card.code).toMatch(/^TIC-/);
      expect(card.rowVersion).toBeGreaterThanOrEqual(1);
    }

    for (const assignment of fixture.maintenanceAssignments) {
      expect(cardIds.has(assignment.bridgeCardId)).toBe(true);
      expect(peerIds.has(assignment.holderPeerId)).toBe(true);
      if (assignment.previousHolderPeerId !== null) {
        expect(peerIds.has(assignment.previousHolderPeerId)).toBe(true);
      }
      expect(assignment.scheduledMonth).toMatch(/^\d{4}-\d{2}$/);
      expect(assignment.rowVersion).toBeGreaterThanOrEqual(1);
      for (const entry of Object.values(assignment.checklistState)) {
        expect(Object.keys(entry).sort()).toEqual(["status", "updatedAt"]);
      }
    }
  });

  it("models reassignment and optimistic-lock conflicts explicitly", () => {
    const reassigned = fixture.maintenanceAssignments.find(
      (assignment) => assignment.previousHolderPeerId !== null,
    );
    expect(reassigned).toBeDefined();
    expect(reassigned?.holderPeerId).toBe("lakeside-south");
    expect(reassigned?.previousHolderPeerId).toBe("riverside");

    expect(fixture.conflictResponseExample.error).toBe("bridge_version_conflict");
    expect(fixture.conflictResponseExample.currentVersion).toBeGreaterThan(
      fixture.conflictResponseExample.expectedVersion,
    );
  });

  it("produces deterministic CLM-HALL-BRIDGE-V1 HMAC-SHA256 signatures", () => {
    const rawBody = JSON.stringify(fixture.syncPushExample);
    const sig1 = signCanonicalRequest(
      "test-bridge-secret",
      "POST",
      "/clm-hall-bridge/v1/sync/push",
      "1766935800",
      "abc123nonce4567890",
      rawBody,
    );
    const sig2 = signCanonicalRequest(
      "test-bridge-secret",
      "post",
      "/clm-hall-bridge/v1/sync/push",
      "1766935800",
      "abc123nonce4567890",
      rawBody,
    );
    const tampered = signCanonicalRequest(
      "test-bridge-secret",
      "POST",
      "/clm-hall-bridge/v1/sync/push",
      "1766935800",
      "abc123nonce4567890",
      rawBody + " ",
    );

    expect(sig1).toMatch(/^[0-9a-f]{64}$/);
    expect(sig1).toBe(sig2);
    expect(tampered).not.toBe(sig1);
  });
});

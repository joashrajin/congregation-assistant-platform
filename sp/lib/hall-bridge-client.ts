import type { SystemDb } from "spacepress/server";
import {
  BRIDGE_SECRET_PURPOSE,
  buildBridgePathAndQuery,
  buildDutyKey,
  isValidAssignmentStatus,
  isValidBridgeDate,
  isValidBridgeId,
  isValidBridgeMonth,
  isValidPeerId,
  mergeChecklistStates,
  parseChecklistStateJson,
  sanitizeChecklistState,
  serializeAssignmentRow,
  serializeCardRow,
  serializeDutyRow,
  type BridgeAssignmentStatus,
  type BridgeChecklistState,
  type BridgeDutyKind,
} from "./hall-bridge";
export { slugifyPeerId } from "./hall-bridge";
import {
  buildSignedBridgeHeaders,
  extractBridgePath,
} from "./hall-bridge-push";
export {
  buildSignedBridgeHeaders,
  extractBridgePath,
  pushBridgeChangesToPeers,
} from "./hall-bridge-push";
import {
  isValidOutboundHttpsUrl,
  safeOutboundFetch,
  validateOutboundHttpsUrl,
} from "./outbound-http";

export interface BridgeSyncConflict {
  resource: "hallDuties" | "maintenanceCards" | "maintenanceAssignments";
  key: string;
  current: unknown;
}

export interface BridgeSyncActor {
  role: "host" | "partner";
  peerId: string;
}

export interface BridgeBatchForbiddenError {
  code: "clm_bridge_forbidden";
  message: string;
}

export interface BridgeBatchApplyResult {
  applied: number;
  skipped: number;
  conflicts: BridgeSyncConflict[];
  forbidden?: BridgeBatchForbiddenError;
}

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
    !isValidOutboundHttpsUrl(hostBaseUrl) ||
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
  const validated = validateOutboundHttpsUrl(trimmedUrl);
  if (!validated) {
    return null;
  }
  const hashIndex = trimmedUrl.indexOf("#");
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

  const origin = validated.origin;
  return {
    origin,
    endpointUrl: `${origin}/wp-json/clm-mobile/v1/hall-rota`,
    key: extractedKey,
  };
}

export const HALL_BRIDGE_QUERY_CHUNK_SIZE = 250;
export const HALL_BRIDGE_WRITE_CHUNK_SIZE = 25;

function bridgeMapKey(raw: string): string {
  return `k:${raw}`;
}

function chunkBridgeKeys(
  keys: string[],
  chunkSize: number = HALL_BRIDGE_QUERY_CHUNK_SIZE,
): string[][] {
  const size = chunkSize > 0 ? Math.floor(chunkSize) : HALL_BRIDGE_QUERY_CHUNK_SIZE;
  const chunks: string[][] = [];
  for (let i = 0; i < keys.length; i += size) {
    const chunk: string[] = [];
    const end = i + size < keys.length ? i + size : keys.length;
    for (let j = i; j < end; j += 1) {
      const key = keys[j];
      if (key !== undefined) {
        chunk.push(key);
      }
    }
    if (chunk.length > 0) {
      chunks.push(chunk);
    }
  }
  return chunks;
}

export async function runBridgeWriteWaves(
  tasks: (() => Promise<unknown>)[],
  chunkSize: number = HALL_BRIDGE_WRITE_CHUNK_SIZE,
): Promise<void> {
  const step = chunkSize > 0 ? Math.floor(chunkSize) : 1;
  for (let i = 0; i < tasks.length; i += step) {
    const end = i + step < tasks.length ? i + step : tasks.length;
    const batch: Promise<unknown>[] = [];
    for (let j = i; j < end; j += 1) {
      const task = tasks[j];
      if (task) {
        batch.push(task());
      }
    }
    if (batch.length > 0) {
      await Promise.all(batch);
    }
  }
}

interface NormalizedDutyInput {
  dutyKey: string;
  weekStart: string;
  duty: BridgeDutyKind;
  holderPeerId: string | null;
  rowVersion: number;
  updatedAt: string;
}

interface NormalizedCardInput {
  bridgeCardId: string;
  code: string;
  title: string;
  category: string;
  frequencyMonths: number;
  scheduledMonthsJson: string;
  isHighRisk: boolean;
  defaultHolderPeerId: string;
  remindersJson: string;
  checklistJson: string;
  active: boolean;
  sortOrder: number;
  rowVersion: number;
  updatedAt: string;
}

interface NormalizedAssignmentInput {
  bridgeAssignmentId: string;
  bridgeCardId: string;
  code: string;
  scheduledMonth: string;
  dueDate: string | null;
  holderPeerId: string;
  previousHolderPeerId: string | null;
  status: BridgeAssignmentStatus;
  incomingState: BridgeChecklistState;
  completedDate: string | null;
  durationMinutes: number | null;
  volunteerCount: number | null;
  repairNotes: string;
  completedAt: string | null;
  recordedAt: string | null;
  rowVersion: number;
  updatedAt: string;
}

interface DutyMemoryState {
  id: number | null;
  hallUid: string;
  dutyKey: string;
  weekStart: string;
  duty: BridgeDutyKind;
  holderPeerId: string;
  rowVersion: number;
  updatedAtIso: string;
}

interface CardMemoryState {
  id: number | null;
  hallUid: string;
  bridgeCardId: string;
  code: string;
  title: string;
  category: string;
  frequencyMonths: number;
  scheduledMonthsJson: string;
  isHighRisk: boolean;
  defaultHolderPeerId: string;
  remindersJson: string;
  checklistJson: string;
  active: boolean;
  sortOrder: number;
  rowVersion: number;
  updatedAtIso: string;
}

interface AssignmentMemoryState {
  id: number | null;
  hallUid: string;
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

export async function applyBridgeBatchToDb(
  db: SystemDb,
  hallUid: string,
  payload: {
    hallDuties?: unknown[];
    maintenanceCards?: unknown[];
    maintenanceAssignments?: unknown[];
  },
  options?: { trackConflicts?: boolean; actor?: BridgeSyncActor },
): Promise<BridgeBatchApplyResult> {
  const trackConflicts = options?.trackConflicts === true;
  const actor = options?.actor ?? null;
  const dutiesInput: unknown[] = Array.isArray(payload.hallDuties)
    ? (payload.hallDuties as unknown[])
    : [];
  const cardsInput: unknown[] = Array.isArray(payload.maintenanceCards)
    ? (payload.maintenanceCards as unknown[])
    : [];
  const assignmentsInput: unknown[] = Array.isArray(payload.maintenanceAssignments)
    ? (payload.maintenanceAssignments as unknown[])
    : [];

  if (actor && actor.role !== "host" && (dutiesInput.length > 0 || cardsInput.length > 0)) {
    return {
      applied: 0,
      skipped: 0,
      conflicts: [],
      forbidden: {
        code: "clm_bridge_forbidden",
        message: "Only the hall host can modify shared duties or maintenance cards.",
      },
    };
  }

  let applied = 0;
  let skipped = 0;
  const conflicts: BridgeSyncConflict[] = [];

  // Phase 1: Validate and normalize all incoming items before issuing any DB queries.
  const validDuties: NormalizedDutyInput[] = [];
  const seenDutyKeys: Record<string, true> = {};
  const uniqueDutyKeys: string[] = [];

  for (let i = 0; i < dutiesInput.length; i += 1) {
    const raw = dutiesInput[i];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      skipped += 1;
      continue;
    }
    const item = raw as Record<string, unknown>;
    const weekStart = typeof item.weekStart === "string" ? item.weekStart.trim() : "";
    const dutyRaw = typeof item.duty === "string" ? item.duty.trim() : "";
    const rawHolderPeerId = item.holderPeerId;
    let holderPeerId: string | null = null;
    let isValidHolder = false;
    if (rawHolderPeerId === null) {
      holderPeerId = null;
      isValidHolder = true;
    } else if (typeof rawHolderPeerId === "string") {
      const trimmedHolder = rawHolderPeerId.trim();
      if (isValidPeerId(trimmedHolder)) {
        holderPeerId = trimmedHolder;
        isValidHolder = true;
      }
    }
    const rowVersion =
      typeof item.rowVersion === "number" ? Math.floor(item.rowVersion) : trackConflicts ? 0 : 1;
    const updatedAtRaw = typeof item.updatedAt === "string" ? item.updatedAt.trim() : "";
    const updatedAt =
      updatedAtRaw !== "" ? updatedAtRaw : trackConflicts ? "" : new Date().toISOString();

    if (
      !isValidBridgeDate(weekStart) ||
      (dutyRaw !== "cleaning" && dutyRaw !== "gardening") ||
      !isValidHolder ||
      rowVersion < 1 ||
      updatedAt === ""
    ) {
      skipped += 1;
      continue;
    }
    const duty: BridgeDutyKind = dutyRaw === "gardening" ? "gardening" : "cleaning";
    const dutyKey = buildDutyKey(weekStart, duty);
    validDuties.push({
      dutyKey,
      weekStart,
      duty,
      holderPeerId,
      rowVersion,
      updatedAt,
    });
    const mapKey = bridgeMapKey(dutyKey);
    if (!Object.hasOwn(seenDutyKeys, mapKey)) {
      seenDutyKeys[mapKey] = true;
      uniqueDutyKeys.push(dutyKey);
    }
  }

  const validCards: NormalizedCardInput[] = [];
  const seenCardKeys: Record<string, true> = {};
  const uniqueCardKeys: string[] = [];

  for (let i = 0; i < cardsInput.length; i += 1) {
    const raw = cardsInput[i];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      skipped += 1;
      continue;
    }
    const item = raw as Record<string, unknown>;
    const bridgeCardId = typeof item.bridgeCardId === "string" ? item.bridgeCardId.trim() : "";
    const code = typeof item.code === "string" ? item.code.trim() : "";
    const title = typeof item.title === "string" ? item.title.trim() : "";
    const category =
      typeof item.category === "string" && item.category.trim() !== ""
        ? item.category.trim()
        : "general";
    const frequencyMonths =
      typeof item.frequencyMonths === "number" && item.frequencyMonths >= 1
        ? Math.floor(item.frequencyMonths)
        : 12;
    const scheduledMonths: unknown[] = Array.isArray(item.scheduledMonths)
      ? (item.scheduledMonths as unknown[])
      : [];
    const isHighRisk = item.isHighRisk === true;
    const defaultHolderPeerId =
      typeof item.defaultHolderPeerId === "string" ? item.defaultHolderPeerId.trim() : "";
    const reminders: unknown[] = Array.isArray(item.reminders)
      ? (item.reminders as unknown[])
      : [];
    const checklist: unknown[] = Array.isArray(item.checklist)
      ? (item.checklist as unknown[])
      : [];
    const active = item.active !== false;
    const sortOrder = typeof item.sortOrder === "number" ? Math.floor(item.sortOrder) : 0;
    const rowVersion =
      typeof item.rowVersion === "number" ? Math.floor(item.rowVersion) : trackConflicts ? 0 : 1;
    const updatedAtRaw = typeof item.updatedAt === "string" ? item.updatedAt.trim() : "";
    const updatedAt =
      updatedAtRaw !== "" ? updatedAtRaw : trackConflicts ? "" : new Date().toISOString();

    if (
      !isValidBridgeId(bridgeCardId) ||
      code === "" ||
      title === "" ||
      !isValidPeerId(defaultHolderPeerId) ||
      rowVersion < 1 ||
      updatedAt === ""
    ) {
      skipped += 1;
      continue;
    }

    validCards.push({
      bridgeCardId,
      code,
      title,
      category,
      frequencyMonths,
      scheduledMonthsJson: JSON.stringify(scheduledMonths),
      isHighRisk,
      defaultHolderPeerId,
      remindersJson: JSON.stringify(reminders),
      checklistJson: JSON.stringify(checklist),
      active,
      sortOrder,
      rowVersion,
      updatedAt,
    });
    const mapKey = bridgeMapKey(bridgeCardId);
    if (!Object.hasOwn(seenCardKeys, mapKey)) {
      seenCardKeys[mapKey] = true;
      uniqueCardKeys.push(bridgeCardId);
    }
  }

  const validAssignments: NormalizedAssignmentInput[] = [];
  const seenAssignmentKeys: Record<string, true> = {};
  const uniqueAssignmentKeys: string[] = [];

  for (let i = 0; i < assignmentsInput.length; i += 1) {
    const raw = assignmentsInput[i];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      skipped += 1;
      continue;
    }
    const item = raw as Record<string, unknown>;
    const bridgeAssignmentId =
      typeof item.bridgeAssignmentId === "string" ? item.bridgeAssignmentId.trim() : "";
    const bridgeCardId = typeof item.bridgeCardId === "string" ? item.bridgeCardId.trim() : "";
    const code = typeof item.code === "string" ? item.code.trim() : "";
    const scheduledMonth =
      typeof item.scheduledMonth === "string" ? item.scheduledMonth.trim() : "";
    const rawDueDate = typeof item.dueDate === "string" ? item.dueDate.trim() : "";
    const dueDate = rawDueDate !== "" && isValidBridgeDate(rawDueDate) ? rawDueDate : null;
    const holderPeerId = typeof item.holderPeerId === "string" ? item.holderPeerId.trim() : "";
    const rawPrevHolder =
      typeof item.previousHolderPeerId === "string" ? item.previousHolderPeerId.trim() : "";
    const previousHolderPeerId =
      rawPrevHolder !== "" && isValidPeerId(rawPrevHolder) ? rawPrevHolder : null;
    const statusRaw = typeof item.status === "string" ? item.status.trim() : "";
    const incomingState = sanitizeChecklistState(item.checklistState);
    const rawCompletedDate = typeof item.completedDate === "string" ? item.completedDate.trim() : "";
    const completedDate =
      rawCompletedDate !== "" && isValidBridgeDate(rawCompletedDate) ? rawCompletedDate : null;
    const durationMinutes =
      typeof item.durationMinutes === "number" && item.durationMinutes >= 0
        ? Math.floor(item.durationMinutes)
        : null;
    const volunteerCount =
      typeof item.volunteerCount === "number" && item.volunteerCount >= 0
        ? Math.floor(item.volunteerCount)
        : null;
    const repairNotes =
      typeof item.repairNotes === "string" ? item.repairNotes.slice(0, 4000) : "";
    const rawCompletedAt = typeof item.completedAt === "string" ? item.completedAt.trim() : "";
    const completedAt = rawCompletedAt !== "" ? rawCompletedAt : null;
    const rawRecordedAt = typeof item.recordedAt === "string" ? item.recordedAt.trim() : "";
    const recordedAt = rawRecordedAt !== "" ? rawRecordedAt : null;
    const rowVersion =
      typeof item.rowVersion === "number" ? Math.floor(item.rowVersion) : (trackConflicts ? 0 : 1);
    const updatedAtRaw = typeof item.updatedAt === "string" ? item.updatedAt.trim() : "";
    const updatedAt =
      updatedAtRaw !== "" ? updatedAtRaw : trackConflicts ? "" : new Date().toISOString();

    if (
      !isValidBridgeId(bridgeAssignmentId) ||
      !isValidBridgeId(bridgeCardId) ||
      code === "" ||
      !isValidBridgeMonth(scheduledMonth) ||
      !isValidPeerId(holderPeerId) ||
      !isValidAssignmentStatus(statusRaw) ||
      rowVersion < 1 ||
      updatedAt === ""
    ) {
      skipped += 1;
      continue;
    }

    const assignmentStatus: BridgeAssignmentStatus =
      statusRaw === "in_progress"
        ? "in_progress"
        : statusRaw === "completed"
          ? "completed"
          : statusRaw === "recorded"
            ? "recorded"
            : statusRaw === "cancelled"
              ? "cancelled"
              : "assigned";

    validAssignments.push({
      bridgeAssignmentId,
      bridgeCardId,
      code,
      scheduledMonth,
      dueDate,
      holderPeerId,
      previousHolderPeerId,
      status: assignmentStatus,
      incomingState,
      completedDate,
      durationMinutes,
      volunteerCount,
      repairNotes,
      completedAt,
      recordedAt,
      rowVersion,
      updatedAt,
    });
    const mapKey = bridgeMapKey(bridgeAssignmentId);
    if (!Object.hasOwn(seenAssignmentKeys, mapKey)) {
      seenAssignmentKeys[mapKey] = true;
      uniqueAssignmentKeys.push(bridgeAssignmentId);
    }
  }

  if (
    uniqueDutyKeys.length === 0 &&
    uniqueCardKeys.length === 0 &&
    uniqueAssignmentKeys.length === 0
  ) {
    return { applied, skipped, conflicts };
  }

  // Phase 2: Pre-fetch existing rows across all three tables in one parallel read wave.
  const dutyChunks = chunkBridgeKeys(uniqueDutyKeys, HALL_BRIDGE_QUERY_CHUNK_SIZE);
  const cardChunks = chunkBridgeKeys(uniqueCardKeys, HALL_BRIDGE_QUERY_CHUNK_SIZE);
  const assignmentChunks = chunkBridgeKeys(uniqueAssignmentKeys, HALL_BRIDGE_QUERY_CHUNK_SIZE);

  const dutyQueries = dutyChunks.map((chunk) =>
    actor
      ? db.hall_bridge_duties.list({
          where: { dutyKey: { in: chunk } },
          limit: chunk.length * 4,
        })
      : db.hall_bridge_duties.list({
          where: { hallUid, dutyKey: { in: chunk } },
          limit: chunk.length,
        }),
  );

  const cardQueries = cardChunks.map((chunk) =>
    actor
      ? db.hall_bridge_cards.list({
          where: { bridgeCardId: { in: chunk } },
          limit: chunk.length,
        })
      : db.hall_bridge_cards.list({
          where: { hallUid, bridgeCardId: { in: chunk } },
          limit: chunk.length,
        }),
  );

  const assignmentQueries = assignmentChunks.map((chunk) =>
    actor
      ? db.hall_bridge_assignments.list({
          where: { bridgeAssignmentId: { in: chunk } },
          limit: chunk.length,
        })
      : db.hall_bridge_assignments.list({
          where: { hallUid, bridgeAssignmentId: { in: chunk } },
          limit: chunk.length,
        }),
  );

  const [dutyChunkResults, cardChunkResults, assignmentChunkResults] = await Promise.all([
    Promise.all(dutyQueries),
    Promise.all(cardQueries),
    Promise.all(assignmentQueries),
  ]);

  const dutyStateByKey: Record<string, DutyMemoryState> = {};
  const otherHallDutyKeys: Record<string, true> = {};
  for (let i = 0; i < dutyChunkResults.length; i += 1) {
    const rows = dutyChunkResults[i];
    if (!rows) continue;
    for (let j = 0; j < rows.length; j += 1) {
      const row = rows[j];
      if (!row) continue;
      const mapKey = bridgeMapKey(row.dutyKey);
      if (actor && row.hallUid !== hallUid) {
        otherHallDutyKeys[mapKey] = true;
        continue;
      }
      if (!Object.hasOwn(dutyStateByKey, mapKey)) {
        dutyStateByKey[mapKey] = {
          id: row.id,
          hallUid: row.hallUid,
          dutyKey: row.dutyKey,
          weekStart: row.weekStart,
          duty: row.duty,
          holderPeerId: row.holderPeerId,
          rowVersion: row.rowVersion,
          updatedAtIso: row.updatedAtIso,
        };
      }
    }
  }

  const cardStateByKey: Record<string, CardMemoryState> = {};
  const otherHallCardKeys: Record<string, true> = {};
  for (let i = 0; i < cardChunkResults.length; i += 1) {
    const rows = cardChunkResults[i];
    if (!rows) continue;
    for (let j = 0; j < rows.length; j += 1) {
      const row = rows[j];
      if (!row) continue;
      const mapKey = bridgeMapKey(row.bridgeCardId);
      if (actor && row.hallUid !== hallUid) {
        otherHallCardKeys[mapKey] = true;
        continue;
      }
      if (!Object.hasOwn(cardStateByKey, mapKey)) {
        cardStateByKey[mapKey] = {
          id: row.id,
          hallUid: row.hallUid,
          bridgeCardId: row.bridgeCardId,
          code: row.code,
          title: row.title,
          category: row.category,
          frequencyMonths: row.frequencyMonths,
          scheduledMonthsJson: row.scheduledMonthsJson,
          isHighRisk: row.isHighRisk,
          defaultHolderPeerId: row.defaultHolderPeerId,
          remindersJson: row.remindersJson,
          checklistJson: row.checklistJson,
          active: row.active,
          sortOrder: row.sortOrder,
          rowVersion: row.rowVersion,
          updatedAtIso: row.updatedAtIso,
        };
      }
    }
  }

  const assignmentStateByKey: Record<string, AssignmentMemoryState> = {};
  const otherHallAssignmentKeys: Record<string, true> = {};
  for (let i = 0; i < assignmentChunkResults.length; i += 1) {
    const rows = assignmentChunkResults[i];
    if (!rows) continue;
    for (let j = 0; j < rows.length; j += 1) {
      const row = rows[j];
      if (!row) continue;
      const mapKey = bridgeMapKey(row.bridgeAssignmentId);
      if (actor && row.hallUid !== hallUid) {
        otherHallAssignmentKeys[mapKey] = true;
        continue;
      }
      if (!Object.hasOwn(assignmentStateByKey, mapKey)) {
        assignmentStateByKey[mapKey] = {
          id: row.id,
          hallUid: row.hallUid,
          bridgeAssignmentId: row.bridgeAssignmentId,
          bridgeCardId: row.bridgeCardId,
          code: row.code,
          scheduledMonth: row.scheduledMonth,
          dueDate: row.dueDate ?? null,
          holderPeerId: row.holderPeerId,
          previousHolderPeerId: row.previousHolderPeerId ?? null,
          status: row.status,
          checklistStateJson: row.checklistStateJson,
          completedDate: row.completedDate ?? null,
          durationMinutes: row.durationMinutes ?? null,
          volunteerCount: row.volunteerCount ?? null,
          repairNotes: row.repairNotes,
          completedAtIso: row.completedAtIso ?? null,
          recordedAtIso: row.recordedAtIso ?? null,
          rowVersion: row.rowVersion,
          updatedAtIso: row.updatedAtIso,
        };
      }
    }
  }

  if (actor) {
    for (let i = 0; i < validDuties.length; i += 1) {
      const item = validDuties[i];
      if (!item) continue;
      const mapKey = bridgeMapKey(item.dutyKey);
      if (!Object.hasOwn(dutyStateByKey, mapKey) && Object.hasOwn(otherHallDutyKeys, mapKey)) {
        return {
          applied: 0,
          skipped: 0,
          conflicts: [],
          forbidden: {
            code: "clm_bridge_forbidden",
            message: "Cannot modify a duty belonging to another hall.",
          },
        };
      }
    }

    for (let i = 0; i < validCards.length; i += 1) {
      const item = validCards[i];
      if (!item) continue;
      const mapKey = bridgeMapKey(item.bridgeCardId);
      if (!Object.hasOwn(cardStateByKey, mapKey) && Object.hasOwn(otherHallCardKeys, mapKey)) {
        return {
          applied: 0,
          skipped: 0,
          conflicts: [],
          forbidden: {
            code: "clm_bridge_forbidden",
            message: "Cannot modify a maintenance card belonging to another hall.",
          },
        };
      }
    }

    for (let i = 0; i < validAssignments.length; i += 1) {
      const item = validAssignments[i];
      if (!item) continue;
      const mapKey = bridgeMapKey(item.bridgeAssignmentId);
      const existing = Object.hasOwn(assignmentStateByKey, mapKey)
        ? assignmentStateByKey[mapKey]
        : undefined;
      if (!existing && Object.hasOwn(otherHallAssignmentKeys, mapKey)) {
        return {
          applied: 0,
          skipped: 0,
          conflicts: [],
          forbidden: {
            code: "clm_bridge_forbidden",
            message: "Cannot modify a maintenance assignment belonging to another hall.",
          },
        };
      }

      if (actor.role === "partner") {
        if (!existing) {
          return {
            applied: 0,
            skipped: 0,
            conflicts: [],
            forbidden: {
              code: "clm_bridge_forbidden",
              message: "Partner peers cannot create maintenance assignments.",
            },
          };
        }
        if (existing.holderPeerId !== actor.peerId) {
          return {
            applied: 0,
            skipped: 0,
            conflicts: [],
            forbidden: {
              code: "clm_bridge_forbidden",
              message: "Partner peers can only update assignments they currently hold.",
            },
          };
        }
        const existingDueDate = existing.dueDate ?? null;
        const existingPrevHolder = existing.previousHolderPeerId ?? null;
        const existingRecordedAt = existing.recordedAtIso ?? null;
        if (
          item.bridgeCardId !== existing.bridgeCardId ||
          item.code !== existing.code ||
          item.scheduledMonth !== existing.scheduledMonth ||
          item.dueDate !== existingDueDate ||
          item.holderPeerId !== existing.holderPeerId ||
          item.previousHolderPeerId !== existingPrevHolder ||
          item.recordedAt !== existingRecordedAt
        ) {
          return {
            applied: 0,
            skipped: 0,
            conflicts: [],
            forbidden: {
              code: "clm_bridge_forbidden",
              message: "Partner peers cannot modify host-controlled assignment fields.",
            },
          };
        }
        if (item.rowVersion === existing.rowVersion) {
          if (item.status !== existing.status) {
            return {
              applied: 0,
              skipped: 0,
              conflicts: [],
              forbidden: {
                code: "clm_bridge_forbidden",
                message:
                  "Partner peers cannot change assignment status without incrementing rowVersion.",
              },
            };
          }
          continue;
        }
        if (item.status !== "in_progress" && item.status !== "completed") {
          return {
            applied: 0,
            skipped: 0,
            conflicts: [],
            forbidden: {
              code: "clm_bridge_forbidden",
              message:
                "Partner peers may only transition assignments to in_progress or completed.",
            },
          };
        }
        if (item.rowVersion > existing.rowVersion) {
          if (existing.status !== "assigned" && existing.status !== "in_progress") {
            return {
              applied: 0,
              skipped: 0,
              conflicts: [],
              forbidden: {
                code: "clm_bridge_forbidden",
                message: "Partner peers can only update open assignments.",
              },
            };
          }
          if (item.rowVersion !== existing.rowVersion + 1) {
            return {
              applied: 0,
              skipped: 0,
              conflicts: [],
              forbidden: {
                code: "clm_bridge_forbidden",
                message: "Partner assignment updates must increment rowVersion by exactly 1.",
              },
            };
          }
        }
      }
    }
  }

  // Phase 3: Evaluate version rules, conflicts, merges, and coalesce writes per unique key.
  const plannedDutyOrder: string[] = [];
  const plannedDutyWriteAdded: Record<string, true> = {};
  const plannedDutyWrites: Record<string, DutyMemoryState> = {};
  const plannedDutyDeleteOrder: string[] = [];
  const plannedDutyDeleteAdded: Record<string, true> = {};
  const plannedDutyDeletes: Record<string, number> = {};

  for (let i = 0; i < validDuties.length; i += 1) {
    const item = validDuties[i];
    if (!item) continue;
    const mapKey = bridgeMapKey(item.dutyKey);
    const existing = Object.hasOwn(dutyStateByKey, mapKey) ? dutyStateByKey[mapKey] : undefined;
    const incomingHolder = item.holderPeerId;

    if (incomingHolder === null) {
      if (!existing) {
        skipped += 1;
        continue;
      }
      if (existing.hallUid !== hallUid) {
        skipped += 1;
        continue;
      }
      if (trackConflicts) {
        if (item.rowVersion === existing.rowVersion) {
          skipped += 1;
          continue;
        }
        if (item.rowVersion < existing.rowVersion) {
          conflicts.push({
            resource: "hallDuties",
            key: item.dutyKey,
            current: serializeDutyRow(existing),
          });
          continue;
        }
      } else if (item.rowVersion < existing.rowVersion) {
        skipped += 1;
        continue;
      }
      if (Object.hasOwn(plannedDutyWrites, mapKey)) {
        delete plannedDutyWrites[mapKey];
      }
      if (existing.id !== null) {
        if (!Object.hasOwn(plannedDutyDeleteAdded, mapKey)) {
          plannedDutyDeleteAdded[mapKey] = true;
          plannedDutyDeleteOrder.push(mapKey);
        }
        plannedDutyDeletes[mapKey] = existing.id;
      }
      delete dutyStateByKey[mapKey];
      applied += 1;
      continue;
    }

    if (existing) {
      if (existing.hallUid !== hallUid) {
        skipped += 1;
        continue;
      }
      if (trackConflicts) {
        if (item.rowVersion === existing.rowVersion) {
          skipped += 1;
          continue;
        }
        if (item.rowVersion < existing.rowVersion) {
          conflicts.push({
            resource: "hallDuties",
            key: item.dutyKey,
            current: serializeDutyRow(existing),
          });
          continue;
        }
      } else {
        if (item.rowVersion < existing.rowVersion) {
          skipped += 1;
          continue;
        }
        if (
          item.rowVersion === existing.rowVersion &&
          existing.holderPeerId === incomingHolder &&
          existing.updatedAtIso >= item.updatedAt
        ) {
          skipped += 1;
          continue;
        }
      }
      if (Object.hasOwn(plannedDutyDeletes, mapKey)) {
        delete plannedDutyDeletes[mapKey];
      }
      const nextState: DutyMemoryState = {
        id: existing.id,
        hallUid: existing.hallUid,
        dutyKey: item.dutyKey,
        weekStart: item.weekStart,
        duty: item.duty,
        holderPeerId: incomingHolder,
        rowVersion: item.rowVersion,
        updatedAtIso: item.updatedAt,
      };
      dutyStateByKey[mapKey] = nextState;
      if (!Object.hasOwn(plannedDutyWriteAdded, mapKey)) {
        plannedDutyWriteAdded[mapKey] = true;
        plannedDutyOrder.push(mapKey);
      }
      plannedDutyWrites[mapKey] = nextState;
    } else {
      let restoredId: number | null = null;
      if (Object.hasOwn(plannedDutyDeletes, mapKey)) {
        const deletedId = plannedDutyDeletes[mapKey];
        if (typeof deletedId === "number") {
          restoredId = deletedId;
        }
        delete plannedDutyDeletes[mapKey];
      }
      const nextState: DutyMemoryState = {
        id: restoredId,
        hallUid,
        dutyKey: item.dutyKey,
        weekStart: item.weekStart,
        duty: item.duty,
        holderPeerId: incomingHolder,
        rowVersion: item.rowVersion,
        updatedAtIso: item.updatedAt,
      };
      dutyStateByKey[mapKey] = nextState;
      if (!Object.hasOwn(plannedDutyWriteAdded, mapKey)) {
        plannedDutyWriteAdded[mapKey] = true;
        plannedDutyOrder.push(mapKey);
      }
      plannedDutyWrites[mapKey] = nextState;
    }
    applied += 1;
  }

  const plannedCardOrder: string[] = [];
  const plannedCardWrites: Record<string, CardMemoryState> = {};

  for (let i = 0; i < validCards.length; i += 1) {
    const item = validCards[i];
    if (!item) continue;
    const mapKey = bridgeMapKey(item.bridgeCardId);
    const existing = Object.hasOwn(cardStateByKey, mapKey) ? cardStateByKey[mapKey] : undefined;
    if (existing) {
      if (existing.hallUid !== hallUid) {
        skipped += 1;
        continue;
      }
      if (trackConflicts) {
        if (item.rowVersion === existing.rowVersion) {
          skipped += 1;
          continue;
        }
        if (item.rowVersion < existing.rowVersion) {
          conflicts.push({
            resource: "maintenanceCards",
            key: item.bridgeCardId,
            current: serializeCardRow(existing),
          });
          continue;
        }
      } else if (item.rowVersion <= existing.rowVersion) {
        skipped += 1;
        continue;
      }
      const nextState: CardMemoryState = {
        id: existing.id,
        hallUid: existing.hallUid,
        bridgeCardId: item.bridgeCardId,
        code: item.code,
        title: item.title,
        category: item.category,
        frequencyMonths: item.frequencyMonths,
        scheduledMonthsJson: item.scheduledMonthsJson,
        isHighRisk: item.isHighRisk,
        defaultHolderPeerId: item.defaultHolderPeerId,
        remindersJson: item.remindersJson,
        checklistJson: item.checklistJson,
        active: item.active,
        sortOrder: item.sortOrder,
        rowVersion: item.rowVersion,
        updatedAtIso: item.updatedAt,
      };
      cardStateByKey[mapKey] = nextState;
      if (!Object.hasOwn(plannedCardWrites, mapKey)) {
        plannedCardOrder.push(mapKey);
      }
      plannedCardWrites[mapKey] = nextState;
    } else {
      const nextState: CardMemoryState = {
        id: null,
        hallUid,
        bridgeCardId: item.bridgeCardId,
        code: item.code,
        title: item.title,
        category: item.category,
        frequencyMonths: item.frequencyMonths,
        scheduledMonthsJson: item.scheduledMonthsJson,
        isHighRisk: item.isHighRisk,
        defaultHolderPeerId: item.defaultHolderPeerId,
        remindersJson: item.remindersJson,
        checklistJson: item.checklistJson,
        active: item.active,
        sortOrder: item.sortOrder,
        rowVersion: item.rowVersion,
        updatedAtIso: item.updatedAt,
      };
      cardStateByKey[mapKey] = nextState;
      if (!Object.hasOwn(plannedCardWrites, mapKey)) {
        plannedCardOrder.push(mapKey);
      }
      plannedCardWrites[mapKey] = nextState;
    }
    applied += 1;
  }

  const plannedAssignmentOrder: string[] = [];
  const plannedAssignmentWrites: Record<string, AssignmentMemoryState> = {};

  for (let i = 0; i < validAssignments.length; i += 1) {
    const item = validAssignments[i];
    if (!item) continue;
    const mapKey = bridgeMapKey(item.bridgeAssignmentId);
    const existing = Object.hasOwn(assignmentStateByKey, mapKey)
      ? assignmentStateByKey[mapKey]
      : undefined;
    if (existing) {
      if (existing.hallUid !== hallUid) {
        skipped += 1;
        continue;
      }
      if (trackConflicts) {
        if (item.rowVersion === existing.rowVersion) {
          skipped += 1;
          continue;
        }
        if (item.rowVersion < existing.rowVersion) {
          conflicts.push({
            resource: "maintenanceAssignments",
            key: item.bridgeAssignmentId,
            current: serializeAssignmentRow(existing),
          });
          continue;
        }
      } else if (item.rowVersion <= existing.rowVersion) {
        skipped += 1;
        continue;
      }
      const mergedState = mergeChecklistStates(
        parseChecklistStateJson(existing.checklistStateJson),
        item.incomingState,
      );
      const isPartnerActor = actor !== null && actor.role === "partner";
      const nextRowVersion = isPartnerActor ? existing.rowVersion + 1 : item.rowVersion;
      const resolvedPreviousHolderPeerId = isPartnerActor
        ? (existing.previousHolderPeerId ?? null)
        : (item.previousHolderPeerId ??
          (existing.holderPeerId !== item.holderPeerId
            ? existing.holderPeerId
            : existing.previousHolderPeerId));
      const nextState: AssignmentMemoryState = {
        id: existing.id,
        hallUid: existing.hallUid,
        bridgeAssignmentId: item.bridgeAssignmentId,
        bridgeCardId: isPartnerActor ? existing.bridgeCardId : item.bridgeCardId,
        code: isPartnerActor ? existing.code : item.code,
        scheduledMonth: isPartnerActor ? existing.scheduledMonth : item.scheduledMonth,
        dueDate: isPartnerActor ? (existing.dueDate ?? null) : item.dueDate,
        holderPeerId: isPartnerActor ? existing.holderPeerId : item.holderPeerId,
        previousHolderPeerId: resolvedPreviousHolderPeerId,
        status: item.status,
        checklistStateJson: JSON.stringify(mergedState),
        completedDate: item.completedDate,
        durationMinutes: item.durationMinutes,
        volunteerCount: item.volunteerCount,
        repairNotes: item.repairNotes,
        completedAtIso: item.completedAt,
        recordedAtIso: isPartnerActor ? (existing.recordedAtIso ?? null) : item.recordedAt,
        rowVersion: nextRowVersion,
        updatedAtIso: item.updatedAt,
      };
      assignmentStateByKey[mapKey] = nextState;
      if (!Object.hasOwn(plannedAssignmentWrites, mapKey)) {
        plannedAssignmentOrder.push(mapKey);
      }
      plannedAssignmentWrites[mapKey] = nextState;
    } else {
      const nextState: AssignmentMemoryState = {
        id: null,
        hallUid,
        bridgeAssignmentId: item.bridgeAssignmentId,
        bridgeCardId: item.bridgeCardId,
        code: item.code,
        scheduledMonth: item.scheduledMonth,
        dueDate: item.dueDate,
        holderPeerId: item.holderPeerId,
        previousHolderPeerId: item.previousHolderPeerId,
        status: item.status,
        checklistStateJson: JSON.stringify(item.incomingState),
        completedDate: item.completedDate,
        durationMinutes: item.durationMinutes,
        volunteerCount: item.volunteerCount,
        repairNotes: item.repairNotes,
        completedAtIso: item.completedAt,
        recordedAtIso: item.recordedAt,
        rowVersion: item.rowVersion,
        updatedAtIso: item.updatedAt,
      };
      assignmentStateByKey[mapKey] = nextState;
      if (!Object.hasOwn(plannedAssignmentWrites, mapKey)) {
        plannedAssignmentOrder.push(mapKey);
      }
      plannedAssignmentWrites[mapKey] = nextState;
    }
    applied += 1;
  }

  // Phase 4: Execute all coalesced create/update/purge operations in bounded parallel write waves.
  const writeTasks: (() => Promise<unknown>)[] = [];

  for (let i = 0; i < plannedDutyOrder.length; i += 1) {
    const mapKey = plannedDutyOrder[i];
    if (!mapKey || !Object.hasOwn(plannedDutyWrites, mapKey)) continue;
    const write = plannedDutyWrites[mapKey];
    if (!write) continue;
    const existingId = write.id;
    if (existingId !== null) {
      writeTasks.push(() =>
        db.hall_bridge_duties.update(existingId, {
          holderPeerId: write.holderPeerId,
          rowVersion: write.rowVersion,
          updatedAtIso: write.updatedAtIso,
        }),
      );
    } else {
      writeTasks.push(() =>
        db.hall_bridge_duties.create({
          dutyKey: write.dutyKey,
          hallUid,
          weekStart: write.weekStart,
          duty: write.duty,
          holderPeerId: write.holderPeerId,
          rowVersion: write.rowVersion,
          updatedAtIso: write.updatedAtIso,
        }),
      );
    }
  }

  for (let i = 0; i < plannedDutyDeleteOrder.length; i += 1) {
    const mapKey = plannedDutyDeleteOrder[i];
    if (!mapKey || !Object.hasOwn(plannedDutyDeletes, mapKey)) continue;
    const deleteId = plannedDutyDeletes[mapKey];
    if (typeof deleteId !== "number") continue;
    writeTasks.push(() => db.hall_bridge_duties.purge(deleteId));
  }

  for (let i = 0; i < plannedCardOrder.length; i += 1) {
    const mapKey = plannedCardOrder[i];
    if (!mapKey || !Object.hasOwn(plannedCardWrites, mapKey)) continue;
    const write = plannedCardWrites[mapKey];
    if (!write) continue;
    const existingId = write.id;
    if (existingId !== null) {
      writeTasks.push(() =>
        db.hall_bridge_cards.update(existingId, {
          code: write.code,
          title: write.title,
          category: write.category,
          frequencyMonths: write.frequencyMonths,
          scheduledMonthsJson: write.scheduledMonthsJson,
          isHighRisk: write.isHighRisk,
          defaultHolderPeerId: write.defaultHolderPeerId,
          remindersJson: write.remindersJson,
          checklistJson: write.checklistJson,
          active: write.active,
          sortOrder: write.sortOrder,
          rowVersion: write.rowVersion,
          updatedAtIso: write.updatedAtIso,
        }),
      );
    } else {
      writeTasks.push(() =>
        db.hall_bridge_cards.create({
          bridgeCardId: write.bridgeCardId,
          hallUid,
          code: write.code,
          title: write.title,
          category: write.category,
          frequencyMonths: write.frequencyMonths,
          scheduledMonthsJson: write.scheduledMonthsJson,
          isHighRisk: write.isHighRisk,
          defaultHolderPeerId: write.defaultHolderPeerId,
          remindersJson: write.remindersJson,
          checklistJson: write.checklistJson,
          active: write.active,
          sortOrder: write.sortOrder,
          rowVersion: write.rowVersion,
          updatedAtIso: write.updatedAtIso,
        }),
      );
    }
  }

  for (let i = 0; i < plannedAssignmentOrder.length; i += 1) {
    const mapKey = plannedAssignmentOrder[i];
    if (!mapKey || !Object.hasOwn(plannedAssignmentWrites, mapKey)) continue;
    const write = plannedAssignmentWrites[mapKey];
    if (!write) continue;
    const existingId = write.id;
    if (existingId !== null) {
      writeTasks.push(() =>
        db.hall_bridge_assignments.update(existingId, {
          bridgeCardId: write.bridgeCardId,
          code: write.code,
          scheduledMonth: write.scheduledMonth,
          dueDate: write.dueDate,
          holderPeerId: write.holderPeerId,
          previousHolderPeerId: write.previousHolderPeerId,
          status: write.status,
          checklistStateJson: write.checklistStateJson,
          completedDate: write.completedDate,
          durationMinutes: write.durationMinutes,
          volunteerCount: write.volunteerCount,
          repairNotes: write.repairNotes,
          completedAtIso: write.completedAtIso,
          recordedAtIso: write.recordedAtIso,
          rowVersion: write.rowVersion,
          updatedAtIso: write.updatedAtIso,
        }),
      );
    } else {
      writeTasks.push(() =>
        db.hall_bridge_assignments.create({
          bridgeAssignmentId: write.bridgeAssignmentId,
          hallUid,
          bridgeCardId: write.bridgeCardId,
          code: write.code,
          scheduledMonth: write.scheduledMonth,
          dueDate: write.dueDate,
          holderPeerId: write.holderPeerId,
          previousHolderPeerId: write.previousHolderPeerId,
          status: write.status,
          checklistStateJson: write.checklistStateJson,
          completedDate: write.completedDate,
          durationMinutes: write.durationMinutes,
          volunteerCount: write.volunteerCount,
          repairNotes: write.repairNotes,
          completedAtIso: write.completedAtIso,
          recordedAtIso: write.recordedAtIso,
          rowVersion: write.rowVersion,
          updatedAtIso: write.updatedAtIso,
        }),
      );
    }
  }

  await runBridgeWriteWaves(writeTasks, HALL_BRIDGE_WRITE_CHUNK_SIZE);

  return { applied, skipped, conflicts };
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
  if (!isValidOutboundHttpsUrl(baseUrl)) {
    throw new Error("Host peer has no valid public https:// baseUrl configured.");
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

  const response = await safeOutboundFetch(targetUrl, {
    method: "GET",
    headers,
    timeoutMs: 10_000,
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

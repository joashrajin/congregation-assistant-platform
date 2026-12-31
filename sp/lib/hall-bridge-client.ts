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
  sanitizeChecklistState,
  serializeAssignmentRow,
  serializeCardRow,
  serializeDutyRow,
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

  if (actor) {
    if (actor.role !== "host" && (dutiesInput.length > 0 || cardsInput.length > 0)) {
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

    for (let i = 0; i < dutiesInput.length; i += 1) {
      const raw = dutiesInput[i];
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      const weekStart = typeof item.weekStart === "string" ? item.weekStart.trim() : "";
      const dutyRaw = typeof item.duty === "string" ? item.duty.trim() : "";
      const holderPeerId = typeof item.holderPeerId === "string" ? item.holderPeerId.trim() : "";
      const rowVersion =
        typeof item.rowVersion === "number" ? Math.floor(item.rowVersion) : trackConflicts ? 0 : 1;
      const updatedAtRaw = typeof item.updatedAt === "string" ? item.updatedAt.trim() : "";
      const updatedAt =
        updatedAtRaw !== "" ? updatedAtRaw : trackConflicts ? "" : new Date().toISOString();
      if (
        !isValidBridgeDate(weekStart) ||
        (dutyRaw !== "cleaning" && dutyRaw !== "gardening") ||
        !isValidPeerId(holderPeerId) ||
        rowVersion < 1 ||
        updatedAt === ""
      ) {
        continue;
      }
      const duty: BridgeDutyKind = dutyRaw === "gardening" ? "gardening" : "cleaning";
      const dutyKey = buildDutyKey(weekStart, duty);
      const existingRows = await db.hall_bridge_duties.list({
        where: { dutyKey },
        limit: 1,
      });
      const existing = existingRows[0];
      if (existing && existing.hallUid !== hallUid) {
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

    for (let i = 0; i < cardsInput.length; i += 1) {
      const raw = cardsInput[i];
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      const bridgeCardId = typeof item.bridgeCardId === "string" ? item.bridgeCardId.trim() : "";
      const code = typeof item.code === "string" ? item.code.trim() : "";
      const title = typeof item.title === "string" ? item.title.trim() : "";
      const defaultHolderPeerId =
        typeof item.defaultHolderPeerId === "string" ? item.defaultHolderPeerId.trim() : "";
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
        continue;
      }
      const existingRows = await db.hall_bridge_cards.list({
        where: { bridgeCardId },
        limit: 1,
      });
      const existing = existingRows[0];
      if (existing && existing.hallUid !== hallUid) {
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

    for (let i = 0; i < assignmentsInput.length; i += 1) {
      const raw = assignmentsInput[i];
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      const bridgeAssignmentId =
        typeof item.bridgeAssignmentId === "string" ? item.bridgeAssignmentId.trim() : "";
      const bridgeCardId = typeof item.bridgeCardId === "string" ? item.bridgeCardId.trim() : "";
      const code = typeof item.code === "string" ? item.code.trim() : "";
      const scheduledMonth =
        typeof item.scheduledMonth === "string" ? item.scheduledMonth.trim() : "";
      const rawDueDate = typeof item.dueDate === "string" ? item.dueDate.trim() : "";
      const dueDate =
        rawDueDate !== "" && isValidBridgeDate(rawDueDate) ? rawDueDate : null;
      const holderPeerId = typeof item.holderPeerId === "string" ? item.holderPeerId.trim() : "";
      const rawPrevHolder =
        typeof item.previousHolderPeerId === "string" ? item.previousHolderPeerId.trim() : "";
      const previousHolderPeerId =
        rawPrevHolder !== "" && isValidPeerId(rawPrevHolder) ? rawPrevHolder : null;
      const statusRaw = typeof item.status === "string" ? item.status.trim() : "";
      const rawRecordedAt = typeof item.recordedAt === "string" ? item.recordedAt.trim() : "";
      const recordedAt = rawRecordedAt !== "" ? rawRecordedAt : null;
      const rowVersion =
        typeof item.rowVersion === "number" ? Math.floor(item.rowVersion) : trackConflicts ? 0 : 1;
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
        continue;
      }

      const assignmentStatus:
        | "assigned"
        | "in_progress"
        | "completed"
        | "recorded"
        | "cancelled" =
        statusRaw === "in_progress"
          ? "in_progress"
          : statusRaw === "completed"
            ? "completed"
            : statusRaw === "recorded"
              ? "recorded"
              : statusRaw === "cancelled"
                ? "cancelled"
                : "assigned";

      const existingRows = await db.hall_bridge_assignments.list({
        where: { bridgeAssignmentId },
        limit: 1,
      });
      const existing = existingRows[0];
      if (existing && existing.hallUid !== hallUid) {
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
          bridgeCardId !== existing.bridgeCardId ||
          code !== existing.code ||
          scheduledMonth !== existing.scheduledMonth ||
          dueDate !== existingDueDate ||
          holderPeerId !== existing.holderPeerId ||
          previousHolderPeerId !== existingPrevHolder ||
          recordedAt !== existingRecordedAt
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
        if (rowVersion === existing.rowVersion) {
          if (assignmentStatus !== existing.status) {
            return {
              applied: 0,
              skipped: 0,
              conflicts: [],
              forbidden: {
                code: "clm_bridge_forbidden",
                message: "Partner peers cannot change assignment status without incrementing rowVersion.",
              },
            };
          }
          continue;
        }
        if (assignmentStatus !== "in_progress" && assignmentStatus !== "completed") {
          return {
            applied: 0,
            skipped: 0,
            conflicts: [],
            forbidden: {
              code: "clm_bridge_forbidden",
              message: "Partner peers may only transition assignments to in_progress or completed.",
            },
          };
        }
        if (rowVersion > existing.rowVersion) {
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
          if (rowVersion !== existing.rowVersion + 1) {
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

  let applied = 0;
  let skipped = 0;
  const conflicts: BridgeSyncConflict[] = [];

  for (let i = 0; i < dutiesInput.length; i += 1) {
    const raw = dutiesInput[i];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      skipped += 1;
      continue;
    }
    const item = raw as Record<string, unknown>;
    const weekStart = typeof item.weekStart === "string" ? item.weekStart.trim() : "";
    const dutyRaw = typeof item.duty === "string" ? item.duty.trim() : "";
    const holderPeerId = typeof item.holderPeerId === "string" ? item.holderPeerId.trim() : "";
    const rowVersion = typeof item.rowVersion === "number" ? Math.floor(item.rowVersion) : (trackConflicts ? 0 : 1);
    const updatedAtRaw = typeof item.updatedAt === "string" ? item.updatedAt.trim() : "";
    const updatedAt = updatedAtRaw !== "" ? updatedAtRaw : (trackConflicts ? "" : new Date().toISOString());

    if (
      !isValidBridgeDate(weekStart) ||
      (dutyRaw !== "cleaning" && dutyRaw !== "gardening") ||
      !isValidPeerId(holderPeerId) ||
      rowVersion < 1 ||
      updatedAt === ""
    ) {
      skipped += 1;
      continue;
    }
    const duty: BridgeDutyKind = dutyRaw === "gardening" ? "gardening" : "cleaning";
    const dutyKey = buildDutyKey(weekStart, duty);
    const existingRows = await db.hall_bridge_duties.list({
      where: { hallUid, dutyKey },
      limit: 1,
    });
    const existing = existingRows[0];
    if (existing) {
      if (existing.hallUid !== hallUid) {
        skipped += 1;
        continue;
      }
      if (trackConflicts) {
        if (rowVersion === existing.rowVersion) {
          skipped += 1;
          continue;
        }
        if (rowVersion < existing.rowVersion) {
          conflicts.push({
            resource: "hallDuties",
            key: dutyKey,
            current: serializeDutyRow(existing),
          });
          continue;
        }
      } else {
        if (rowVersion < existing.rowVersion) {
          skipped += 1;
          continue;
        }
        if (
          rowVersion === existing.rowVersion &&
          existing.holderPeerId === holderPeerId &&
          existing.updatedAtIso >= updatedAt
        ) {
          skipped += 1;
          continue;
        }
      }
      await db.hall_bridge_duties.update(existing.id, {
        holderPeerId,
        rowVersion,
        updatedAtIso: updatedAt,
      });
    } else {
      await db.hall_bridge_duties.create({
        dutyKey,
        hallUid,
        weekStart,
        duty,
        holderPeerId,
        rowVersion,
        updatedAtIso: updatedAt,
      });
    }
    applied += 1;
  }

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
    const rowVersion = typeof item.rowVersion === "number" ? Math.floor(item.rowVersion) : (trackConflicts ? 0 : 1);
    const updatedAtRaw = typeof item.updatedAt === "string" ? item.updatedAt.trim() : "";
    const updatedAt = updatedAtRaw !== "" ? updatedAtRaw : (trackConflicts ? "" : new Date().toISOString());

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

    const existingRows = await db.hall_bridge_cards.list({
      where: { hallUid, bridgeCardId },
      limit: 1,
    });
    const existing = existingRows[0];
    if (existing) {
      if (existing.hallUid !== hallUid) {
        skipped += 1;
        continue;
      }
      if (trackConflicts) {
        if (rowVersion === existing.rowVersion) {
          skipped += 1;
          continue;
        }
        if (rowVersion < existing.rowVersion) {
          conflicts.push({
            resource: "maintenanceCards",
            key: bridgeCardId,
            current: serializeCardRow(existing),
          });
          continue;
        }
      } else if (rowVersion <= existing.rowVersion) {
        skipped += 1;
        continue;
      }
      await db.hall_bridge_cards.update(existing.id, {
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
        updatedAtIso: updatedAt,
      });
    } else {
      await db.hall_bridge_cards.create({
        bridgeCardId,
        hallUid,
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
        updatedAtIso: updatedAt,
      });
    }
    applied += 1;
  }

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
    const rowVersion = typeof item.rowVersion === "number" ? Math.floor(item.rowVersion) : (trackConflicts ? 0 : 1);
    const updatedAtRaw = typeof item.updatedAt === "string" ? item.updatedAt.trim() : "";
    const updatedAt = updatedAtRaw !== "" ? updatedAtRaw : (trackConflicts ? "" : new Date().toISOString());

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

    const assignmentStatus:
      | "assigned"
      | "in_progress"
      | "completed"
      | "recorded"
      | "cancelled" =
      statusRaw === "in_progress"
        ? "in_progress"
        : statusRaw === "completed"
          ? "completed"
          : statusRaw === "recorded"
            ? "recorded"
            : statusRaw === "cancelled"
              ? "cancelled"
              : "assigned";

    const existingRows = await db.hall_bridge_assignments.list({
      where: { hallUid, bridgeAssignmentId },
      limit: 1,
    });
    const existing = existingRows[0];
    if (existing) {
      if (existing.hallUid !== hallUid) {
        skipped += 1;
        continue;
      }
      if (trackConflicts) {
        if (rowVersion === existing.rowVersion) {
          skipped += 1;
          continue;
        }
        if (rowVersion < existing.rowVersion) {
          conflicts.push({
            resource: "maintenanceAssignments",
            key: bridgeAssignmentId,
            current: serializeAssignmentRow(existing),
          });
          continue;
        }
      } else if (rowVersion <= existing.rowVersion) {
        skipped += 1;
        continue;
      }
      let existingStateRaw: unknown = {};
      try {
        existingStateRaw = JSON.parse(existing.checklistStateJson);
      } catch {
        existingStateRaw = {};
      }
      const mergedState = mergeChecklistStates(
        sanitizeChecklistState(existingStateRaw),
        incomingState,
      );
      const isPartnerActor = actor !== null && actor.role === "partner";
      const nextRowVersion = isPartnerActor ? existing.rowVersion + 1 : rowVersion;
      await db.hall_bridge_assignments.update(existing.id, {
        bridgeCardId: isPartnerActor ? existing.bridgeCardId : bridgeCardId,
        code: isPartnerActor ? existing.code : code,
        scheduledMonth: isPartnerActor ? existing.scheduledMonth : scheduledMonth,
        dueDate: isPartnerActor ? (existing.dueDate ?? null) : dueDate,
        holderPeerId: isPartnerActor ? existing.holderPeerId : holderPeerId,
        previousHolderPeerId: isPartnerActor
          ? (existing.previousHolderPeerId ?? null)
          : (previousHolderPeerId ??
            (existing.holderPeerId !== holderPeerId
              ? existing.holderPeerId
              : existing.previousHolderPeerId)),
        status: assignmentStatus,
        checklistStateJson: JSON.stringify(mergedState),
        completedDate,
        durationMinutes,
        volunteerCount,
        repairNotes,
        completedAtIso: completedAt,
        recordedAtIso: isPartnerActor ? (existing.recordedAtIso ?? null) : recordedAt,
        rowVersion: nextRowVersion,
        updatedAtIso: updatedAt,
      });
    } else {
      await db.hall_bridge_assignments.create({
        bridgeAssignmentId,
        hallUid,
        bridgeCardId,
        code,
        scheduledMonth,
        dueDate,
        holderPeerId,
        previousHolderPeerId,
        status: assignmentStatus,
        checklistStateJson: JSON.stringify(incomingState),
        completedDate,
        durationMinutes,
        volunteerCount,
        repairNotes,
        completedAtIso: completedAt,
        recordedAtIso: recordedAt,
        rowVersion,
        updatedAtIso: updatedAt,
      });
    }
    applied += 1;
  }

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

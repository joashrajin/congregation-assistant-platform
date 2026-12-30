import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  buildDutyKey,
  isValidAssignmentStatus,
  isValidBridgeDate,
  isValidBridgeId,
  isValidBridgeMonth,
  isValidPeerId,
  mergeChecklistStates,
  sanitizeChecklistState,
  type BridgeDutyKind,
} from "../../../../../lib/hall-bridge";
import {
  authenticateBridgeRequest,
  bridgeError,
  bridgeJson,
  serializeAssignmentRow,
  serializeCardRow,
  serializeDutyRow,
} from "../../../../../lib/hall-bridge-http";
import { parseJsonObject } from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateBridgeRequest({
    method: "POST",
    routePath: "/clm-hall-bridge/v1/sync/push",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
  });
  const peer = auth.peer;
  if (!auth.ok || !peer) {
    return auth.error ?? bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request.");
  }

  const body = parseJsonObject(request.body);
  if (!body) {
    return bridgeError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const hallUid = typeof body.hallUid === "string" ? body.hallUid.trim() : "";
  if (hallUid !== "" && hallUid !== peer.hallUid) {
    return bridgeError(403, "clm_bridge_hall_mismatch", "hallUid does not match this peer link.");
  }

  const dutiesInput: unknown[] = Array.isArray(body.hallDuties)
    ? (body.hallDuties as unknown[])
    : [];
  const cardsInput: unknown[] = Array.isArray(body.maintenanceCards)
    ? (body.maintenanceCards as unknown[])
    : [];
  const assignmentsInput: unknown[] = Array.isArray(body.maintenanceAssignments)
    ? (body.maintenanceAssignments as unknown[])
    : [];

  let applied = 0;
  let skipped = 0;
  const conflicts: unknown[] = [];

  // 1. Hall duties (cleaning / gardening). Local group mapping is preserved.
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
    const rowVersion = typeof item.rowVersion === "number" ? Math.floor(item.rowVersion) : 0;
    const updatedAt = typeof item.updatedAt === "string" ? item.updatedAt.trim() : "";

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
    const existingRows = await db.system.hall_bridge_duties.list({
      where: { dutyKey },
      limit: 1,
    });
    const existing = existingRows[0];
    if (existing) {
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
      await db.system.hall_bridge_duties.update(existing.id, {
        holderPeerId,
        rowVersion,
        updatedAtIso: updatedAt,
      });
    } else {
      await db.system.hall_bridge_duties.create({
        dutyKey,
        hallUid: peer.hallUid,
        weekStart,
        duty,
        holderPeerId,
        rowVersion,
        updatedAtIso: updatedAt,
      });
    }
    applied += 1;
  }

  // 2. Shared Maintenance Task Cards.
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
    const category = typeof item.category === "string" && item.category.trim() !== ""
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
    const rowVersion = typeof item.rowVersion === "number" ? Math.floor(item.rowVersion) : 0;
    const updatedAt = typeof item.updatedAt === "string" ? item.updatedAt.trim() : "";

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

    const existingRows = await db.system.hall_bridge_cards.list({
      where: { bridgeCardId },
      limit: 1,
    });
    const existing = existingRows[0];
    if (existing) {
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
      await db.system.hall_bridge_cards.update(existing.id, {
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
      await db.system.hall_bridge_cards.create({
        bridgeCardId,
        hallUid: peer.hallUid,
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

  // 3. Shared Maintenance Assignments (zero PII; checklistState sanitized).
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
    const dueDate =
      typeof item.dueDate === "string" && isValidBridgeDate(item.dueDate.trim())
        ? item.dueDate.trim()
        : null;
    const holderPeerId = typeof item.holderPeerId === "string" ? item.holderPeerId.trim() : "";
    const previousHolderPeerId =
      typeof item.previousHolderPeerId === "string" &&
      isValidPeerId(item.previousHolderPeerId.trim())
        ? item.previousHolderPeerId.trim()
        : null;
    const statusRaw = typeof item.status === "string" ? item.status.trim() : "";
    const incomingState = sanitizeChecklistState(item.checklistState);
    const completedDate =
      typeof item.completedDate === "string" && isValidBridgeDate(item.completedDate.trim())
        ? item.completedDate.trim()
        : null;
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
    const completedAt =
      typeof item.completedAt === "string" && item.completedAt.trim() !== ""
        ? item.completedAt.trim()
        : null;
    const recordedAt =
      typeof item.recordedAt === "string" && item.recordedAt.trim() !== ""
        ? item.recordedAt.trim()
        : null;
    const rowVersion = typeof item.rowVersion === "number" ? Math.floor(item.rowVersion) : 0;
    const updatedAt = typeof item.updatedAt === "string" ? item.updatedAt.trim() : "";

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

    const existingRows = await db.system.hall_bridge_assignments.list({
      where: { bridgeAssignmentId },
      limit: 1,
    });
    const existing = existingRows[0];
    if (existing) {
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

      await db.system.hall_bridge_assignments.update(existing.id, {
        bridgeCardId,
        code,
        scheduledMonth,
        dueDate,
        holderPeerId,
        previousHolderPeerId:
          previousHolderPeerId ??
          (existing.holderPeerId !== holderPeerId
            ? existing.holderPeerId
            : existing.previousHolderPeerId),
        status: assignmentStatus,
        checklistStateJson: JSON.stringify(mergedState),
        completedDate,
        durationMinutes,
        volunteerCount,
        repairNotes,
        completedAtIso: completedAt,
        recordedAtIso: recordedAt,
        rowVersion,
        updatedAtIso: updatedAt,
      });
    } else {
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

      await db.system.hall_bridge_assignments.create({
        bridgeAssignmentId,
        hallUid: peer.hallUid,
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

  const watermark =
    typeof body.watermark === "string" && body.watermark.trim() !== ""
      ? body.watermark.trim()
      : new Date().toISOString();

  await db.system.hall_bridge_peers.update(peer.peerRowId, {
    lastWatermark: watermark,
    lastSyncAt: new Date().toISOString(),
  });

  return bridgeJson(conflicts.length > 0 ? 409 : 200, {
    applied,
    skipped,
    conflicts,
    watermark,
  });
}

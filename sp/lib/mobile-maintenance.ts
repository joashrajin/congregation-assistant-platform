import type { Db, RouteResponse } from "spacepress/server";
import { hallBridgePushJob } from "../hall-bridge-push";
import {
  safeJsonParseArray,
  safeJsonParseNumberArray,
  safeJsonParseStringArray,
  sanitizeChecklistState,
  slugifyPeerId,
  type BridgeAssignmentStatus,
} from "./hall-bridge";
import {
  buildHallCongregations,
  findCongregationByPeerId,
  type HallCongregationIndex,
} from "./mobile-hall-duties";
import { mobileError, mobileJson } from "./mobile-http";

export interface MaintenanceCategoryItem {
  key: string;
  label: string;
}

export const MAINTENANCE_CATEGORIES: MaintenanceCategoryItem[] = [
  { key: "general", label: "General" },
  { key: "building", label: "Building" },
  { key: "mechanical", label: "Mechanical" },
  { key: "civil", label: "Civil" },
  { key: "electrical", label: "Electrical" },
  { key: "equipment", label: "Equipment" },
  { key: "technical", label: "Technical" },
  { key: "security", label: "Security" },
];

export interface MaintenanceChecklistItem {
  id: string;
  text: string;
}

export interface MaintenanceChecklistSection {
  heading: string;
  items: MaintenanceChecklistItem[];
  notes: string[];
}

export interface MaintenanceCardRowLike {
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

export interface MaintenanceAssignmentRowLike {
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

export function categoryLabelFor(category: string): string {
  const key = category.trim().toLowerCase();
  for (let i = 0; i < MAINTENANCE_CATEGORIES.length; i += 1) {
    const item = MAINTENANCE_CATEGORIES[i];
    if (item && item.key === key) {
      return item.label;
    }
  }
  return "General";
}

export function normalizeChecklistSections(raw: unknown[]): MaintenanceChecklistSection[] {
  const sections: MaintenanceChecklistSection[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const secRaw = raw[i];
    if (typeof secRaw !== "object" || secRaw === null || Array.isArray(secRaw)) continue;
    const sec = secRaw as Record<string, unknown>;
    const heading =
      typeof sec.heading === "string" && sec.heading.trim() !== ""
        ? sec.heading.trim()
        : "GENERAL";

    const items: MaintenanceChecklistItem[] = [];
    const itemsRaw: unknown[] = Array.isArray(sec.items) ? (sec.items as unknown[]) : [];
    for (let j = 0; j < itemsRaw.length; j += 1) {
      const itemRaw = itemsRaw[j];
      if (typeof itemRaw !== "object" || itemRaw === null || Array.isArray(itemRaw)) continue;
      const itemObj = itemRaw as Record<string, unknown>;
      const id = typeof itemObj.id === "string" ? itemObj.id.trim() : "";
      const text = typeof itemObj.text === "string" ? itemObj.text.trim() : "";
      if (id !== "") {
        items.push({ id, text });
      }
    }

    const notes: string[] = [];
    const notesRaw: unknown[] = Array.isArray(sec.notes) ? (sec.notes as unknown[]) : [];
    for (let n = 0; n < notesRaw.length; n += 1) {
      const note = notesRaw[n];
      if (typeof note === "string" && note.trim() !== "") {
        notes.push(note.trim());
      }
    }

    sections.push({ heading, items, notes });
  }
  return sections;
}

export interface PreparsedMaintenanceCard {
  code: string;
  title: string;
  category: string;
  frequencyMonths: number;
  isHighRisk: boolean;
  reminders: string[];
  checklist: MaintenanceChecklistSection[];
}

export interface FormattedMaintenanceCard extends PreparsedMaintenanceCard {
  id: string;
  categoryLabel: string;
  scheduledMonths: number[];
  congregationId: number | null;
  congregationName: string | null;
  hasSourcePdf: boolean;
  active: boolean;
  sortOrder: number;
  rowVersion: number;
  updatedAt: string;
}

export function formatMaintenanceCard(
  cardRow: MaintenanceCardRowLike,
  congIndex: HallCongregationIndex,
  ownPeerId: string,
): FormattedMaintenanceCard {
  const isOwnDefault = cardRow.defaultHolderPeerId === ownPeerId;
  const cong = isOwnDefault
    ? null
    : findCongregationByPeerId(congIndex, cardRow.defaultHolderPeerId);
  const category = cardRow.category.trim() !== "" ? cardRow.category.trim().toLowerCase() : "general";

  return {
    id: cardRow.bridgeCardId,
    code: cardRow.code,
    title: cardRow.title,
    category,
    categoryLabel: categoryLabelFor(category),
    frequencyMonths: cardRow.frequencyMonths,
    scheduledMonths: safeJsonParseNumberArray(cardRow.scheduledMonthsJson),
    isHighRisk: cardRow.isHighRisk,
    congregationId: cong ? cong.id : null,
    congregationName: cong ? cong.name : (isOwnDefault ? null : cardRow.defaultHolderPeerId),
    reminders: safeJsonParseStringArray(cardRow.remindersJson),
    checklist: normalizeChecklistSections(safeJsonParseArray(cardRow.checklistJson)),
    hasSourcePdf: false,
    active: cardRow.active,
    sortOrder: cardRow.sortOrder,
    rowVersion: cardRow.rowVersion,
    updatedAt: cardRow.updatedAtIso,
  };
}

export function formatMaintenanceAssignment(
  row: MaintenanceAssignmentRowLike,
  cardRow: MaintenanceCardRowLike | null,
  opts: {
    ownPeerId: string;
    ownCongName: string;
    isManager: boolean;
    congIndex: HallCongregationIndex;
    parsedCard?: PreparsedMaintenanceCard | null;
  },
) {
  const parsedCard = opts.parsedCard ?? null;
  const checklist = parsedCard
    ? parsedCard.checklist
    : cardRow
      ? normalizeChecklistSections(safeJsonParseArray(cardRow.checklistJson))
      : [];
  const reminders = parsedCard
    ? parsedCard.reminders
    : cardRow
      ? safeJsonParseStringArray(cardRow.remindersJson)
      : [];
  const rawCategory = parsedCard ? parsedCard.category : cardRow ? cardRow.category : "";
  const category = rawCategory.trim() !== "" ? rawCategory.trim().toLowerCase() : "general";
  const cardCode = parsedCard ? parsedCard.code : cardRow ? cardRow.code : row.code;
  const cardTitle = parsedCard ? parsedCard.title : cardRow ? cardRow.title : row.code;
  const frequencyMonths = parsedCard
    ? parsedCard.frequencyMonths
    : cardRow
      ? cardRow.frequencyMonths
      : 12;
  const isHighRisk = parsedCard ? parsedCard.isHighRisk : cardRow ? cardRow.isHighRisk : false;

  let rawState: unknown = {};
  try {
    rawState = JSON.parse(row.checklistStateJson);
  } catch {
    rawState = {};
  }
  const sanitizedState = sanitizeChecklistState(rawState);

  const checklistStateOut: Record<
    string,
    { status: string; updatedAt: string; participantId: null }
  > = {};
  const stateEntries = Object.entries(sanitizedState);
  for (let i = 0; i < stateEntries.length; i += 1) {
    const pair = stateEntries[i];
    if (!pair) continue;
    const key = pair[0];
    const entry = pair[1];
    if (typeof key === "string" && entry) {
      checklistStateOut[key] = {
        status: entry.status,
        updatedAt: entry.updatedAt,
        participantId: null,
      };
    }
  }

  let progressTotal = 0;
  let progressTicked = 0;
  for (let i = 0; i < checklist.length; i += 1) {
    const sec = checklist[i];
    if (!sec) continue;
    for (let j = 0; j < sec.items.length; j += 1) {
      const item = sec.items[j];
      if (!item) continue;
      progressTotal += 1;
      const state = Object.hasOwn(sanitizedState, item.id) ? sanitizedState[item.id] : undefined;
      if (state && (state.status === "done" || state.status === "na")) {
        progressTicked += 1;
      }
    }
  }

  const isOwnHolder = row.holderPeerId === opts.ownPeerId;
  const cong = isOwnHolder ? null : findCongregationByPeerId(opts.congIndex, row.holderPeerId);
  const partnerName = cong ? cong.name : row.holderPeerId;
  const isOpen = row.status === "assigned" || row.status === "in_progress";

  return {
    id: row.bridgeAssignmentId,
    cardId: row.bridgeCardId,
    cardCode,
    cardTitle,
    category,
    frequencyMonths,
    isHighRisk,
    reminders,
    checklist,
    checklistState: checklistStateOut,
    progressTicked,
    progressTotal,
    hasSourcePdf: false,
    mainAssigneeId: "",
    mainAssigneeName: isOwnHolder ? opts.ownCongName : partnerName,
    congregationId: cong ? cong.id : null,
    congregationName: isOwnHolder ? null : partnerName,
    helpers: [] as unknown[],
    dueDate: row.dueDate ?? null,
    scheduledMonth: row.scheduledMonth,
    instructionsNote: "",
    status: row.status,
    completedDate: row.completedDate ?? null,
    durationMinutes: row.durationMinutes ?? null,
    volunteerCount: row.volunteerCount ?? null,
    repairNotes: row.repairNotes,
    completedAt: row.completedAtIso ?? null,
    recordedAt: row.recordedAtIso ?? null,
    canTickChecklist: isOwnHolder && isOpen,
    canComplete: opts.isManager && isOwnHolder && isOpen,
    canRequestHelp: false,
    canRecord: false,
    helperRequests: [] as unknown[],
    rowVersion: row.rowVersion,
    createdAt: row.updatedAtIso,
    updatedAt: row.updatedAtIso,
  };
}

export function computeDueCards(
  cardRows: MaintenanceCardRowLike[],
  assignmentRows: MaintenanceAssignmentRowLike[],
  currentMonth: string,
  scheduledMonthsByCardKey?: Record<string, number[]>,
) {
  const monthPart = currentMonth.slice(5, 7);
  const monthNum = Number(monthPart);
  if (!Number.isInteger(monthNum) || monthNum < 1 || monthNum > 12) {
    return [];
  }

  const assignedThisMonth: Record<string, true> = {};
  const lastCompletedByCard: Record<string, string> = {};

  for (let i = 0; i < assignmentRows.length; i += 1) {
    const asg = assignmentRows[i];
    if (!asg) continue;
    const cardKey = `c:${asg.bridgeCardId}`;
    if (asg.status !== "cancelled" && asg.scheduledMonth === currentMonth) {
      assignedThisMonth[cardKey] = true;
    }
    if (asg.status === "completed" || asg.status === "recorded") {
      const doneMonth =
        asg.completedDate && asg.completedDate.length >= 7
          ? asg.completedDate.slice(0, 7)
          : asg.scheduledMonth;
      const prev = Object.hasOwn(lastCompletedByCard, cardKey)
        ? lastCompletedByCard[cardKey]
        : undefined;
      if (!prev || doneMonth > prev) {
        lastCompletedByCard[cardKey] = doneMonth;
      }
    }
  }

  const out: {
    cardId: string;
    code: string;
    title: string;
    category: string;
    categoryLabel: string;
    frequencyMonths: number;
    isHighRisk: boolean;
    scheduledMonth: string;
    lastCompleted: string | null;
  }[] = [];

  for (let i = 0; i < cardRows.length; i += 1) {
    const card = cardRows[i];
    if (!card || !card.active) continue;
    const cardKey = `c:${card.bridgeCardId}`;
    if (Object.hasOwn(assignedThisMonth, cardKey)) continue;
    const months =
      scheduledMonthsByCardKey && Object.hasOwn(scheduledMonthsByCardKey, cardKey)
        ? (scheduledMonthsByCardKey[cardKey] ?? [])
        : safeJsonParseNumberArray(card.scheduledMonthsJson);
    if (!months.includes(monthNum)) continue;
    const category = card.category.trim() !== "" ? card.category.trim().toLowerCase() : "general";
    const lastCompleted = Object.hasOwn(lastCompletedByCard, cardKey)
      ? (lastCompletedByCard[cardKey] ?? null)
      : null;
    out.push({
      cardId: card.bridgeCardId,
      code: card.code,
      title: card.title,
      category,
      categoryLabel: categoryLabelFor(category),
      frequencyMonths: card.frequencyMonths,
      isHighRisk: card.isHighRisk,
      scheduledMonth: currentMonth,
      lastCompleted,
    });
  }

  return out;
}

export interface MaintenanceAssignmentRecord extends MaintenanceAssignmentRowLike {
  id: number;
  hallUid: string;
}

export interface LoadedOpenMaintenanceAssignment {
  row: MaintenanceAssignmentRecord;
  cardRow: MaintenanceCardRowLike | null;
  ownPeerId: string;
  ownCongName: string;
  congIndex: HallCongregationIndex;
}

export type LoadOpenMaintenanceAssignmentResult =
  | { ok: true; data: LoadedOpenMaintenanceAssignment }
  | { ok: false; response: RouteResponse };

export interface MaintenanceAssignmentUpdatePatch {
  status: BridgeAssignmentStatus;
  checklistStateJson?: string;
  completedDate?: string | null;
  durationMinutes?: number | null;
  volunteerCount?: number | null;
  repairNotes?: string;
  completedAtIso?: string | null;
}

export async function loadOpenMaintenanceAssignment(
  db: Db,
  assignmentId: string,
  closedStatusMessage: string,
): Promise<LoadOpenMaintenanceAssignmentResult> {
  const [assignmentRows, settingsRows, peerRows] = await Promise.all([
    db.system.hall_bridge_assignments.list({
      where: { bridgeAssignmentId: assignmentId },
      limit: 1,
    }),
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.hall_bridge_peers.list({ limit: 20 }),
  ]);

  const row = assignmentRows[0];
  if (!row) {
    return {
      ok: false,
      response: mobileError(404, "not_found", "Maintenance assignment not found."),
    };
  }

  const settings = settingsRows[0];
  const ownCongName = settings ? settings.congregationName : "Our congregation";
  const ownPeerId = settings ? slugifyPeerId(settings.congregationName) : "partner-cong";
  const congIndex = buildHallCongregations(peerRows, ownPeerId);

  if (row.holderPeerId !== ownPeerId) {
    return {
      ok: false,
      response: mobileError(
        403,
        "forbidden",
        "This assignment is currently held by another congregation.",
      ),
    };
  }
  if (row.status !== "assigned" && row.status !== "in_progress") {
    return {
      ok: false,
      response: mobileError(409, "invalid_status", closedStatusMessage),
    };
  }

  const cardRows = await db.system.hall_bridge_cards.list({
    where: { hallUid: row.hallUid, bridgeCardId: row.bridgeCardId },
    limit: 1,
  });
  const cardRow = cardRows[0] ?? null;

  return {
    ok: true,
    data: {
      row,
      cardRow,
      ownPeerId,
      ownCongName,
      congIndex,
    },
  };
}

export async function commitMaintenanceAssignmentUpdate(
  db: Db,
  loaded: LoadedOpenMaintenanceAssignment,
  opts: {
    patch: MaintenanceAssignmentUpdatePatch;
    updatedAtIso: string;
    isManager: boolean;
  },
): Promise<RouteResponse> {
  const row = loaded.row;
  const nextVersion = row.rowVersion + 1;
  const updateData: {
    status: BridgeAssignmentStatus;
    checklistStateJson?: string;
    completedDate?: string | null;
    durationMinutes?: number | null;
    volunteerCount?: number | null;
    repairNotes?: string;
    completedAtIso?: string | null;
    rowVersion: number;
    updatedAtIso: string;
  } = {
    status: opts.patch.status,
    rowVersion: nextVersion,
    updatedAtIso: opts.updatedAtIso,
  };
  if (opts.patch.checklistStateJson !== undefined) {
    updateData.checklistStateJson = opts.patch.checklistStateJson;
  }
  if (opts.patch.completedDate !== undefined) {
    updateData.completedDate = opts.patch.completedDate;
  }
  if (opts.patch.durationMinutes !== undefined) {
    updateData.durationMinutes = opts.patch.durationMinutes;
  }
  if (opts.patch.volunteerCount !== undefined) {
    updateData.volunteerCount = opts.patch.volunteerCount;
  }
  if (opts.patch.repairNotes !== undefined) {
    updateData.repairNotes = opts.patch.repairNotes;
  }
  if (opts.patch.completedAtIso !== undefined) {
    updateData.completedAtIso = opts.patch.completedAtIso;
  }

  const updatedRow = await db.system.hall_bridge_assignments.update(row.id, updateData);

  try {
    await hallBridgePushJob.enqueue(
      { hallUid: row.hallUid, bridgeAssignmentId: row.bridgeAssignmentId },
      { key: `asg:${row.bridgeAssignmentId}` },
    );
  } catch {
    // Periodic sync cron remains the fallback if enqueue fails.
  }

  return mobileJson(
    200,
    formatMaintenanceAssignment(updatedRow, loaded.cardRow, {
      ownPeerId: loaded.ownPeerId,
      ownCongName: loaded.ownCongName,
      isManager: opts.isManager,
      congIndex: loaded.congIndex,
    }),
  );
}

import { createHash, createHmac } from "node:crypto";
import { constantTimeEqualHex, hashOpaqueToken } from "./crypto";

export const BRIDGE_PROTOCOL = "clm-hall-bridge/v1";
export const BRIDGE_VERSION = 1;
export const BRIDGE_SIGNATURE_PREFIX = "CLM-HALL-BRIDGE-V1";
export const BRIDGE_TIMESTAMP_SKEW_SEC = 300;
export const BRIDGE_SECRET_PURPOSE = "hall-bridge.secret";
export const BRIDGE_PAIRING_PURPOSE = "hall-bridge.pairing";

export type BridgeDutyKind = "cleaning" | "gardening";
export type BridgeChecklistStatus = "done" | "na" | "";
export type BridgeAssignmentStatus =
  | "assigned"
  | "in_progress"
  | "completed"
  | "recorded"
  | "cancelled";

export interface BridgeChecklistEntry {
  status: BridgeChecklistStatus;
  updatedAt: string;
}

export type BridgeChecklistState = Record<string, BridgeChecklistEntry>;

export interface BridgeDutyPayload {
  weekStart: string;
  duty: BridgeDutyKind;
  holderPeerId: string;
  rowVersion: number;
  updatedAt: string;
}

export interface BridgeCardPayload {
  bridgeCardId: string;
  code: string;
  title: string;
  category: string;
  frequencyMonths: number;
  scheduledMonths: number[];
  isHighRisk: boolean;
  defaultHolderPeerId: string;
  reminders: string[];
  checklist: unknown[];
  active: boolean;
  sortOrder: number;
  rowVersion: number;
  updatedAt: string;
}

export interface BridgeAssignmentPayload {
  bridgeAssignmentId: string;
  bridgeCardId: string;
  code: string;
  scheduledMonth: string;
  dueDate: string | null;
  holderPeerId: string;
  previousHolderPeerId: string | null;
  status: BridgeAssignmentStatus;
  checklistState: BridgeChecklistState;
  completedDate: string | null;
  durationMinutes: number | null;
  volunteerCount: number | null;
  repairNotes: string;
  completedAt: string | null;
  recordedAt: string | null;
  rowVersion: number;
  updatedAt: string;
}

const PEER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,62}$/;
const BRIDGE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{2,63}$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const HEX_SHA256_PATTERN = /^[0-9a-fA-F]{64}$/;
const TIMESTAMP_SEC_PATTERN = /^\d{9,12}$/;

export function isValidPeerId(value: string): boolean {
  return PEER_ID_PATTERN.test(value);
}

export function isValidBridgeId(value: string): boolean {
  return BRIDGE_ID_PATTERN.test(value);
}

export function isValidBridgeDate(value: string): boolean {
  return ISO_DATE_PATTERN.test(value);
}

export function isValidBridgeMonth(value: string): boolean {
  return ISO_MONTH_PATTERN.test(value);
}

export function isValidChecklistStatus(value: string): value is BridgeChecklistStatus {
  return value === "done" || value === "na" || value === "";
}

export function isValidAssignmentStatus(value: string): value is BridgeAssignmentStatus {
  return (
    value === "assigned" ||
    value === "in_progress" ||
    value === "completed" ||
    value === "recorded" ||
    value === "cancelled"
  );
}

export function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex") as string;
}

export function buildBridgePathAndQuery(
  routePath: string,
  queryEntries: [string, string][],
): string {
  if (queryEntries.length === 0) {
    return routePath;
  }
  const sorted: [string, string][] = [];
  for (let i = 0; i < queryEntries.length; i += 1) {
    const entry = queryEntries[i];
    if (!entry) continue;
    const key = entry[0];
    const val = entry[1];
    if (typeof key === "string" && typeof val === "string" && key !== "") {
      sorted.push([key, val]);
    }
  }
  if (sorted.length === 0) {
    return routePath;
  }
  sorted.sort((a: [string, string], b: [string, string]): number => {
    const ak = a[0] ?? "";
    const bk = b[0] ?? "";
    const av = a[1] ?? "";
    const bv = b[1] ?? "";
    if (ak < bk) return -1;
    if (ak > bk) return 1;
    if (av < bv) return -1;
    if (av > bv) return 1;
    return 0;
  });
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const pair = sorted[i];
    if (!pair) continue;
    const pk = pair[0];
    const pv = pair[1];
    if (typeof pk === "string" && typeof pv === "string") {
      parts.push(`${encodeURIComponent(pk)}=${encodeURIComponent(pv)}`);
    }
  }
  return `${routePath}?${parts.join("&")}`;
}

export function buildBridgeCanonicalRequest(
  method: string,
  pathAndQuery: string,
  timestamp: string,
  nonce: string,
  rawBody: string,
): string {
  const bodyHash = sha256Hex(rawBody);
  return [
    BRIDGE_SIGNATURE_PREFIX,
    method.toUpperCase(),
    pathAndQuery,
    timestamp,
    nonce,
    bodyHash,
  ].join("\n");
}

export function signBridgeRequest(
  secret: string,
  method: string,
  pathAndQuery: string,
  timestamp: string,
  nonce: string,
  rawBody: string,
): string {
  const canonical = buildBridgeCanonicalRequest(method, pathAndQuery, timestamp, nonce, rawBody);
  return createHmac("sha256", secret).update(canonical, "utf8").digest("hex") as string;
}

export function verifyBridgeSignature(
  secret: string,
  method: string,
  pathAndQuery: string,
  timestamp: string,
  nonce: string,
  rawBody: string,
  signatureHex: string,
): boolean {
  if (!HEX_SHA256_PATTERN.test(signatureHex)) {
    return false;
  }
  const expected = signBridgeRequest(secret, method, pathAndQuery, timestamp, nonce, rawBody);
  return constantTimeEqualHex(expected, signatureHex);
}

export function isBridgeTimestampFresh(timestampStr: string, nowMs?: number): boolean {
  if (!TIMESTAMP_SEC_PATTERN.test(timestampStr)) {
    return false;
  }
  const parsedSec = Number(timestampStr);
  if (!Number.isFinite(parsedSec) || parsedSec <= 0) {
    return false;
  }
  const currentSec = Math.floor((nowMs ?? Date.now()) / 1000);
  const diff = Math.abs(currentSec - parsedSec);
  return diff <= BRIDGE_TIMESTAMP_SKEW_SEC;
}

export function hashBridgeNonce(
  peerId: string,
  nonce: string,
  tokenKeyOverride?: Buffer,
): string {
  return hashOpaqueToken(`hall-bridge.nonce\0${peerId}\0${nonce}`, tokenKeyOverride);
}

export function hashBridgePairingToken(rawToken: string, tokenKeyOverride?: Buffer): string {
  return hashOpaqueToken(`${BRIDGE_PAIRING_PURPOSE}\0${rawToken}`, tokenKeyOverride);
}

function checklistStatusRank(status: BridgeChecklistStatus): number {
  if (status === "done") return 3;
  if (status === "na") return 2;
  return 1;
}

/**
 * Strip every field except `{ status, updatedAt }` so publisher IDs never
 * persist in or leak from bridged checklist state.
 */
export function sanitizeChecklistState(raw: unknown): BridgeChecklistState {
  const out: BridgeChecklistState = {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return out;
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  for (let i = 0; i < entries.length; i += 1) {
    const pair = entries[i];
    if (!pair) continue;
    const rawKey = pair[0];
    if (typeof rawKey !== "string") continue;
    const itemId = rawKey.trim();
    const val = pair[1];
    if (itemId === "" || itemId.length > 64) continue;
    if (typeof val !== "object" || val === null || Array.isArray(val)) continue;
    const rec = val as Record<string, unknown>;
    const rawStatus = typeof rec.status === "string" ? rec.status.trim() : "";
    const rawUpdated = typeof rec.updatedAt === "string" ? rec.updatedAt.trim() : "";
    if (!isValidChecklistStatus(rawStatus) || rawUpdated === "" || rawUpdated.length > 40) {
      continue;
    }
    out[itemId] = {
      status: rawStatus,
      updatedAt: rawUpdated,
    };
  }
  return out;
}

export function parseChecklistStateJson(raw: string): BridgeChecklistState {
  let parsed: unknown = {};
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = {};
  }
  return sanitizeChecklistState(parsed);
}

/**
 * Locked per-item merge matching docs/HALL-BRIDGE-V1.md: newer ISO-8601
 * updatedAt wins; ties break deterministically by status rank (done > na > "").
 */
export function mergeChecklistItem(
  existing: BridgeChecklistState,
  itemId: string,
  status: BridgeChecklistStatus,
  updatedAt: string,
): { state: BridgeChecklistState; changed: boolean } {
  const next: BridgeChecklistState = {};
  const entries = Object.entries(existing);
  for (let i = 0; i < entries.length; i += 1) {
    const pair = entries[i];
    if (!pair) continue;
    const key = pair[0];
    const entry = pair[1];
    if (typeof key === "string" && entry) {
      next[key] = { status: entry.status, updatedAt: entry.updatedAt };
    }
  }

  const current = next[itemId];
  if (current) {
    if (current.updatedAt > updatedAt) {
      return { state: next, changed: false };
    }
    if (
      current.updatedAt === updatedAt &&
      checklistStatusRank(current.status) >= checklistStatusRank(status)
    ) {
      return { state: next, changed: false };
    }
  }

  next[itemId] = { status, updatedAt };
  return { state: next, changed: true };
}

export function mergeChecklistStates(
  existing: BridgeChecklistState,
  incoming: BridgeChecklistState,
): BridgeChecklistState {
  let merged: BridgeChecklistState = existing;
  const entries = Object.entries(incoming);
  for (let i = 0; i < entries.length; i += 1) {
    const pair = entries[i];
    if (!pair) continue;
    const key = pair[0];
    const entry = pair[1];
    if (typeof key === "string" && entry) {
      const result = mergeChecklistItem(merged, key, entry.status, entry.updatedAt);
      merged = result.state;
    }
  }
  return merged;
}

export function buildDutyKey(weekStart: string, duty: BridgeDutyKind): string {
  return `${weekStart}:${duty}`;
}

export function safeJsonParseArray(raw: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed as unknown[];
    }
    return [];
  } catch {
    return [];
  }
}

export function safeJsonParseNumberArray(raw: string): number[] {
  const arr = safeJsonParseArray(raw);
  const out: number[] = [];
  for (let i = 0; i < arr.length; i += 1) {
    const item = arr[i];
    if (typeof item === "number" && Number.isInteger(item) && item >= 1 && item <= 12) {
      out.push(item);
    }
  }
  return out;
}

export function safeJsonParseStringArray(raw: string): string[] {
  const arr = safeJsonParseArray(raw);
  const out: string[] = [];
  for (let i = 0; i < arr.length; i += 1) {
    const item = arr[i];
    if (typeof item === "string") {
      out.push(item);
    }
  }
  return out;
}

export function slugifyPeerId(name: string): string {
  const lower = name.trim().toLowerCase();
  const replaced = lower.replace(/[^a-z0-9]+/g, "-").replace(/^[-_]+|[-_]+$/g, "");
  if (replaced.length < 2) {
    return "congregation";
  }
  return replaced.slice(0, 62);
}

export function serializeDutyRow(row: {
  weekStart: string;
  duty: BridgeDutyKind;
  holderPeerId: string;
  rowVersion: number;
  updatedAtIso: string;
}): BridgeDutyPayload {
  return {
    weekStart: row.weekStart,
    duty: row.duty,
    holderPeerId: row.holderPeerId,
    rowVersion: row.rowVersion,
    updatedAt: row.updatedAtIso,
  };
}

export function serializeCardRow(row: {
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
}): BridgeCardPayload {
  return {
    bridgeCardId: row.bridgeCardId,
    code: row.code,
    title: row.title,
    category: row.category,
    frequencyMonths: row.frequencyMonths,
    scheduledMonths: safeJsonParseNumberArray(row.scheduledMonthsJson),
    isHighRisk: row.isHighRisk,
    defaultHolderPeerId: row.defaultHolderPeerId,
    reminders: safeJsonParseStringArray(row.remindersJson),
    checklist: safeJsonParseArray(row.checklistJson),
    active: row.active,
    sortOrder: row.sortOrder,
    rowVersion: row.rowVersion,
    updatedAt: row.updatedAtIso,
  };
}

export function serializeAssignmentRow(row: {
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
}): BridgeAssignmentPayload {
  return {
    bridgeAssignmentId: row.bridgeAssignmentId,
    bridgeCardId: row.bridgeCardId,
    code: row.code,
    scheduledMonth: row.scheduledMonth,
    dueDate: row.dueDate ?? null,
    holderPeerId: row.holderPeerId,
    previousHolderPeerId: row.previousHolderPeerId ?? null,
    status: row.status,
    checklistState: parseChecklistStateJson(row.checklistStateJson),
    completedDate: row.completedDate ?? null,
    durationMinutes: row.durationMinutes ?? null,
    volunteerCount: row.volunteerCount ?? null,
    repairNotes: row.repairNotes,
    completedAt: row.completedAtIso ?? null,
    recordedAt: row.recordedAtIso ?? null,
    rowVersion: row.rowVersion,
    updatedAt: row.updatedAtIso,
  };
}

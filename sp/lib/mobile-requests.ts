import { randomUUID } from "node:crypto";

export const PROPOSAL_LIMIT_WAITING = 50;
export const PROPOSAL_LIMIT_PER_AUTHOR = 10;
export const PROPOSAL_ANSWERED_DAYS = 30;
export const PROPOSAL_ANSWERED_LIMIT = 20;
export const PROPOSAL_DECISION_NOTE_MAX_CHARS = 300;
export const ASSIGNMENT_NOTICE_HANDLED_DAYS = 14;
export const ASSIGNMENT_NOTICE_OPEN_LIMIT = 500;
export const ASSIGNMENT_NOTICE_HANDLED_LIMIT = 50;

export type AssignmentNoticeKind =
  | "midweek"
  | "support"
  | "service"
  | "public_talk"
  | "field_service";

export function isValidAssignmentNoticeKind(raw: string): boolean {
  return (
    raw === "midweek" ||
    raw === "support" ||
    raw === "service" ||
    raw === "public_talk" ||
    raw === "field_service"
  );
}

export function parseAssignmentNoticeKind(raw: string): AssignmentNoticeKind {
  if (raw === "support") return "support";
  if (raw === "service") return "service";
  if (raw === "public_talk") return "public_talk";
  if (raw === "field_service") return "field_service";
  return "midweek";
}

export function canDecideNoticeProposals(mode: string, roleKind: string): boolean {
  if (mode !== "admin") return false;
  return roleKind === "coordinator" || roleKind === "secretary" || roleKind === "admin";
}

export function canProposeNotices(mode: string, roleKind: string): boolean {
  if (mode === "admin") return true;
  return (
    roleKind === "elder" ||
    roleKind === "ministerial_servant" ||
    roleKind === "group_overseer" ||
    roleKind === "coordinator" ||
    roleKind === "secretary"
  );
}

export function canManageAssignmentNotices(mode: string, roleKind: string): boolean {
  if (mode === "admin") return true;
  return roleKind === "elder" || roleKind === "coordinator" || roleKind === "secretary";
}

export function isValidRequestId(raw: string): boolean {
  return /^[A-Za-z0-9_-]{4,64}$/.test(raw);
}

export function generateUid(prefix: string): string {
  const token = randomUUID().replace(/-/g, "").slice(0, 20);
  return `${prefix}-${token}`;
}

export function parseStringListJson(raw: string | null | undefined): string[] {
  if (!raw || raw.trim() === "") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const items = parsed as unknown[];
    const out: string[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const entry = items[i];
      if (typeof entry === "string") {
        const trimmed = entry.trim();
        if (trimmed !== "") out.push(trimmed);
      }
    }
    return out;
  } catch {
    return [];
  }
}

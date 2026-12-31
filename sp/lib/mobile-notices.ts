import { createHash } from "node:crypto";
import { MOBILE_NEVER_EXPIRES, formatMobileDateTime } from "./mobile-auth";
import type { HallDutyGroup } from "./mobile-hall-duties";

export type NoticeCategory =
  | "general"
  | "letters"
  | "accounts"
  | "schedules"
  | "field_service";

export type NoticeAudienceType =
  | "all"
  | "elders"
  | "ministerial_servants"
  | "pioneers"
  | "group";

export interface NoticeRowLike {
  noticeUid: string;
  title: string;
  body: string;
  category: NoticeCategory;
  isPinned: boolean;
  isStanding: boolean;
  audienceType: NoticeAudienceType;
  audienceGroupLabel: string | null;
  authorParticipantId: number | null;
  authorName: string;
  expiresAt: string;
  turnedOffAt: string | null;
  revision: string;
  createdAt: string;
  updatedAt: string;
}

export const NOTICE_MAX_MESSAGES = 50;
export const NOTICE_MAX_TITLE_CHARS = 120;
export const NOTICE_MAX_BODY_CHARS = 4000;
export const NOTICE_OLDER_MAX_MESSAGES = 10;
export const NOTICE_OLDER_MAX_CHARS = 500;

export function parseNoticeCategory(raw: string): NoticeCategory {
  if (raw === "letters") return "letters";
  if (raw === "accounts") return "accounts";
  if (raw === "schedules") return "schedules";
  if (raw === "field_service") return "field_service";
  return "general";
}

export function isValidNoticeCategory(raw: string): boolean {
  return (
    raw === "general" ||
    raw === "letters" ||
    raw === "accounts" ||
    raw === "schedules" ||
    raw === "field_service"
  );
}

export function parseNoticeAudienceType(raw: string): NoticeAudienceType {
  if (raw === "elders") return "elders";
  if (raw === "ministerial_servants") return "ministerial_servants";
  if (raw === "pioneers") return "pioneers";
  if (raw === "group") return "group";
  return "all";
}

export function isValidNoticeAudienceType(raw: string): boolean {
  return (
    raw === "all" ||
    raw === "elders" ||
    raw === "ministerial_servants" ||
    raw === "pioneers" ||
    raw === "group"
  );
}

export function canSeeNoticeAudience(
  notice: { audienceType: NoticeAudienceType; audienceGroupLabel: string | null },
  viewer: {
    roleKind: string;
    groupLabel: string | null;
    isAdmin: boolean;
  },
): boolean {
  if (viewer.isAdmin) return true;
  if (notice.audienceType === "all") return true;
  if (notice.audienceType === "elders") {
    return (
      viewer.roleKind === "elder" ||
      viewer.roleKind === "secretary" ||
      viewer.roleKind === "coordinator" ||
      viewer.roleKind === "group_overseer"
    );
  }
  if (notice.audienceType === "ministerial_servants") {
    return (
      viewer.roleKind === "ministerial_servant" ||
      viewer.roleKind === "elder" ||
      viewer.roleKind === "secretary" ||
      viewer.roleKind === "coordinator" ||
      viewer.roleKind === "group_overseer"
    );
  }
  if (notice.audienceType === "pioneers") {
    return viewer.roleKind === "coordinator" || viewer.roleKind === "secretary";
  }
  if (notice.audienceType === "group") {
    const target = (notice.audienceGroupLabel ?? "").trim().toLowerCase();
    const mine = (viewer.groupLabel ?? "").trim().toLowerCase();
    return target !== "" && mine !== "" && target === mine;
  }
  return false;
}

export function audienceLabelFor(
  audienceType: NoticeAudienceType,
  audienceGroupLabel: string | null,
): string {
  if (audienceType === "elders") return "Elders";
  if (audienceType === "ministerial_servants") return "Ministerial servants";
  if (audienceType === "pioneers") return "Pioneers";
  if (audienceType === "group") {
    const g = (audienceGroupLabel ?? "").trim();
    return g !== "" ? g : "Group";
  }
  return "All publishers";
}

export function computeNoticeBoardVersion(
  rows: { noticeUid: string; revision: string; turnedOffAt: string | null }[],
): string {
  const parts: string[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r) continue;
    parts.push(`${r.noticeUid}:${r.revision}:${r.turnedOffAt ?? ""}`);
  }
  parts.sort();
  return createHash("sha256").update(parts.join("|"), "utf8").digest("hex").slice(0, 32) as string;
}

export function computeNoticeExpiresAt(isStanding: boolean, expiryDays: number, nowMs?: number): string {
  if (isStanding) {
    return MOBILE_NEVER_EXPIRES;
  }
  const days = expiryDays < 1 ? 1 : expiryDays > 365 ? 365 : Math.floor(expiryDays);
  const target = new Date((nowMs ?? Date.now()) + days * 86400000);
  return formatMobileDateTime(target);
}

export function isNoticeActive(
  row: { turnedOffAt: string | null; expiresAt: string; isStanding: boolean },
  nowStr?: string,
): boolean {
  if (row.turnedOffAt) return false;
  if (row.isStanding || row.expiresAt === MOBILE_NEVER_EXPIRES) return true;
  const current = nowStr ?? formatMobileDateTime(new Date());
  return row.expiresAt >= current;
}

export function findGroupIdForLabel(groups: HallDutyGroup[], label: string | null): number | null {
  const target = (label ?? "").trim().toLowerCase();
  if (target === "") return null;
  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i];
    if (g && g.label.trim().toLowerCase() === target) return g.id;
  }
  return null;
}

export function formatBoardNotice(
  row: NoticeRowLike,
  viewerParticipantRowId: number,
  groups: HallDutyGroup[],
) {
  const createdStr = row.createdAt.length === 19 ? row.createdAt : formatMobileDateTime(new Date(row.createdAt));
  const updatedStr = row.updatedAt.length === 19 ? row.updatedAt : formatMobileDateTime(new Date(row.updatedAt));
  return {
    id: row.noticeUid,
    body: row.body,
    authorName: row.authorName,
    createdAt: createdStr,
    expiresAt: row.expiresAt,
    mine: row.authorParticipantId !== null && row.authorParticipantId === viewerParticipantRowId,
    title: row.title,
    category: row.category,
    isPinned: row.isPinned,
    isStanding: row.isStanding,
    audienceType: row.audienceType,
    audienceGroupId:
      row.audienceType === "group" ? findGroupIdForLabel(groups, row.audienceGroupLabel) : null,
    audienceLabel: audienceLabelFor(row.audienceType, row.audienceGroupLabel),
    updatedAt: updatedStr,
    attachments: [] as unknown[],
    revision: row.revision,
  };
}

export function formatLegacyNotice(row: NoticeRowLike, viewerParticipantRowId: number) {
  const createdStr = row.createdAt.length === 19 ? row.createdAt : formatMobileDateTime(new Date(row.createdAt));
  let body = row.body;
  if (row.audienceType === "elders") {
    body = "There is a notice for the elders. (Update the app to read it.)";
  } else if (row.audienceType === "ministerial_servants") {
    body = "There is a notice for ministerial servants. (Update the app to read it.)";
  } else if (row.audienceType === "pioneers") {
    body = "There is a notice for pioneers. (Update the app to read it.)";
  } else if (row.audienceType === "group") {
    const label = audienceLabelFor(row.audienceType, row.audienceGroupLabel);
    body = `${label}: ${row.body}`;
  }
  if (body.length > NOTICE_OLDER_MAX_CHARS) {
    body = `${body.slice(0, NOTICE_OLDER_MAX_CHARS - 3)}...`;
  }
  return {
    id: row.noticeUid,
    body,
    authorName: row.authorName,
    createdAt: createdStr,
    expiresAt: row.expiresAt,
    mine: row.authorParticipantId !== null && row.authorParticipantId === viewerParticipantRowId,
  };
}

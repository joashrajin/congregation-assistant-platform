import { randomBytes } from "node:crypto";
import type { SystemDb } from "spacepress/server";
import {
  computeNoticeExpiresAt,
  type NoticeAudienceType,
  type NoticeCategory,
} from "./mobile-notices";
import { generateUid } from "./mobile-requests";

export interface NoticeProposalApprovalRecord {
  id: number;
  authorParticipantId: number;
  authorName: string;
  noticeUid?: string | null;
  baseRevision?: string | null;
  title: string;
  body: string;
  category: NoticeCategory;
  audienceType: NoticeAudienceType;
  audienceGroupLabel?: string | null;
  isStanding: boolean;
  expiryDays?: number | null;
}

export interface ApproveNoticeProposalOptions {
  proposal: NoticeProposalApprovalRecord;
  decidedByName: string;
  nowIso: string;
  decisionNote?: string;
}

export type ApproveNoticeProposalResult =
  | { ok: true }
  | { ok: false; reason: "notice_inactive" | "revision_mismatch" };

export async function approveNoticeProposal(
  systemDb: SystemDb,
  options: ApproveNoticeProposalOptions,
): Promise<ApproveNoticeProposalResult> {
  const prop = options.proposal;
  const nowIso = options.nowIso;
  const nextRevision = randomBytes(16).toString("hex") as string;
  const expiresAt = computeNoticeExpiresAt(prop.isStanding, prop.expiryDays ?? 14);
  const existingNoticeUid = prop.noticeUid ?? "";

  if (existingNoticeUid !== "") {
    const noticeRows = await systemDb.notices.list({
      where: { noticeUid: existingNoticeUid },
      limit: 1,
    });
    const current = noticeRows[0];
    if (!current || current.turnedOffAt) {
      return { ok: false, reason: "notice_inactive" };
    }
    if (prop.baseRevision && prop.baseRevision !== current.revision) {
      return { ok: false, reason: "revision_mismatch" };
    }
    await systemDb.notices.update(current.id, {
      title: prop.title,
      body: prop.body,
      category: prop.category,
      audienceType: prop.audienceType,
      audienceGroupLabel: prop.audienceGroupLabel ?? undefined,
      isStanding: prop.isStanding,
      expiresAt,
      revision: nextRevision,
      updatedAt: nowIso,
    });
  } else {
    await systemDb.notices.create({
      noticeUid: generateUid("notice"),
      title: prop.title,
      body: prop.body,
      category: prop.category,
      audienceType: prop.audienceType,
      audienceGroupLabel: prop.audienceGroupLabel ?? undefined,
      authorParticipantId: prop.authorParticipantId,
      authorName: prop.authorName,
      isPinned: false,
      isStanding: prop.isStanding,
      expiresAt,
      revision: nextRevision,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  if (options.decisionNote !== undefined) {
    await systemDb.notice_proposals.update(prop.id, {
      status: "approved",
      decisionNote: options.decisionNote,
      decidedByName: options.decidedByName,
      decidedAt: nowIso,
    });
  } else {
    await systemDb.notice_proposals.update(prop.id, {
      status: "approved",
      decidedByName: options.decidedByName,
      decidedAt: nowIso,
    });
  }

  return { ok: true };
}

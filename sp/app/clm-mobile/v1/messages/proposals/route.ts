import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";
import {
  NOTICE_MAX_BODY_CHARS,
  NOTICE_MAX_TITLE_CHARS,
  parseNoticeAudienceType,
  parseNoticeCategory,
} from "../../../../../lib/mobile-notices";
import {
  PROPOSAL_ANSWERED_LIMIT,
  PROPOSAL_DECISION_NOTE_MAX_CHARS,
  PROPOSAL_LIMIT_PER_AUTHOR,
  PROPOSAL_LIMIT_WAITING,
  canDecideNoticeProposals,
  canProposeNotices,
  generateUid,
  isValidRequestId,
} from "../../../../../lib/mobile-requests";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/messages/proposals",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const canApprove = canDecideNoticeProposals(device.mode, device.participantRoleKind);
  const canPropose = canProposeNotices(device.mode, device.participantRoleKind);
  if (!canApprove && !canPropose) {
    return mobileError(403, "forbidden", "Notice proposals are not enabled for this account.");
  }

  const [waitingRows, answeredRows] = await Promise.all([
    canApprove
      ? db.system.notice_proposals.list({
          // Oldest first. Only each author's own number is limited, so all of them together can
          // be more than PROPOSAL_LIMIT_WAITING.
          where: { status: "waiting" },
          orderBy: { createdAt: "asc" },
          limit: 200,
        })
      : db.system.notice_proposals.list({
          where: { status: "waiting", authorParticipantId: device.participantRowId },
          orderBy: { createdAt: "asc" },
          limit: PROPOSAL_LIMIT_WAITING,
        }),
    canApprove
      ? db.system.notice_proposals.list({
          where: { status: { in: ["approved", "declined"] } },
          orderBy: { decidedAt: "desc" },
          limit: PROPOSAL_ANSWERED_LIMIT,
        })
      : db.system.notice_proposals.list({
          where: {
            status: { in: ["approved", "declined"] },
            authorParticipantId: device.participantRowId,
          },
          orderBy: { decidedAt: "desc" },
          limit: PROPOSAL_ANSWERED_LIMIT,
        }),
  ]);

  const waiting: unknown[] = [];
  for (let i = 0; i < waitingRows.length; i += 1) {
    const p = waitingRows[i];
    if (!p) continue;
    waiting.push({
      id: p.proposalUid,
      authorName: p.authorName,
      noticeId: p.noticeUid ?? null,
      baseRevision: p.baseRevision ?? null,
      revises: p.revisesProposalUid ?? null,
      title: p.title,
      body: p.body,
      category: p.category,
      audienceType: p.audienceType,
      audienceGroupLabel: p.audienceGroupLabel ?? null,
      isStanding: p.isStanding,
      expiryDays: p.expiryDays ?? null,
      status: p.status,
    });
  }

  const answered: unknown[] = [];
  for (let i = 0; i < answeredRows.length && answered.length < PROPOSAL_ANSWERED_LIMIT; i += 1) {
    const p = answeredRows[i];
    if (!p) continue;
    const answeredItem: Record<string, unknown> = {
      id: p.proposalUid,
      authorName: p.authorName,
      noticeId: p.noticeUid ?? null,
      revises: p.revisesProposalUid ?? null,
      title: p.title,
      status: p.status,
      decidedByName: p.decidedByName ?? null,
      decidedAt: p.decidedAt ?? null,
    };
    if (p.status === "declined") {
      answeredItem.body = p.body;
      answeredItem.decisionNote = p.decisionNote ?? null;
    }
    answered.push(answeredItem);
  }

  return mobileJson(200, {
    contractVersion: 1,
    canApprove,
    canPropose,
    limits: {
      waiting: PROPOSAL_LIMIT_WAITING,
      waitingPerAuthor: PROPOSAL_LIMIT_PER_AUTHOR,
      decisionNoteMaxChars: canApprove ? PROPOSAL_DECISION_NOTE_MAX_CHARS : null,
    },
    waiting,
    answered,
  });
}

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/messages/proposals",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canProposeNotices(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "This account cannot propose notices.");
  }
  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }
  const rawId = typeof body.id === "string" ? body.id.trim() : "";
  const proposalUid = rawId !== "" && isValidRequestId(rawId) ? rawId : generateUid("prop");
  const title = typeof body.title === "string" ? body.title.trim().slice(0, NOTICE_MAX_TITLE_CHARS) : "";
  const text = typeof body.body === "string" ? body.body.trim().slice(0, NOTICE_MAX_BODY_CHARS) : "";
  if (title === "" && text === "") {
    return mobileError(400, "invalid_request", "A title or body is required.");
  }

  const category = parseNoticeCategory(typeof body.category === "string" ? body.category.trim() : "general");
  const audienceType = parseNoticeAudienceType(
    typeof body.audienceType === "string" ? body.audienceType.trim() : "all",
  );
  const audienceGroupLabel =
    (typeof body.audienceGroupLabel === "string" ? body.audienceGroupLabel.trim() : "") !== "" ? (typeof body.audienceGroupLabel === "string" ? body.audienceGroupLabel.trim() : "").slice(0, 60)
      : undefined;
  const noticeUid =
    (typeof body.noticeId === "string" ? body.noticeId.trim() : "") !== "" ? (typeof body.noticeId === "string" ? body.noticeId.trim() : "").slice(0, 64)
      : undefined;
  const baseRevision =
    (typeof body.revision === "string" ? body.revision.trim() : "") !== "" ? (typeof body.revision === "string" ? body.revision.trim() : "").slice(0, 64)
      : undefined;
  const revisesProposalUid =
    (typeof body.revises === "string" ? body.revises.trim() : "") !== "" ? (typeof body.revises === "string" ? body.revises.trim() : "").slice(0, 64)
      : undefined;
  const isStanding = body.isStanding === true;
  const expiryDays =
    typeof body.expiryDays === "number" && body.expiryDays >= 1 && body.expiryDays <= 365
      ? Math.floor(body.expiryDays)
      : undefined;

  const existing = await db.system.notice_proposals.list({
    where: { proposalUid },
    limit: 1,
  });
  const existingProp = existing[0];
  if (existingProp) {
    return mobileJson(200, { id: proposalUid, status: existingProp.status });
  }

  const waitingForAuthor = await db.system.notice_proposals.list({
    where: { authorParticipantId: device.participantRowId, status: "waiting" },
    limit: PROPOSAL_LIMIT_PER_AUTHOR + 1,
  });
  if (waitingForAuthor.length >= PROPOSAL_LIMIT_PER_AUTHOR) {
    return mobileError(409, "proposal_limit_reached", "Too many waiting proposals.");
  }

  await db.system.notice_proposals.create({
    proposalUid,
    authorParticipantId: device.participantRowId,
    authorName: device.participantDisplayName,
    noticeUid,
    baseRevision,
    revisesProposalUid,
    title,
    body: text,
    category,
    audienceType,
    audienceGroupLabel,
    isStanding,
    expiryDays,
    status: "waiting",
  });

  return mobileJson(201, { id: proposalUid, status: "waiting" });
}

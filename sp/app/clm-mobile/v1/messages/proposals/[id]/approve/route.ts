import { randomBytes } from "node:crypto";
import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../../lib/mobile-http";
import { computeNoticeExpiresAt } from "../../../../../../../lib/mobile-notices";
import { canDecideNoticeProposals, generateUid } from "../../../../../../../lib/mobile-requests";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/messages/proposals/${id}/approve`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canDecideNoticeProposals(device.mode, device.participantRoleKind)) {
    return mobileError(
      403,
      "forbidden",
      "Only Coordinator or Secretary can approve notice proposals.",
    );
  }
  const rows = await db.system.notice_proposals.list({
    where: { proposalUid: id },
    limit: 1,
  });
  const prop = rows[0];
  if (!prop) {
    return mobileError(404, "not_found", "Proposal not found.");
  }
  if (prop.status !== "waiting") {
    return mobileJson(200, { id: prop.proposalUid, status: prop.status });
  }

  const nowIso = new Date().toISOString();
  const nextRevision = randomBytes(16).toString("hex");
  const expiresAt = computeNoticeExpiresAt(prop.isStanding, prop.expiryDays ?? 14);
  const existingNoticeUid = prop.noticeUid ?? "";

  if (existingNoticeUid !== "") {
    const noticeRows = await db.system.notices.list({
      where: { noticeUid: existingNoticeUid },
      limit: 1,
    });
    const current = noticeRows[0];
    if (!current || current.turnedOffAt) {
      return mobileError(409, "proposal_outdated", "Target notice is no longer active.");
    }
    if (prop.baseRevision && prop.baseRevision !== current.revision) {
      return mobileError(
        409,
        "proposal_outdated",
        "Target notice was modified after proposal was submitted.",
      );
    }
    await db.system.notices.update(current.id, {
      title: prop.title,
      body: prop.body,
      category: prop.category,
      audienceType: prop.audienceType,
      audienceGroupLabel: prop.audienceGroupLabel,
      isStanding: prop.isStanding,
      expiresAt,
      revision: nextRevision,
      updatedAt: nowIso,
    });
  } else {
    await db.system.notices.create({
      noticeUid: generateUid("notice"),
      title: prop.title,
      body: prop.body,
      category: prop.category,
      audienceType: prop.audienceType,
      audienceGroupLabel: prop.audienceGroupLabel,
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

  await db.system.notice_proposals.update(prop.id, {
    status: "approved",
    decidedByName: device.participantDisplayName,
    decidedAt: nowIso,
  });

  return mobileJson(200, { id: prop.proposalUid, status: "approved" });
}

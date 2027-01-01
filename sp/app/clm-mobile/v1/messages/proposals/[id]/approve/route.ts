import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../../lib/mobile-http";
import { canDecideNoticeProposals } from "../../../../../../../lib/mobile-requests";
import { approveNoticeProposal } from "../../../../../../../lib/notice-proposal-approval";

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
    return mobileError(403, "forbidden", "Only Coordinator or Secretary can approve notice proposals.");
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
  const approval = await approveNoticeProposal(db.system, {
    proposal: prop,
    decidedByName: device.participantDisplayName,
    nowIso,
  });
  if (!approval.ok) {
    if (approval.reason === "notice_inactive") {
      return mobileError(409, "proposal_outdated", "Target notice is no longer active.");
    }
    return mobileError(
      409,
      "proposal_outdated",
      "Target notice was modified after proposal was submitted.",
    );
  }

  return mobileJson(200, { id: prop.proposalUid, status: "approved" });
}

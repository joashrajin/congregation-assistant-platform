import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../../../lib/mobile-http";
import {
  PROPOSAL_DECISION_NOTE_MAX_CHARS,
  canDecideNoticeProposals,
} from "../../../../../../../lib/mobile-requests";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/messages/proposals/${id}/decline`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canDecideNoticeProposals(device.mode, device.participantRoleKind)) {
    return mobileError(
      403,
      "forbidden",
      "Only Coordinator or Secretary can decline notice proposals.",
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
  const body = parseJsonObject(request.body);
  const noteRaw = body && typeof body.note === "string" ? body.note.trim() : "";
  const decisionNote =
    noteRaw !== "" ? noteRaw.slice(0, PROPOSAL_DECISION_NOTE_MAX_CHARS) : undefined;
  if (prop.status === "waiting") {
    await db.system.notice_proposals.update(prop.id, {
      status: "declined",
      decisionNote,
      decidedByName: device.participantDisplayName,
      decidedAt: new Date().toISOString(),
    });
  }
  return mobileJson(200, { id: prop.proposalUid, status: "declined" });
}

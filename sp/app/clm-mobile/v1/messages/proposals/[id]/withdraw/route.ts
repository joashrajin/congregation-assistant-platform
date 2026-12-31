import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/messages/proposals/${id}/withdraw`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const rows = await db.system.notice_proposals.list({
    where: { proposalUid: id },
    limit: 1,
  });
  const prop = rows[0];
  if (!prop || prop.authorParticipantId !== device.participantRowId) {
    return mobileError(404, "not_found", "Proposal not found.");
  }
  if (prop.status === "withdrawn") {
    return mobileJson(200, { id: prop.proposalUid, status: "withdrawn" });
  }
  if (prop.status !== "waiting") {
    return mobileError(409, "proposal_closed", "Only waiting proposals can be withdrawn.");
  }
  await db.system.notice_proposals.update(prop.id, {
    status: "withdrawn",
    decidedAt: new Date().toISOString(),
  });
  return mobileJson(200, { id: prop.proposalUid, status: "withdrawn" });
}

import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/assignment-notices/${id}/withdraw`,
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const rows = await db.system.assignment_notices.list({
    where: { noticeUid: id },
    limit: 1,
  });
  const row = rows[0];
  if (!row || row.participantId !== device.participantRowId) {
    return mobileError(404, "not_found", "Assignment notice not found.");
  }
  if (row.status === "open") {
    await db.system.assignment_notices.update(row.id, { status: "withdrawn" });
  }
  return mobileJson(200, { id: row.noticeUid, status: "withdrawn" });
}

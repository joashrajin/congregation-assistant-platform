import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../lib/mobile-http";
import { canManageAssignmentNotices } from "../../../../../../lib/mobile-requests";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/assignment-notices/${id}/handled`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManageAssignmentNotices(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Only authorized elders/admins can handle requests.");
  }
  const rows = await db.system.assignment_notices.list({
    where: { noticeUid: id },
    limit: 1,
  });
  const row = rows[0];
  if (!row) {
    return mobileError(404, "not_found", "Assignment notice not found.");
  }
  const handledAt = row.handledAt ?? new Date().toISOString();
  if (row.status !== "handled") {
    await db.system.assignment_notices.update(row.id, {
      status: "handled",
      handledByName: device.participantDisplayName,
      handledAt,
    });
  }
  return mobileJson(200, {
    id: row.noticeUid,
    status: "handled",
    handledAt,
    handledByName: device.participantDisplayName,
  });
}

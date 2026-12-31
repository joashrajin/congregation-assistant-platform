import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../../lib/mobile-http";
import { canManageEmergency } from "../../../../../../lib/mobile-care-and-witnessing";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/emergency-deletion-requests/${id}/resolve`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManageEmergency(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Emergency deletion requests are restricted.");
  }
  const rows = await db.system.emergency_deletion_requests.list({
    where: { requestUid: id },
    limit: 1,
  });
  const req = rows[0];
  if (!req) return mobileError(404, "not_found", "Deletion request not found.");
  const body = parseJsonObject(request.body);
  const deleteRecord = body?.deleteRecord === true;
  if (deleteRecord) {
    const famRows = await db.system.emergency_families.list({
      where: { familyUid: req.familyUid },
      limit: 1,
    });
    const fam = famRows[0];
    if (fam) {
      await db.system.emergency_families.update(fam.id, {
        recordEncrypted: undefined,
        recordUpdatedAt: undefined,
        updatedAt: new Date().toISOString(),
      });
    }
  }
  const status: "resolved_deleted" | "resolved_kept" = deleteRecord
    ? "resolved_deleted"
    : "resolved_kept";
  const resolvedAt = new Date().toISOString();
  await db.system.emergency_deletion_requests.update(req.id, {
    status,
    resolvedByName: device.participantDisplayName,
    resolvedAt,
  });
  return mobileJson(200, { id: req.requestUid, status, resolvedAt });
}

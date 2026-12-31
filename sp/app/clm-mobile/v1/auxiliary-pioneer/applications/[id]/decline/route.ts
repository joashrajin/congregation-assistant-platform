import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../../lib/mobile-http";
import { canDecideAuxiliaryPioneer } from "../../../../../../../lib/mobile-pioneers";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/auxiliary-pioneer/applications/${id}/decline`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canDecideAuxiliaryPioneer(device.mode, device.participantRoleKind)) {
    return mobileError(
      403,
      "auxiliary_pioneer_forbidden",
      "Only Coordinator, Secretary, or Service Overseer can decline applications.",
    );
  }
  const rows = await db.system.auxiliary_pioneer_applications.list({
    where: { applicationUid: id },
    limit: 1,
  });
  const app = rows[0];
  if (!app) {
    return mobileError(404, "not_found", "Application not found.");
  }
  if (app.participantId === device.participantRowId) {
    return mobileError(
      403,
      "auxiliary_pioneer_own_application",
      "You cannot decline your own application.",
    );
  }
  if (app.status !== "declined") {
    await db.system.auxiliary_pioneer_applications.update(app.id, {
      status: "declined",
      decidedByParticipantId: device.participantRowId,
      decidedByName: device.participantDisplayName,
      decidedAt: new Date().toISOString(),
    });
  }
  return mobileJson(200, {
    id: app.applicationUid,
    status: "declined",
  });
}

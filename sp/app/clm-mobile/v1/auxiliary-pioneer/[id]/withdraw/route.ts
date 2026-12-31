import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/auxiliary-pioneer/${id}/withdraw`,
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const rows = await db.system.auxiliary_pioneer_applications.list({
    where: { applicationUid: id },
    limit: 1,
  });
  const app = rows[0];
  if (!app || app.participantId !== device.participantRowId) {
    return mobileError(404, "not_found", "Application not found.");
  }
  if (app.status === "withdrawn") {
    return mobileJson(200, { id: app.applicationUid, status: "withdrawn" });
  }
  if (app.status !== "open") {
    return mobileError(409, "auxiliary_pioneer_closed", "Application can no longer be withdrawn.");
  }
  await db.system.auxiliary_pioneer_applications.update(app.id, {
    status: "withdrawn",
    decidedAt: new Date().toISOString(),
  });
  return mobileJson(200, { id: app.applicationUid, status: "withdrawn" });
}

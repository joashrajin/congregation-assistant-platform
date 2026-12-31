import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  isValidRouteId,
  requireAdminDevice,
  revokeGrantByUid,
} from "../../../../../../lib/mobile-admin-pairing";
import { mobileError, mobileJson } from "../../../../../../lib/mobile-http";

export const access = "anyone";

export async function DELETE(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const grantUid = (request.params.id ?? "").trim();
  const routePath = `/clm-mobile/v1/mobile/pairings/${grantUid}`;

  const auth = await requireAdminDevice(
    request,
    db,
    "DELETE",
    routePath,
    ["schedule:read", "session:self"],
    "Only administrator devices can revoke pairing codes.",
  );
  if (!auth.ok || !auth.device) {
    return auth.response!;
  }
  const caller = auth.device;

  if (!isValidRouteId(grantUid)) {
    return mobileError(400, "invalid_request", "Pairing code ID is required.");
  }

  const errResponse = await revokeGrantByUid({
    db,
    caller,
    grantUid,
    auditAction: "mobile.pairing.revoke",
    usedErrorCode: "pairing_used",
    usedErrorMessage:
      "This code was already used. To remove that phone, disconnect it under Connected devices.",
    notFoundMessage: "One-time code not found.",
    auditSource: "wp_admin",
  });
  if (errResponse) {
    return errResponse;
  }

  return mobileJson(200, { success: true });
}

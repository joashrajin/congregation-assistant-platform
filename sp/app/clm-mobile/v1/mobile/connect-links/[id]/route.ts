import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  isExactConnectLinkRole,
  isValidRouteId,
  requireAdminDevice,
  revokeGrantByUid,
} from "../../../../../../lib/mobile-admin-pairing";
import { mobileError, mobileJson } from "../../../../../../lib/mobile-http";

export const access = "anyone";

export async function DELETE(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const grantUid = (request.params.id ?? "").trim();
  const routePath = `/clm-mobile/v1/mobile/connect-links/${grantUid}`;

  const auth = await requireAdminDevice(
    request,
    db,
    "DELETE",
    routePath,
    ["schedule:read", "session:self"],
    "Only the Coordinator or Secretary can manage connect links.",
  );
  if (!auth.ok || !auth.device) {
    return auth.response!;
  }
  const caller = auth.device;
  if (!isExactConnectLinkRole(caller.participantRoleKind)) {
    return mobileError(
      403,
      "forbidden",
      "Only the Coordinator or Secretary can manage connect links.",
    );
  }

  if (!isValidRouteId(grantUid)) {
    return mobileError(400, "invalid_request", "Connect link ID is required.");
  }

  const errResponse = await revokeGrantByUid({
    db,
    caller,
    grantUid,
    auditAction: "mobile.connect_link.revoke",
    usedErrorCode: "connect_link_used",
    usedErrorMessage:
      "This connect link was already used. To remove that phone, disconnect it under Connected devices.",
    notFoundMessage: "Connect link not found.",
    auditSource: "wp_admin",
  });
  if (errResponse) {
    return errResponse;
  }

  return mobileJson(200, { success: true });
}

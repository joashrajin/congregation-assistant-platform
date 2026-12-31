import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  buildConnectLinksPayload,
  handleCreateConnectLinkRequest,
  isExactConnectLinkRole,
  requireAdminDevice,
} from "../../../../../lib/mobile-admin-pairing";
import { mobileError, mobileJson } from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireAdminDevice(
    request,
    db,
    "GET",
    "/clm-mobile/v1/mobile/connect-links",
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

  const payload = await buildConnectLinksPayload(db, caller);
  return mobileJson(200, payload);
}

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireAdminDevice(
    request,
    db,
    "POST",
    "/clm-mobile/v1/mobile/connect-links",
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

  return handleCreateConnectLinkRequest({
    request,
    db,
    caller,
    allowWebClient: false,
    auditSource: "wp_admin",
  });
}

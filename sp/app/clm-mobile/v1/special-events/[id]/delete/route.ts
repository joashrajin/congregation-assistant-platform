import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../lib/mobile-http";
import { canManageSpecialEvents } from "../../../../../../lib/mobile-special-events";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const eventUid = (request.params.id ?? "").trim();
  if (eventUid === "" || eventUid.length > 64) {
    return mobileError(400, "invalid_request", "Invalid special event ID.");
  }

  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/special-events/${eventUid}/delete`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (!canManageSpecialEvents(device.mode, device.participantRoleKind)) {
    return mobileError(
      403,
      "special_events_forbidden",
      "Only a Coordinator administrator device can manage special events.",
    );
  }

  const rows = await db.system.special_events.list({ where: { eventUid }, limit: 1 });
  const existing = rows[0];
  if (!existing) {
    return mobileError(404, "not_found", "Special event not found.");
  }

  await db.system.special_events.purge(existing.id);
  return mobileJson(200, { success: true });
}

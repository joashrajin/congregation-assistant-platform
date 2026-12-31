import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  isAdminRoleKind,
  isCoordinatorRole,
  requireAdminDevice,
  roleLabelForRoleKind,
  sortParticipantsByName,
} from "../../../../../lib/mobile-admin-pairing";
import { defaultPlanForParticipant } from "../../../../../lib/mobile-auth";
import { mobileError, mobileJson } from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireAdminDevice(
    request,
    db,
    "GET",
    "/clm-mobile/v1/mobile/pairing-targets",
    ["schedule:read", "session:self"],
    "Only a Coordinator can pair a phone for another person.",
  );
  if (!auth.ok || !auth.device) {
    return auth.response!;
  }
  const caller = auth.device;

  if (!isCoordinatorRole(caller.participantRoleKind)) {
    return mobileError(
      403,
      "forbidden",
      "Only a Coordinator can pair a phone for another person.",
    );
  }

  const rows = await db.system.participants.list({
    where: { active: true },
    limit: 500,
  });
  const sorted = sortParticipantsByName(rows);
  const targets: Record<string, unknown>[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const p = sorted[i];
    if (!p || p.id === caller.participantRowId) continue;
    if (!isAdminRoleKind(p.roleKind)) continue;
    const plan = defaultPlanForParticipant(p.roleKind, "android");
    targets.push({
      userId: p.id,
      displayName: p.displayName,
      roleLabel: roleLabelForRoleKind(p.roleKind),
      available: true,
      reason: null,
      linked: true,
      scopes: plan.scopes,
    });
  }

  return mobileJson(200, targets);
}

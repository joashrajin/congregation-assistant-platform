import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../lib/mobile-http";
import { canManageTerritories } from "../../../../lib/mobile-care-and-witnessing";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/territory-servant",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManageTerritories(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Territory management requires territory servant access.");
  }
  const [cards, requests] = await Promise.all([
    db.system.territories.list({ limit: 300 }),
    db.system.territory_requests.list({ where: { status: "open" }, limit: 100 }),
  ]);

  return mobileJson(200, {
    contractVersion: 1,
    cards: cards.map((t) => ({
      id: t.territoryUid,
      code: t.code,
      label: t.label,
      category: t.category,
      assigneeName: t.assigneeName ?? null,
      checkedOutDate: t.checkedOutDate ?? null,
      dueDate: t.dueDate ?? null,
      lastWorkedDate: t.lastWorkedDate ?? null,
    })),
    openRequests: requests.map((r) => ({
      id: r.requestUid,
      participantName: r.participantName,
      territoryId: r.territoryUid ?? null,
      note: r.note,
      status: r.status,
    })),
  });
}

import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileJson, requireMobileAuth } from "../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/my-territories",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const [cards, requests] = await Promise.all([
    db.system.territories.list({
      where: { assigneeParticipantId: device.participantRowId },
      limit: 50,
    }),
    db.system.territory_requests.list({
      where: { participantId: device.participantRowId },
      limit: 50,
    }),
  ]);

  return mobileJson(200, {
    contractVersion: 1,
    territories: cards.map((t) => ({
      id: t.territoryUid,
      code: t.code,
      label: t.label,
      category: t.category,
      checkedOutDate: t.checkedOutDate ?? null,
      dueDate: t.dueDate ?? null,
      lastWorkedDate: t.lastWorkedDate ?? null,
      notes: t.notes ?? "",
    })),
    requests: requests.map((r) => ({
      id: r.requestUid,
      territoryId: r.territoryUid ?? null,
      note: r.note,
      status: r.status,
      decidedAt: r.decidedAt ?? null,
    })),
  });
}

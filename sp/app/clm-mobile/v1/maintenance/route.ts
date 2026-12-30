import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { slugifyPeerId } from "../../../../lib/hall-bridge";
import { buildHallCongregations } from "../../../../lib/mobile-hall-duties";
import {
  MAINTENANCE_CATEGORIES,
  computeDueCards,
  formatMaintenanceAssignment,
  formatMaintenanceCard,
  type MaintenanceCardRowLike,
} from "../../../../lib/mobile-maintenance";
import { authenticateMobileRequest, mobileError, mobileJson } from "../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateMobileRequest({
    method: "GET",
    routePath: "/clm-mobile/v1/maintenance",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
    requiredScopes: ["assignments:self", "schedule:read", "session:self"],
  });
  const device = auth.device;
  if (!auth.ok || !device) {
    return auth.error ?? mobileError(401, "mobile_auth_failed", "Unauthorized");
  }

  const [settingsRows, cardRows, assignmentRows, peerRows] = await Promise.all([
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.hall_bridge_cards.list({ orderBy: { sortOrder: "asc" }, limit: 100 }),
    db.system.hall_bridge_assignments.list({ orderBy: { scheduledMonth: "desc" }, limit: 200 }),
    db.system.hall_bridge_peers.list({ limit: 20 }),
  ]);

  const settings = settingsRows[0];
  const ownCongName = settings ? settings.congregationName : "Our congregation";
  const ownPeerId = settings ? slugifyPeerId(settings.congregationName) : "partner-cong";
  const congIndex = buildHallCongregations(peerRows, ownPeerId);
  const currentMonth = new Date().toISOString().slice(0, 7);
  const isManager = device.mode === "admin";

  const cardsById: Record<string, MaintenanceCardRowLike> = {};
  const cardsOut: unknown[] = [];
  for (let i = 0; i < cardRows.length; i += 1) {
    const row = cardRows[i];
    if (!row) continue;
    cardsById[`c:${row.bridgeCardId}`] = row;
    cardsOut.push(formatMaintenanceCard(row, congIndex, ownPeerId));
  }

  const myAssignments: unknown[] = [];
  const managedAssignments: unknown[] = [];
  for (let i = 0; i < assignmentRows.length; i += 1) {
    const row = assignmentRows[i];
    if (!row) continue;
    const cardKey = `c:${row.bridgeCardId}`;
    const cardRow = Object.hasOwn(cardsById, cardKey) ? (cardsById[cardKey] ?? null) : null;
    const formatted = formatMaintenanceAssignment(row, cardRow, {
      ownPeerId,
      ownCongName,
      isManager,
      congIndex,
    });
    const isOpen = row.status === "assigned" || row.status === "in_progress";
    if (row.holderPeerId === ownPeerId && isOpen) {
      myAssignments.push(formatted);
    }
    if (isManager && row.status !== "cancelled") {
      managedAssignments.push(formatted);
    }
  }

  const congregationsOut: { id: number; name: string }[] = [];
  for (let i = 0; i < congIndex.items.length; i += 1) {
    const c = congIndex.items[i];
    if (c) {
      congregationsOut.push({ id: c.id, name: c.name });
    }
  }

  const dueCards = isManager ? computeDueCards(cardRows, assignmentRows, currentMonth) : [];

  return mobileJson(200, {
    currentMonth,
    isManager,
    canPickHelperNames: false,
    contacts: {
      khcId: null,
      khcName: null,
      khcActive: false,
      assistantId: null,
      assistantName: null,
      assistantActive: false,
      updatedAt: settings ? settings.updatedAt : null,
    },
    categories: MAINTENANCE_CATEGORIES,
    congregations: congregationsOut,
    myAssignments,
    dueCards,
    managedAssignments,
    openRequests: [] as unknown[],
    cards: cardsOut,
  });
}

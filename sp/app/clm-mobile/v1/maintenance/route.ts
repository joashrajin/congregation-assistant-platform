import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { slugifyPeerId } from "../../../../lib/hall-bridge";
import { buildHallCongregations } from "../../../../lib/mobile-hall-duties";
import {
  MAINTENANCE_CATEGORIES,
  computeDueCards,
  formatMaintenanceAssignment,
  formatMaintenanceCard,
  type FormattedMaintenanceCard,
} from "../../../../lib/mobile-maintenance";
import { mobileJson, requireMobileAuth } from "../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/maintenance",
    requiredScopes: ["assignments:self", "schedule:read", "session:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  const isManager = device.mode === "admin";

  const [settingsRows, cardRows, peerRows, managerAssignmentRows] = await Promise.all([
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.hall_bridge_cards.list({ orderBy: { sortOrder: "asc" }, limit: 100 }),
    db.system.hall_bridge_peers.list({ limit: 20 }),
    isManager
      ? db.system.hall_bridge_assignments.list({ orderBy: { scheduledMonth: "desc" }, limit: 200 })
      : Promise.resolve(null),
  ]);

  const settings = settingsRows[0];
  const ownCongName = settings ? settings.congregationName : "Our congregation";
  const ownPeerId = settings ? slugifyPeerId(settings.congregationName) : "partner-cong";

  const assignmentRows =
    managerAssignmentRows !== null
      ? managerAssignmentRows
      : await db.system.hall_bridge_assignments.list({
          where: {
            holderPeerId: ownPeerId,
            status: { in: ["assigned", "in_progress"] },
          },
          orderBy: { scheduledMonth: "desc" },
          limit: 200,
        });

  const congIndex = buildHallCongregations(peerRows, ownPeerId);
  const currentMonth = new Date().toISOString().slice(0, 7);

  const formattedCardsById: Record<string, FormattedMaintenanceCard> = {};
  const scheduledMonthsByCardKey: Record<string, number[]> = {};
  const cardsOut: FormattedMaintenanceCard[] = [];
  for (let i = 0; i < cardRows.length; i += 1) {
    const row = cardRows[i];
    if (!row) continue;
    const cardKey = `c:${row.bridgeCardId}`;
    const formattedCard = formatMaintenanceCard(row, congIndex, ownPeerId);
    formattedCardsById[cardKey] = formattedCard;
    scheduledMonthsByCardKey[cardKey] = formattedCard.scheduledMonths;
    cardsOut.push(formattedCard);
  }

  const myAssignments: unknown[] = [];
  const managedAssignments: unknown[] = [];
  for (let i = 0; i < assignmentRows.length; i += 1) {
    const row = assignmentRows[i];
    if (!row) continue;
    const isOpen = row.status === "assigned" || row.status === "in_progress";
    const includeInMy = row.holderPeerId === ownPeerId && isOpen;
    const includeInManaged = isManager && row.status !== "cancelled";
    if (!includeInMy && !includeInManaged) continue;

    const cardKey = `c:${row.bridgeCardId}`;
    const parsedCard = Object.hasOwn(formattedCardsById, cardKey)
      ? (formattedCardsById[cardKey] ?? null)
      : null;
    const formatted = formatMaintenanceAssignment(row, null, {
      ownPeerId,
      ownCongName,
      isManager,
      congIndex,
      parsedCard,
    });
    if (includeInMy) {
      myAssignments.push(formatted);
    }
    if (includeInManaged) {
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

  const dueCards = isManager
    ? computeDueCards(cardRows, assignmentRows, currentMonth, scheduledMonthsByCardKey)
    : [];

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

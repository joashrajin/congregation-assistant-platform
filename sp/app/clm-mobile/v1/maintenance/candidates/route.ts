import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { slugifyPeerId } from "../../../../../lib/hall-bridge";
import { buildHallCongregations } from "../../../../../lib/mobile-hall-duties";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/maintenance/candidates",
    requiredScopes: ["assignments:self", "schedule:read", "session:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (device.mode !== "admin") {
    return mobileError(
      403,
      "forbidden",
      "Only an administrator can view maintenance assignment candidates.",
    );
  }

  const [settingsRows, participants, peerRows] = await Promise.all([
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.participants.list({
      where: { active: true },
      orderBy: { displayName: "asc" },
      limit: 500,
      columns: { participantUid: true, displayName: true, roleKind: true, groupLabel: true },
    }),
    db.system.hall_bridge_peers.list({ limit: 20 }),
  ]);

  const settings = settingsRows[0];
  const ownCongName = settings ? settings.congregationName : "Our congregation";
  const ownPeerId = settings ? slugifyPeerId(settings.congregationName) : "partner-cong";
  const congIndex = buildHallCongregations(peerRows, ownPeerId);

  const candidates: {
    participantId: string;
    displayName: string;
    roleKind: string;
    groupLabel: string | null;
  }[] = [];
  for (let i = 0; i < participants.length; i += 1) {
    const p = participants[i];
    if (!p) continue;
    candidates.push({
      participantId: p.participantUid,
      displayName: p.displayName,
      roleKind: p.roleKind,
      groupLabel: p.groupLabel ?? null,
    });
  }

  return mobileJson(200, {
    ownCongregation: { peerId: ownPeerId, name: ownCongName },
    congregations: congIndex.items.map((c) => ({
      id: c.id,
      peerId: c.peerId,
      name: c.name,
    })),
    participants: candidates,
  });
}

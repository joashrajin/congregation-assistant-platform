import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileJson, requireMobileAuth } from "../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/hall-duties",
    requiredScopes: ["schedule:read", "session:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;

  const fromParam = (request.query.get("from") ?? "").trim();
  const [dutyRows, peerRows] = await Promise.all([
    db.system.hall_bridge_duties.list({ orderBy: { weekStart: "asc" }, limit: 200 }),
    db.system.hall_bridge_peers.list({ limit: 20 }),
  ]);

  const peerNames: Record<string, string> = {};
  for (let i = 0; i < peerRows.length; i += 1) {
    const p = peerRows[i];
    if (p && !p.revokedAt) {
      peerNames[p.peerId] = p.displayName;
    }
  }

  const byWeek: Record<
    string,
    {
      weekStart: string;
      cleaning: { holderPeerId: string; label: string; localGroupLabel: string | null } | null;
      gardening: { holderPeerId: string; label: string; localGroupLabel: string | null } | null;
    }
  > = {};

  const weekOrder: string[] = [];
  for (let i = 0; i < dutyRows.length; i += 1) {
    const row = dutyRows[i];
    if (!row) continue;
    if (fromParam !== "" && row.weekStart < fromParam) continue;
    const existingBucket = byWeek[row.weekStart];
    const targetBucket: {
      weekStart: string;
      cleaning: { holderPeerId: string; label: string; localGroupLabel: string | null } | null;
      gardening: { holderPeerId: string; label: string; localGroupLabel: string | null } | null;
    } = existingBucket
      ? existingBucket
      : {
          weekStart: row.weekStart,
          cleaning: null,
          gardening: null,
        };
    if (!existingBucket) {
      byWeek[row.weekStart] = targetBucket;
      weekOrder.push(row.weekStart);
    }
    const label = row.localGroupLabel ?? peerNames[row.holderPeerId] ?? row.holderPeerId;
    const entry = {
      holderPeerId: row.holderPeerId,
      label,
      localGroupLabel: row.localGroupLabel ?? null,
    };
    if (row.duty === "cleaning") {
      targetBucket.cleaning = entry;
    } else {
      targetBucket.gardening = entry;
    }
  }

  const weeksOut: unknown[] = [];
  for (let i = 0; i < weekOrder.length; i += 1) {
    const key = weekOrder[i];
    if (typeof key === "string") {
      const bucket = byWeek[key];
      if (bucket) {
        weeksOut.push(bucket);
      }
    }
  }

  return mobileJson(200, {
    from: fromParam !== "" ? fromParam : (weekOrder[0] ?? new Date().toISOString().slice(0, 10)),
    weeks: weeksOut,
    canEdit: device.mode === "admin",
  });
}

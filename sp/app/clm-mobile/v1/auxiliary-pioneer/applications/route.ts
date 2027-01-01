import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../lib/mobile-http";
import { canDecideAuxiliaryPioneer } from "../../../../../lib/mobile-pioneers";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/auxiliary-pioneer/applications",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canDecideAuxiliaryPioneer(device.mode, device.participantRoleKind)) {
    return mobileError(
      403,
      "auxiliary_pioneer_forbidden",
      "Only Coordinator, Secretary, or Service Overseer can review applications.",
    );
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const currentYear = Number.parseInt(todayIso.slice(0, 4), 10);
  const currentMonth = Number.parseInt(todayIso.slice(5, 7), 10);

  const [apps, participants] = await Promise.all([
    db.system.auxiliary_pioneer_applications.list({ limit: 200 }),
    db.system.participants.list({ limit: 500 }),
  ]);

  const nameById: Record<string, string> = {};
  for (let i = 0; i < participants.length; i += 1) {
    const p = participants[i];
    if (!p) continue;
    nameById[String(p.id)] = p.displayName;
  }

  const open: unknown[] = [];
  const recent: unknown[] = [];
  for (let i = 0; i < apps.length; i += 1) {
    const a = apps[i];
    if (!a) continue;
    const pKey = String(a.participantId);
    const participantName = Object.hasOwn(nameById, pKey)
      ? (nameById[pKey] ?? "Publisher")
      : "Publisher";
    const isOwn = a.participantId === device.participantRowId;
    if (a.status === "open") {
      if (a.year < currentYear || (a.year === currentYear && a.month < currentMonth)) continue;
      const item: Record<string, unknown> = {
        id: a.applicationUid,
        participantName,
        year: a.year,
        month: a.month,
        continuous: a.continuous,
        status: a.status,
      };
      if (isOwn) {
        item.own = true;
      }
      open.push(item);
    } else if (a.status === "approved" || a.status === "declined") {
      recent.push({
        id: a.applicationUid,
        participantName,
        year: a.year,
        month: a.month,
        continuous: a.continuous,
        status: a.status,
        decidedByName: a.decidedByName ?? null,
        decidedAt: a.decidedAt ?? null,
      });
    }
  }

  return mobileJson(200, {
    contractVersion: 1,
    today: todayIso,
    open,
    recent,
  });
}

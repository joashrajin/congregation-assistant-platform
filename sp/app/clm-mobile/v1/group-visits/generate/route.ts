import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";
import { addDaysIso, canManageMinistrySchedules } from "../../../../../lib/mobile-ministry";
import { isValidIsoDate } from "../../../../../lib/mobile-pioneers";
import { generateUid } from "../../../../../lib/mobile-requests";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/group-visits/generate",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManageMinistrySchedules(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Generating group visits requires authorization.");
  }
  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }
  const startDate = typeof body.startDate === "string" ? body.startDate.trim() : "";
  const intervalDaysRaw = typeof body.intervalDays === "number" ? Math.floor(body.intervalDays) : 7;
  const intervalDays = intervalDaysRaw >= 1 && intervalDaysRaw <= 90 ? intervalDaysRaw : 7;
  const groupsRaw = body.groups;
  const groups: string[] = [];
  if (Array.isArray(groupsRaw)) {
    const items = groupsRaw as unknown[];
    for (let i = 0; i < items.length; i += 1) {
      const entry = items[i];
      if (typeof entry === "string" && entry.trim() !== "") {
        groups.push(entry.trim().slice(0, 60));
      }
    }
  }
  if (!isValidIsoDate(startDate) || groups.length === 0) {
    return mobileError(
      400,
      "invalid_request",
      "Valid startDate and non-empty groups list are required.",
    );
  }

  const created: unknown[] = [];
  const nowIso = new Date().toISOString();
  for (let i = 0; i < groups.length; i += 1) {
    const groupLabel = groups[i];
    if (!groupLabel) continue;
    const visitDate = addDaysIso(startDate, i * intervalDays);
    const visitUid = generateUid("gv");
    await db.system.group_visits.create({
      visitUid,
      groupLabel,
      visitDate,
      status: "scheduled",
      updatedAt: nowIso,
    });
    created.push({ id: visitUid, groupLabel, visitDate, status: "scheduled" });
  }

  return mobileJson(201, { created });
}

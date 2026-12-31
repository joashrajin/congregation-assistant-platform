import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileJson, requireMobileAuth } from "../../../../lib/mobile-http";
import { canManageMinistrySchedules } from "../../../../lib/mobile-ministry";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/field-service-meetings",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const [arrangements, dates] = await Promise.all([
    db.system.field_service_arrangements.list({ where: { active: true }, limit: 100 }),
    db.system.field_service_dates.list({ limit: 300 }),
  ]);

  return mobileJson(200, {
    contractVersion: 1,
    canManage: canManageMinistrySchedules(device.mode, device.participantRoleKind),
    arrangements: arrangements.map((a) => ({
      id: a.arrangementUid,
      groupLabel: a.groupLabel,
      weekday: a.weekday,
      startTime: a.startTime,
      locationLabel: a.locationLabel,
      locationNotes: a.locationNotes ?? null,
      zoomUrl: a.zoomUrl ?? null,
      type: a.meetingType,
    })),
    dates: dates.map((d) => ({
      id: d.dateUid,
      arrangementId: d.arrangementUid,
      date: d.meetingDate,
      status: d.status,
      conductorName: d.conductorName ?? null,
      youConduct: d.conductorParticipantId === device.participantRowId,
      locationOverride: d.locationOverride ?? null,
      notes: d.notes ?? null,
    })),
  });
}

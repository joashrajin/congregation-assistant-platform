import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../lib/mobile-http";
import { canDecideAuxiliaryPioneer } from "../../../../../lib/mobile-pioneers";
import { canDecideNoticeProposals, canManageAssignmentNotices } from "../../../../../lib/mobile-requests";
import { canManageEmergency } from "../../../../../lib/mobile-care-and-witnessing";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/overview/admin",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (device.mode !== "admin" && !canManageAssignmentNotices(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Admin overview requires an administrator device.");
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const canAux = canDecideAuxiliaryPioneer(device.mode, device.participantRoleKind);
  const canProposals = canDecideNoticeProposals(device.mode, device.participantRoleKind);
  const canEmerg = canManageEmergency(device.mode, device.participantRoleKind);

  const [
    [
      openAssignmentNoticesCount,
      waitingProposalsCount,
      openAuxAppsCount,
      openTerritoryRequestsCount,
    ],
    [openEmergencyDeletesCount, upcomingEvents, activeNoticesCount],
  ] = await Promise.all([
    Promise.all([
      db.system.assignment_notices.count({ where: { status: "open" } }),
      canProposals
        ? db.system.notice_proposals.count({ where: { status: "waiting" } })
        : Promise.resolve(0),
      canAux
        ? db.system.auxiliary_pioneer_applications.count({ where: { status: "open" } })
        : Promise.resolve(0),
      db.system.territory_requests.count({ where: { status: "open" } }),
    ]),
    Promise.all([
      canEmerg
        ? db.system.emergency_deletion_requests.count({ where: { status: "open" } })
        : Promise.resolve(0),
      db.system.special_events.list({
        where: { endDate: { gte: todayIso } },
        limit: 20,
        columns: {
          eventUid: true,
          eventType: true,
          label: true,
          startDate: true,
          endDate: true,
        },
      }),
      db.system.notices.count({ where: { turnedOffAt: { isNull: true } } }),
    ]),
  ]);

  return mobileJson(200, {
    contractVersion: 1,
    today: todayIso,
    counts: {
      publisherRequests: openAssignmentNoticesCount,
      noticeProposals: waitingProposalsCount,
      auxiliaryPioneerApplications: openAuxAppsCount,
      territoryRequests: openTerritoryRequestsCount,
      emergencyDeletionRequests: openEmergencyDeletesCount,
      activeNotices: activeNoticesCount,
      upcomingEvents: upcomingEvents.length,
    },
    upcomingEvents: upcomingEvents.map((ev) => ({
      id: ev.eventUid,
      type: ev.eventType,
      label: ev.label,
      startDate: ev.startDate,
      endDate: ev.endDate,
    })),
    capabilities: {
      canDecideAuxiliaryPioneer: canAux,
      canDecideNoticeProposals: canProposals,
      canManageEmergency: canEmerg,
    },
  });
}

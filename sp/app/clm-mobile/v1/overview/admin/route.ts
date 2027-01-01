import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../lib/mobile-http";
import { canDecideAuxiliaryPioneer } from "../../../../../lib/mobile-pioneers";
import {
  canDecideNoticeProposals,
  canManageAssignmentNotices,
} from "../../../../../lib/mobile-requests";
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
  if (
    device.mode !== "admin" &&
    !canManageAssignmentNotices(device.mode, device.participantRoleKind)
  ) {
    return mobileError(403, "forbidden", "Admin overview requires an administrator device.");
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const [
    openAssignmentNotices,
    waitingProposals,
    openAuxApps,
    openTerritoryRequests,
    openEmergencyDeletes,
    upcomingEvents,
    activeNoticesRaw,
  ] = await Promise.all([
    db.system.assignment_notices.list({ where: { status: "open" }, limit: 100 }),
    db.system.notice_proposals.list({ where: { status: "waiting" }, limit: 100 }),
    db.system.auxiliary_pioneer_applications.list({ where: { status: "open" }, limit: 100 }),
    db.system.territory_requests.list({ where: { status: "open" }, limit: 100 }),
    db.system.emergency_deletion_requests.list({ where: { status: "open" }, limit: 100 }),
    db.system.special_events.list({ where: { endDate: { gte: todayIso } }, limit: 20 }),
    db.system.notices.list({ limit: 100 }),
  ]);
  const activeNotices = activeNoticesRaw.filter((n) => !n.turnedOffAt);

  const canAux = canDecideAuxiliaryPioneer(device.mode, device.participantRoleKind);
  const canProposals = canDecideNoticeProposals(device.mode, device.participantRoleKind);
  const canEmerg = canManageEmergency(device.mode, device.participantRoleKind);

  return mobileJson(200, {
    contractVersion: 1,
    today: todayIso,
    counts: {
      publisherRequests: openAssignmentNotices.length,
      noticeProposals: canProposals ? waitingProposals.length : 0,
      auxiliaryPioneerApplications: canAux ? openAuxApps.length : 0,
      territoryRequests: openTerritoryRequests.length,
      emergencyDeletionRequests: canEmerg ? openEmergencyDeletes.length : 0,
      activeNotices: activeNotices.length,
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

import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../../../../lib/mobile-http";
import {
  canDecideAuxiliaryPioneer,
  isAuxiliaryMonthPassed,
} from "../../../../../../../lib/mobile-pioneers";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/auxiliary-pioneer/applications/${id}/approve`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canDecideAuxiliaryPioneer(device.mode, device.participantRoleKind)) {
    return mobileError(
      403,
      "auxiliary_pioneer_forbidden",
      "Only Coordinator, Secretary, or Service Overseer can approve applications.",
    );
  }
  const rows = await db.system.auxiliary_pioneer_applications.list({
    where: { applicationUid: id },
    limit: 1,
  });
  const app = rows[0];
  if (!app) {
    return mobileError(404, "not_found", "Application not found.");
  }
  if (app.participantId === device.participantRowId) {
    return mobileError(
      403,
      "auxiliary_pioneer_own_application",
      "You cannot approve your own application.",
    );
  }
  const todayIso = new Date().toISOString().slice(0, 10);
  if (isAuxiliaryMonthPassed(app.year, app.month, todayIso)) {
    return mobileError(409, "auxiliary_pioneer_month_passed", "That month has already passed.");
  }
  const [applicant, profileRows] = await Promise.all([
    db.system.participants.get(app.participantId),
    db.system.pioneer_profiles.list({
      where: { participantId: app.participantId },
      limit: 1,
    }),
  ]);
  if (!applicant || !applicant.active) {
    return mobileError(409, "auxiliary_pioneer_not_eligible", "Applicant is no longer active.");
  }
  const existingProfile = profileRows[0];
  const pioneerStatus = existingProfile ? existingProfile.status : "none";
  if (pioneerStatus === "regular" || pioneerStatus === "special") {
    return mobileError(409, "auxiliary_pioneer_not_eligible", "Applicant is already a pioneer.");
  }

  const nowIso = new Date().toISOString();
  await db.system.auxiliary_pioneer_applications.update(app.id, {
    status: "approved",
    decidedByParticipantId: device.participantRowId,
    decidedByName: device.participantDisplayName,
    decidedAt: nowIso,
  });

  const currentYear = Number.parseInt(todayIso.slice(0, 4), 10);
  const currentMonth = Number.parseInt(todayIso.slice(5, 7), 10);
  const isCurrentMonth = app.year === currentYear && app.month === currentMonth;

  if (app.continuous && isCurrentMonth) {
    if (existingProfile) {
      await db.system.pioneer_profiles.update(existingProfile.id, {
        status: "auxiliary_continuous",
        updatedAt: nowIso,
      });
    } else {
      await db.system.pioneer_profiles.create({
        participantId: applicant.id,
        status: "auxiliary_continuous",
        updatedAt: nowIso,
      });
    }
    return mobileJson(200, {
      id: app.applicationUid,
      status: "approved",
      continuousSet: true,
    });
  }
  if (app.continuous && !isCurrentMonth) {
    return mobileJson(200, {
      id: app.applicationUid,
      status: "approved",
      continuousPending: true,
    });
  }

  return mobileJson(200, {
    id: app.applicationUid,
    status: "approved",
  });
}

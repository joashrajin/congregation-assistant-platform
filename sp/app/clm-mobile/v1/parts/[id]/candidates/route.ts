import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { hasId, type IdMembershipMap } from "../../../../../../lib/collections";
import {
  computeSameWeekConflictToken,
  isValidIsoDate,
} from "../../../../../../lib/mobile-auth";
import {
  authenticateMobileRequest,
  mobileError,
  mobileJson,
} from "../../../../../../lib/mobile-http";

const PART_UID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const partUid = (request.params.id ?? "").trim();
  const routePath = `/clm-mobile/v1/parts/${partUid}/candidates`;

  const auth = await authenticateMobileRequest({
    method: "GET",
    routePath,
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
    requiredScopes: ["schedule:candidates"],
  });
  const device = auth.device;
  if (!auth.ok || !device) {
    return auth.error ?? mobileError(401, "mobile_auth_failed", "Unauthorized");
  }

  if (device.mode !== "admin") {
    return mobileError(
      403,
      "forbidden",
      "Only administrator devices can view assignment candidates.",
    );
  }

  if (!PART_UID_PATTERN.test(partUid)) {
    return mobileError(400, "invalid_request", "Invalid meeting part ID.");
  }

  const roleParam = (request.query.get("role") ?? "assignee").trim();
  if (roleParam !== "chairman" && roleParam !== "assignee" && roleParam !== "assistant") {
    return mobileError(400, "invalid_role", "Unsupported assignment role.");
  }
  const includeSameWeekConflicts =
    (request.query.get("includeSameWeekConflicts") ?? "").trim() === "1";

  const partRows = await db.system.meeting_parts.list({ where: { partUid }, limit: 1 });
  const part = partRows[0];
  if (!part) {
    return mobileError(404, "not_found", "Meeting part not found.");
  }

  const week = await db.system.meeting_weeks.get(part.weekId);
  if (!week) {
    return mobileError(404, "not_found", "Meeting week not found.");
  }

  const targetDate = week.meetingDate;
  const targetMs = isValidIsoDate(targetDate)
    ? Date.parse(`${targetDate}T00:00:00.000Z`)
    : NaN;
  const prevWindowStartDate = Number.isFinite(targetMs)
    ? new Date(targetMs - 10 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    : targetDate;

  const [allWeeks, activeParticipants] = await Promise.all([
    db.system.meeting_weeks.list({
      where: {
        meetingDate: { gte: prevWindowStartDate, lt: targetDate },
        cancelled: false,
      },
      orderBy: { meetingDate: "asc" },
      limit: 200,
    }),
    db.system.participants.list({
      where: { active: true },
      orderBy: { displayName: "asc" },
      limit: 500,
    }),
  ]);

  const prevWeekIds: IdMembershipMap = {};
  const targetWeekIds: number[] = [week.id];
  if (Number.isFinite(targetMs)) {
    for (let i = 0; i < allWeeks.length; i += 1) {
      const w = allWeeks[i];
      if (!w || w.id === week.id || w.cancelled) continue;
      if (
        w.meetingDate >= prevWindowStartDate &&
        w.meetingDate < targetDate &&
        isValidIsoDate(w.meetingDate)
      ) {
        prevWeekIds[String(w.id)] = true;
        if (!targetWeekIds.includes(w.id)) {
          targetWeekIds.push(w.id);
        }
      }
    }
  }

  const allParts = await db.system.meeting_parts.list({
    where: { weekId: { in: targetWeekIds } },
    limit: 1500,
  });

  const workedPrevIds: IdMembershipMap = {};
  const sameWeekConflictIds: IdMembershipMap = {};
  const editingAssistant = roleParam === "assistant";

  for (let i = 0; i < allParts.length; i += 1) {
    const p = allParts[i];
    if (!p) continue;

    if (hasId(prevWeekIds, p.weekId)) {
      if (p.assignedParticipantId !== null) {
        workedPrevIds[String(p.assignedParticipantId)] = true;
      }
      if (p.assistantParticipantId !== null) {
        workedPrevIds[String(p.assistantParticipantId)] = true;
      }
    }

    if (p.weekId === week.id) {
      const skipPrimary = p.id === part.id && !editingAssistant;
      const skipAssistant = p.id === part.id && editingAssistant;
      if (!skipPrimary && p.assignedParticipantId !== null) {
        sameWeekConflictIds[String(p.assignedParticipantId)] = true;
      }
      if (!skipAssistant && p.assistantParticipantId !== null) {
        sameWeekConflictIds[String(p.assistantParticipantId)] = true;
      }
    }
  }

  const candidatesOut: unknown[] = [];
  for (let i = 0; i < activeParticipants.length; i += 1) {
    const person = activeParticipants[i];
    if (!person) continue;
    const hasConflict = hasId(sameWeekConflictIds, person.id);
    if (hasConflict && !includeSameWeekConflicts) {
      continue;
    }
    const conflictToken = hasConflict
      ? computeSameWeekConflictToken(
          week.weekUid,
          part.partUid,
          person.participantUid,
          week.rowVersion,
          device.tokenKey,
        )
      : null;

    candidatesOut.push({
      id: person.participantUid,
      displayName: person.displayName,
      workedPreviousWeek: hasId(workedPrevIds, person.id),
      groupId: null,
      sameWeekConflict: hasConflict,
      sameWeekConflictToken: conflictToken,
      onSupportRoster: false,
    });
  }

  return mobileJson(200, { candidates: candidatesOut });
}

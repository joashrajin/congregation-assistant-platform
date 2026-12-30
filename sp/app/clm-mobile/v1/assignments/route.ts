import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  groupByWeekId,
  type GroupedRecords,
  type IndexedMeetingPart,
} from "../../../../lib/collections";
import {
  formatDayLabel,
  isValidIsoDate,
  roleLabelForRole,
} from "../../../../lib/mobile-auth";
import { authenticateMobileRequest, mobileError, mobileJson } from "../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateMobileRequest({
    method: "GET",
    routePath: "/clm-mobile/v1/assignments",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
    requiredScopes: ["assignments:self"],
  });
  const device = auth.device;
  if (!auth.ok || !device) {
    return auth.error ?? mobileError(401, "mobile_auth_failed", "Unauthorized");
  }

  const today = new Date().toISOString().slice(0, 10);
  const fromParam = (request.query.get("from") ?? "").trim();
  const toParam = (request.query.get("to") ?? "").trim();
  const fromDate = fromParam !== "" ? fromParam : today;
  const toDate =
    toParam !== ""
      ? toParam
      : new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  if (!isValidIsoDate(fromDate) || !isValidIsoDate(toDate) || fromDate > toDate) {
    return mobileError(
      400,
      "invalid_date_range",
      "from and to must be valid YYYY-MM-DD dates with from <= to.",
    );
  }

  const [settingsRows, allWeeks] = await Promise.all([
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.meeting_weeks.list({
      where: { meetingDate: { gte: fromDate, lte: toDate } },
      orderBy: { meetingDate: "asc" },
      limit: 100,
    }),
  ]);

  const weekIds: number[] = [];
  for (let i = 0; i < allWeeks.length; i += 1) {
    const week = allWeeks[i];
    if (week) {
      weekIds.push(week.id);
    }
  }

  const allParts =
    weekIds.length > 0
      ? await db.system.meeting_parts.list({
          where: {
            weekId: { in: weekIds },
            OR: [
              { assignedParticipantId: device.participantRowId },
              { assistantParticipantId: device.participantRowId },
            ],
          },
          orderBy: { partNumber: "asc" },
          limit: 1000,
        })
      : [];

  const settings = settingsRows[0];
  const midweekDay = settings ? settings.midweekMeetingDay : "thursday";
  const weekendDay = settings ? settings.weekendMeetingDay : "sunday";
  const midweekLabel = formatDayLabel(midweekDay);
  const weekendLabel = formatDayLabel(weekendDay);
  const publicTalkLabel = settings ? settings.publicTalkLabel : "Public talk";

  const partsByWeekId = groupByWeekId(allParts) as GroupedRecords<IndexedMeetingPart>;
  const emptyParts: IndexedMeetingPart[] = [];

  const assignmentsOut: unknown[] = [];
  for (let i = 0; i < allWeeks.length; i += 1) {
    const week = allWeeks[i];
    if (!week) continue;
    if (week.meetingDate < fromDate || week.meetingDate > toDate) {
      continue;
    }

    const weekParts = partsByWeekId[String(week.id)] ?? emptyParts;
    for (let j = 0; j < weekParts.length; j += 1) {
      const part = weekParts[j];
      if (!part) continue;

      if (part.assignedParticipantId === device.participantRowId) {
        const primaryRole = part.partType === "chairman" ? "chairman" : "assignee";
        assignmentsOut.push({
          weekId: week.weekUid,
          meetingDate: week.meetingDate,
          cancelled: week.cancelled,
          partId: part.partUid,
          section: part.section,
          partNumber: part.partNumber,
          title: part.title,
          role: primaryRole,
          assignmentId: `${part.partUid}-primary`,
          roleLabel: roleLabelForRole(primaryRole),
          nominalMeetingDate: week.meetingDate,
          circuitVisit: week.circuitVisit,
          rescheduled: week.rescheduled,
        });
      }

      if (part.assistantParticipantId === device.participantRowId) {
        assignmentsOut.push({
          weekId: week.weekUid,
          meetingDate: week.meetingDate,
          cancelled: week.cancelled,
          partId: part.partUid,
          section: part.section,
          partNumber: part.partNumber,
          title: part.title,
          role: "assistant",
          assignmentId: `${part.partUid}-assistant`,
          roleLabel: roleLabelForRole("assistant"),
          nominalMeetingDate: week.meetingDate,
          circuitVisit: week.circuitVisit,
          rescheduled: week.rescheduled,
        });
      }
    }
  }

  return mobileJson(200, {
    contractVersion: 2,
    from: fromDate,
    to: toDate,
    terminology: {
      midweekMeetingDay: midweekDay,
      midweekMeetingDayLabel: midweekLabel,
      midweekMeetingLabel: `${midweekLabel} meeting`,
      weekendMeetingDay: weekendDay,
      weekendMeetingDayLabel: weekendLabel,
      weekendMeetingLabel: `${weekendLabel} meeting`,
      publicTalkLabel,
    },
    assignments: assignmentsOut,
    supportAssignments: [],
    serviceAssignments: [],
    publicTalkAssignments: [],
    fieldServiceMeetings: [],
    shepherdingVisits: [],
    groupVisits: [],
    awayTalkAssignments: [],
    specialEvents: [],
  });
}

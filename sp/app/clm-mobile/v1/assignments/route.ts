import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  groupByWeekId,
  type GroupedRecords,
  type IndexedMeetingPart,
} from "../../../../lib/collections";
import { roleLabelForRole } from "../../../../lib/mobile-auth";
import {
  buildMobileTerminology,
  mobileError,
  mobileJson,
  parseMobileDateRange,
  requireMobileAuth,
} from "../../../../lib/mobile-http";
import { addDaysIso } from "../../../../lib/mobile-hall-duties";
import {
  SPECIAL_EVENT_OVERVIEW_DAYS,
  filterOverviewEvents,
} from "../../../../lib/mobile-special-events";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/assignments",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  const query = auth.query!;

  const dateRange = parseMobileDateRange(query);
  const range = dateRange.range;
  if (!dateRange.ok || !range) {
    return (
      dateRange.error ??
      mobileError(
        400,
        "invalid_date_range",
        "from and to must be valid YYYY-MM-DD dates with from <= to.",
      )
    );
  }
  const { today, fromDate, toDate } = range;
  const overviewEnd = addDaysIso(today, SPECIAL_EVENT_OVERVIEW_DAYS);

  const [settingsRows, allWeeks, specialEventRows] = await Promise.all([
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.meeting_weeks.list({
      where: { meetingDate: { gte: fromDate, lte: toDate } },
      orderBy: { meetingDate: "asc" },
      limit: 100,
    }),
    db.system.special_events.list({
      where: { startDate: { lte: overviewEnd }, endDate: { gte: today } },
      orderBy: { startDate: "asc" },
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

  const terminology = buildMobileTerminology(settingsRows[0]);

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
    terminology,
    assignments: assignmentsOut,
    supportAssignments: [],
    serviceAssignments: [],
    publicTalkAssignments: [],
    fieldServiceMeetings: [],
    shepherdingVisits: [],
    groupVisits: [],
    awayTalkAssignments: [],
    specialEvents: filterOverviewEvents(specialEventRows, today),
  });
}

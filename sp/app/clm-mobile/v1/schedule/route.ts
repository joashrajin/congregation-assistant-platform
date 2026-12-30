import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  groupByWeekId,
  type GroupedRecords,
  type IndexedMeetingPart,
} from "../../../../lib/collections";
import { formatDayLabel, isValidIsoDate } from "../../../../lib/mobile-auth";
import { authenticateMobileRequest, mobileError, mobileJson } from "../../../../lib/mobile-http";
import {
  indexParticipantsById,
  lookupParticipantById,
} from "../../../../lib/participant-lookup";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateMobileRequest({
    method: "GET",
    routePath: "/clm-mobile/v1/schedule",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
    requiredScopes: ["schedule:read", "assignments:self"],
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

  const [settingsRows, allWeeks, allParticipants] = await Promise.all([
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.meeting_weeks.list({
      where: { meetingDate: { gte: fromDate, lte: toDate } },
      orderBy: { meetingDate: "asc" },
      limit: 100,
    }),
    db.system.participants.list({ limit: 500 }),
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
          where: { weekId: { in: weekIds } },
          orderBy: { partNumber: "asc" },
          limit: 1000,
        })
      : [];

  const settings = settingsRows[0];
  const congregationName = settings ? settings.congregationName : "Congregation Assistant";
  const timezone = settings ? settings.timezone : "Africa/Johannesburg";
  const midweekDay = settings ? settings.midweekMeetingDay : "thursday";
  const weekendDay = settings ? settings.weekendMeetingDay : "sunday";
  const midweekLabel = formatDayLabel(midweekDay);
  const weekendLabel = formatDayLabel(weekendDay);
  const publicTalkLabel = settings ? settings.publicTalkLabel : "Public talk";

  const participantsById = indexParticipantsById(allParticipants);
  const partsByWeekId = groupByWeekId(allParts) as GroupedRecords<IndexedMeetingPart>;
  const emptyParts: IndexedMeetingPart[] = [];
  const canSwap = device.mode === "admin" && device.scopes.includes("schedule:swap");

  const weeksOut: unknown[] = [];
  for (let i = 0; i < allWeeks.length; i += 1) {
    const week = allWeeks[i];
    if (!week) continue;
    if (week.meetingDate < fromDate || week.meetingDate > toDate) {
      continue;
    }

    const weekEditable = canSwap && !week.cancelled && !week.archived;
    const weekClearable = canSwap && !week.archived;
    let weekReasonCode: string | null = null;
    let weekReason: string | null = null;
    if (!canSwap) {
      weekReasonCode = "device_read_only";
      weekReason = "This connected device has view-only access to meeting assignments.";
    } else if (week.archived) {
      weekReasonCode = "week_archived";
      weekReason = "This meeting week is archived and cannot be edited.";
    } else if (week.cancelled) {
      weekReasonCode = "week_cancelled";
      weekReason = "This meeting week is cancelled.";
    }

    const partsOut: unknown[] = [];
    const weekParts = partsByWeekId[String(week.id)] ?? emptyParts;
    for (let j = 0; j < weekParts.length; j += 1) {
      const part = weekParts[j];
      if (!part) continue;

      const assignments: {
        id: string;
        role: string;
        participantId: string;
        displayName: string;
      }[] = [];
      const assignmentSlots: unknown[] = [];

      const primaryRole = part.partType === "chairman" ? "chairman" : "assignee";
      const primary =
        part.assignedParticipantId !== null
          ? lookupParticipantById(participantsById, part.assignedParticipantId)
          : null;
      let primaryEntry: {
        id: string;
        role: string;
        participantId: string;
        displayName: string;
      } | null = null;
      if (primary) {
        const entry = {
          id: `${part.partUid}-primary`,
          role: primaryRole,
          participantId: primary.participantUid,
          displayName: primary.displayName,
        };
        primaryEntry = entry;
        assignments.push(entry);
      }
      assignmentSlots.push({
        role: primaryRole,
        assignment: primaryEntry,
        canChange: weekEditable,
        canClear: weekClearable && primaryEntry !== null,
        actionReasonCode: weekEditable ? null : weekReasonCode,
        actionReason: weekEditable ? null : weekReason,
      });

      const assistant =
        part.assistantParticipantId !== null
          ? lookupParticipantById(participantsById, part.assistantParticipantId)
          : null;
      let assistantEntry: {
        id: string;
        role: string;
        participantId: string;
        displayName: string;
      } | null = null;
      if (assistant) {
        const entry = {
          id: `${part.partUid}-assistant`,
          role: "assistant",
          participantId: assistant.participantUid,
          displayName: assistant.displayName,
        };
        assistantEntry = entry;
        assignments.push(entry);
      }
      if (part.requiresAssistant || assistantEntry !== null) {
        assignmentSlots.push({
          role: "assistant",
          assignment: assistantEntry,
          canChange: weekEditable,
          canClear: weekClearable && assistantEntry !== null,
          actionReasonCode: weekEditable ? null : weekReasonCode,
          actionReason: weekEditable ? null : weekReason,
        });
      }

      partsOut.push({
        id: part.partUid,
        section: part.section,
        partNumber: part.partNumber,
        title: part.title,
        duration: part.duration,
        partType: part.partType,
        requiresAssistant: part.requiresAssistant,
        delegated: false,
        songNumber: null,
        startTimeOverride: null,
        assignments,
        assignmentSlots,
      });
    }

    weeksOut.push({
      id: week.weekUid,
      weekDate: week.weekDate,
      bibleReading: week.bibleReading,
      nominalMeetingDate: week.meetingDate,
      meetingDate: week.meetingDate,
      weekendDate: week.weekendDate,
      sundayDate: week.weekendDate,
      cancelled: week.cancelled,
      circuitVisit: week.circuitVisit,
      rescheduled: week.rescheduled,
      scheduleMonth: week.scheduleMonth,
      archived: week.archived,
      readOnly: !canSwap,
      canEdit: weekEditable,
      canClear: weekClearable,
      actionReasonCode: weekReasonCode,
      actionReason: weekReason,
      rowVersion: week.rowVersion,
      parts: partsOut,
    });
  }

  return mobileJson(200, {
    contractVersion: 2,
    congregationName,
    from: fromDate,
    to: toDate,
    today,
    timezone,
    terminology: {
      midweekMeetingDay: midweekDay,
      midweekMeetingDayLabel: midweekLabel,
      midweekMeetingLabel: `${midweekLabel} meeting`,
      weekendMeetingDay: weekendDay,
      weekendMeetingDayLabel: weekendLabel,
      weekendMeetingLabel: `${weekendLabel} meeting`,
      publicTalkLabel,
    },
    supportRoles: {
      hallAttendant: {
        label: "Hall attendant",
        enabled: true,
        meetingScope: "both",
      },
      platform: {
        label: "Platform",
        enabled: true,
        meetingScope: "weekend",
      },
    },
    serviceKinds: {
      cart_group: { label: "Cart group", enabled: true },
      weekday_group_lead: { label: "Weekday group lead", enabled: true },
      first_week_afternoon_lead: { label: "First-week afternoon lead", enabled: true },
    },
    canManagePublicTalks: device.scopes.includes("public-talks:swap"),
    canExportPublicTalks: false,
    weeks: weeksOut,
  });
}

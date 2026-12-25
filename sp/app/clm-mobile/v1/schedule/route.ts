import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { formatDayLabel, isValidIsoDate } from "../../../../lib/mobile-auth";
import { authenticateMobileRequest, mobileError, mobileJson } from "../../../../lib/mobile-http";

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

  if (!isValidIsoDate(fromDate) || !isValidIsoDate(toDate)) {
    return mobileError(400, "invalid_date_range", "from and to must be YYYY-MM-DD dates.");
  }

  const [settingsRows, allWeeks, allParts, allParticipants] = await Promise.all([
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.meeting_weeks.list({ orderBy: { meetingDate: "asc" }, limit: 100 }),
    db.system.meeting_parts.list({ orderBy: { partNumber: "asc" }, limit: 1000 }),
    db.system.participants.list({ limit: 500 }),
  ]);

  const settings = settingsRows[0];
  const congregationName = settings ? settings.congregationName : "Congregation Assistant";
  const timezone = settings ? settings.timezone : "Africa/Johannesburg";
  const midweekDay = settings ? settings.midweekMeetingDay : "thursday";
  const weekendDay = settings ? settings.weekendMeetingDay : "sunday";
  const midweekLabel = formatDayLabel(midweekDay);
  const weekendLabel = formatDayLabel(weekendDay);
  const publicTalkLabel = settings ? settings.publicTalkLabel : "Public talk";

  const lookupParticipant = (participantId: number): { uid: string; name: string } | null => {
    for (let i = 0; i < allParticipants.length; i += 1) {
      const p = allParticipants[i];
      if (p && p.id === participantId) {
        return { uid: p.participantUid, name: p.displayName };
      }
    }
    return null;
  };

  const weeksOut: unknown[] = [];
  for (let i = 0; i < allWeeks.length; i += 1) {
    const week = allWeeks[i];
    if (!week) continue;
    if (week.meetingDate < fromDate || week.meetingDate > toDate) {
      continue;
    }

    const partsOut: unknown[] = [];
    for (let j = 0; j < allParts.length; j += 1) {
      const part = allParts[j];
      if (!part || part.weekId !== week.id) continue;

      const assignments: {
        id: string;
        role: string;
        participantId: string;
        displayName: string;
      }[] = [];
      const assignmentSlots: unknown[] = [];

      const primary =
        part.assignedParticipantId !== null
          ? lookupParticipant(part.assignedParticipantId)
          : null;
      if (primary) {
        const entry = {
          id: `${part.partUid}-primary`,
          role: part.partType === "chairman" ? "chairman" : "assignee",
          participantId: primary.uid,
          displayName: primary.name,
        };
        assignments.push(entry);
        assignmentSlots.push({
          role: entry.role,
          assignment: entry,
          canChange: false,
          canClear: false,
          actionReasonCode: "device_read_only",
          actionReason: "This connected device has view-only access to meeting assignments.",
        });
      }

      const assistant =
        part.assistantParticipantId !== null
          ? lookupParticipant(part.assistantParticipantId)
          : null;
      if (assistant) {
        const assistantEntry = {
          id: `${part.partUid}-assistant`,
          role: "assistant",
          participantId: assistant.uid,
          displayName: assistant.name,
        };
        assignments.push(assistantEntry);
        assignmentSlots.push({
          role: "assistant",
          assignment: assistantEntry,
          canChange: false,
          canClear: false,
          actionReasonCode: "device_read_only",
          actionReason: "This connected device has view-only access to meeting assignments.",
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
      readOnly: true,
      canEdit: false,
      canClear: false,
      actionReasonCode: "device_read_only",
      actionReason: "This connected device has view-only access to meeting assignments.",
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

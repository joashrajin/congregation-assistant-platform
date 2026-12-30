import { randomBytes } from "node:crypto";
import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { constantTimeEqualHex } from "../../../../lib/crypto";
import { computeSameWeekConflictToken } from "../../../../lib/mobile-auth";
import {
  authenticateMobileRequest,
  mobileError,
  mobileJson,
  parseJsonObject,
} from "../../../../lib/mobile-http";

const PART_UID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export const access = "anyone";

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateMobileRequest({
    method: "PUT",
    routePath: "/clm-mobile/v1/assignment-slots",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
    requiredScopes: ["schedule:swap"],
  });
  const device = auth.device;
  if (!auth.ok || !device) {
    return auth.error ?? mobileError(401, "mobile_auth_failed", "Unauthorized");
  }

  if (device.mode !== "admin") {
    return mobileError(
      403,
      "forbidden",
      "Only administrator devices can update assignment slots.",
    );
  }

  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const meetingPartId =
    typeof body.meetingPartId === "string" ? body.meetingPartId.trim() : "";
  const role = typeof body.role === "string" ? body.role.trim() : "";
  const rawParticipantId = body.participantId;
  const targetParticipantUid =
    rawParticipantId === null || rawParticipantId === undefined
      ? null
      : typeof rawParticipantId === "string" && rawParticipantId.trim() !== ""
        ? rawParticipantId.trim()
        : null;

  if (!PART_UID_PATTERN.test(meetingPartId)) {
    return mobileError(400, "invalid_request", "Invalid meetingPartId.");
  }
  if (role !== "chairman" && role !== "assignee" && role !== "assistant") {
    return mobileError(400, "invalid_role", "Unsupported assignment role.");
  }
  if (
    rawParticipantId !== null &&
    rawParticipantId !== undefined &&
    typeof rawParticipantId !== "string"
  ) {
    return mobileError(400, "invalid_request", "participantId must be a string or null.");
  }

  const [partRows, targetRows] = await Promise.all([
    db.system.meeting_parts.list({
      where: { partUid: meetingPartId },
      limit: 1,
    }),
    targetParticipantUid !== null
      ? db.system.participants.list({
          where: { participantUid: targetParticipantUid },
          limit: 1,
        })
      : Promise.resolve([]),
  ]);
  const part = partRows[0];
  if (!part) {
    return mobileError(404, "not_found", "Meeting part not found.");
  }

  const isAssistant = role === "assistant";
  const currentParticipantRowId = isAssistant
    ? part.assistantParticipantId
    : part.assignedParticipantId;

  const [week, currentParticipant, weekParts] = await Promise.all([
    db.system.meeting_weeks.get(part.weekId),
    currentParticipantRowId !== null
      ? db.system.participants.get(currentParticipantRowId)
      : Promise.resolve(null),
    targetParticipantUid !== null
      ? db.system.meeting_parts.list({
          where: { weekId: part.weekId },
          limit: 200,
        })
      : Promise.resolve([]),
  ]);

  if (!week) {
    return mobileError(404, "not_found", "Meeting week not found.");
  }

  const expectedPrimaryRole = part.partType === "chairman" ? "chairman" : "assignee";
  if (role !== "assistant" && role !== expectedPrimaryRole) {
    return mobileError(400, "invalid_role", "Role does not match this meeting part.");
  }
  if (
    role === "assistant" &&
    !part.requiresAssistant &&
    part.assistantParticipantId === null &&
    targetParticipantUid !== null
  ) {
    return mobileError(400, "invalid_role", "This meeting part does not have an assistant slot.");
  }

  if (week.archived) {
    return mobileError(409, "schedule_week_archived", "This meeting week is archived.");
  }
  if (week.cancelled && targetParticipantUid !== null) {
    return mobileError(409, "schedule_week_cancelled", "This meeting week is cancelled.");
  }

  const currentParticipantUid = currentParticipant ? currentParticipant.participantUid : null;
  const currentAssignmentId =
    currentParticipantUid !== null
      ? isAssistant
        ? `${part.partUid}-assistant`
        : `${part.partUid}-primary`
      : null;

  const bodyKeys = Object.keys(body);

  if (bodyKeys.includes("expectedParticipantId")) {
    const rawExpected = body.expectedParticipantId;
    const expectedUid =
      rawExpected === null || rawExpected === undefined
        ? null
        : typeof rawExpected === "string" && rawExpected.trim() !== ""
          ? rawExpected.trim()
          : null;
    if (expectedUid !== currentParticipantUid) {
      return mobileError(
        409,
        "assignment_conflict",
        "This assignment changed on another device. Refresh and try again.",
      );
    }
  }

  if (bodyKeys.includes("expectedAssignmentId")) {
    const rawExpectedAssign = body.expectedAssignmentId;
    const expectedAssignId =
      rawExpectedAssign === null || rawExpectedAssign === undefined
        ? null
        : typeof rawExpectedAssign === "string" && rawExpectedAssign.trim() !== ""
          ? rawExpectedAssign.trim()
          : null;
    if (expectedAssignId !== currentAssignmentId) {
      return mobileError(
        409,
        "assignment_conflict",
        "This assignment changed on another device. Refresh and try again.",
      );
    }
  }

  let targetParticipantRowId: number | null = null;
  let targetParticipantResolvedUid: string | null = null;
  if (targetParticipantUid !== null) {
    const target = targetRows[0];
    if (!target || !target.active) {
      return mobileError(404, "participant_not_found", "Active participant not found.");
    }
    targetParticipantRowId = target.id;
    targetParticipantResolvedUid = target.participantUid;
  }

  if (targetParticipantRowId !== null && targetParticipantResolvedUid !== null) {
    let hasSameWeekConflict = false;
    for (let i = 0; i < weekParts.length; i += 1) {
      const wp = weekParts[i];
      if (!wp) continue;
      const skipPrimary = wp.id === part.id && !isAssistant;
      const skipAssistant = wp.id === part.id && isAssistant;
      if (!skipPrimary && wp.assignedParticipantId === targetParticipantRowId) {
        hasSameWeekConflict = true;
      }
      if (!skipAssistant && wp.assistantParticipantId === targetParticipantRowId) {
        hasSameWeekConflict = true;
      }
    }

    if (hasSameWeekConflict) {
      const allowConflict = body.allowSameWeekConflict === true;
      const providedToken =
        typeof body.sameWeekConflictToken === "string" ? body.sameWeekConflictToken.trim() : "";
      const expectedToken = computeSameWeekConflictToken(
        week.weekUid,
        part.partUid,
        targetParticipantResolvedUid,
        week.rowVersion,
        device.tokenKey,
      );
      if (
        !allowConflict ||
        providedToken === "" ||
        !constantTimeEqualHex(providedToken, expectedToken)
      ) {
        return mobileError(
          409,
          "same_week_conflict",
          "This participant already has another assignment in the same week.",
        );
      }
    }
  }

  const unchanged = currentParticipantRowId === targetParticipantRowId;
  let newRowVersion = week.rowVersion;

  if (!unchanged) {
    if (isAssistant) {
      await db.system.meeting_parts.update(part.id, {
        assistantParticipantId: targetParticipantRowId,
      });
    } else {
      await db.system.meeting_parts.update(part.id, {
        assignedParticipantId: targetParticipantRowId,
      });
    }

    newRowVersion = randomBytes(16).toString("hex") as string;
    const occurrenceDate = part.section === "weekend" ? week.weekendDate : week.meetingDate;
    const category = part.section === "weekend" ? "weekend_part" : "midweek_part";

    const followUpWrites: Promise<unknown>[] = [
      db.system.meeting_weeks.update(week.id, {
        rowVersion: newRowVersion,
      }),
    ];

    if (currentParticipantRowId !== null) {
      followUpWrites.push(
        db.system.mobile_notifications.create({
          notificationUid: `ntf_${randomBytes(12).toString("hex")}`,
          participantId: currentParticipantRowId,
          kind: "assignment_removed",
          category,
          title: "Assignment updated",
          body: `Your ${role} role for "${part.title}" on ${occurrenceDate} was reassigned.`,
          targetTab: "assignments",
          occurrenceDate,
        }),
      );
    }
    if (targetParticipantRowId !== null) {
      followUpWrites.push(
        db.system.mobile_notifications.create({
          notificationUid: `ntf_${randomBytes(12).toString("hex")}`,
          participantId: targetParticipantRowId,
          kind: "assignment_assigned",
          category,
          title: "New assignment",
          body: `You were assigned as ${role} for "${part.title}" on ${occurrenceDate}.`,
          targetTab: "assignments",
          occurrenceDate,
        }),
      );
    }

    followUpWrites.push(
      db.system.audit_events.create({
        action: "mobile.slot_swapped",
        targetType: "meeting_part",
        targetId: part.id,
        outcome: "ok",
        summary: `Updated ${role} assignment slot via mobile device.`,
      }),
    );

    await Promise.all(followUpWrites);
  }

  return mobileJson(200, {
    ok: true,
    meetingPartId: part.partUid,
    role,
    participantId: targetParticipantResolvedUid,
    rowVersion: newRowVersion,
  });
}

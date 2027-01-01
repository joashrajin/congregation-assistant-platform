import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../lib/mobile-http";
import {
  ASSIGNMENT_NOTICE_HANDLED_DAYS,
  ASSIGNMENT_NOTICE_HANDLED_LIMIT,
  ASSIGNMENT_NOTICE_OPEN_LIMIT,
  canManageAssignmentNotices,
  generateUid,
  isValidAssignmentNoticeKind,
  parseAssignmentNoticeKind,
} from "../../../../lib/mobile-requests";
import { isValidIsoDate } from "../../../../lib/mobile-pioneers";
import { fanOutWebPush } from "../../../../lib/web-push-fanout";
import { readVapidConfig } from "../../../../lib/web-push-sender";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/assignment-notices",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManageAssignmentNotices(device.mode, device.participantRoleKind)) {
    return mobileError(
      403,
      "forbidden",
      "Viewing publisher requests requires an administrator device.",
    );
  }

  const [openRows, handledRows] = await Promise.all([
    db.system.assignment_notices.list({
      where: { status: "open" },
      limit: ASSIGNMENT_NOTICE_OPEN_LIMIT,
    }),
    db.system.assignment_notices.list({
      where: { status: "handled" },
      limit: ASSIGNMENT_NOTICE_HANDLED_LIMIT,
    }),
  ]);

  return mobileJson(200, {
    contractVersion: 1,
    kinds: ["midweek", "support", "service", "public_talk", "field_service"],
    handledDays: ASSIGNMENT_NOTICE_HANDLED_DAYS,
    publisherNotices: openRows.map((row) => ({
      id: row.noticeUid,
      kind: row.kind,
      target: row.target,
      date: row.date ?? null,
      participantName: row.participantName,
      part: row.part,
      role: row.role,
      reason: row.reason,
      sentAt: row.sentAt,
    })),
    handledNotices: handledRows.map((row) => ({
      id: row.noticeUid,
      kind: row.kind,
      target: row.target,
      date: row.date ?? null,
      participantName: row.participantName,
      part: row.part,
      role: row.role,
      sentAt: row.sentAt,
      handledAt: row.handledAt ?? null,
      handledByName: row.handledByName ?? null,
    })),
  });
}

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/assignment-notices",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }
  const target = typeof body.target === "string" ? body.target.trim().slice(0, 160) : "";
  if (target === "") {
    return mobileError(400, "invalid_request", "target is required.");
  }
  const kindRaw = typeof body.kind === "string" ? body.kind.trim() : "midweek";
  if (kindRaw !== "" && !isValidAssignmentNoticeKind(kindRaw)) {
    return mobileError(400, "invalid_request", "Unsupported assignment notice kind.");
  }
  const kind = parseAssignmentNoticeKind(kindRaw);
  const rawDate = typeof body.date === "string" ? body.date.trim() : "";
  const date = rawDate !== "" && isValidIsoDate(rawDate) ? rawDate : undefined;
  const part = typeof body.part === "string" ? body.part.trim().slice(0, 190) : "";
  const role = typeof body.role === "string" ? body.role.trim().slice(0, 120) : "";
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 1000) : "";

  const device = auth.device!;
  const noticeUid = generateUid("an");
  const sentAt = new Date().toISOString();
  await db.system.assignment_notices.create({
    noticeUid,
    participantId: device.participantRowId,
    participantName: device.participantDisplayName,
    kind,
    target,
    date,
    part,
    role,
    reason,
    status: "open",
    sentAt,
  });

  if (readVapidConfig()) {
    try {
      const [activeParticipants, adminDevices] = await Promise.all([
        db.system.participants.list({
          where: { active: true },
          limit: 2500,
          columns: { id: true, roleKind: true },
        }),
        db.system.mobile_devices.list({
          where: { mode: "admin" },
          limit: 500,
          columns: { participantId: true, revokedAt: true },
        }),
      ]);
      const recipientIds = new Set<number>();
      for (let i = 0; i < activeParticipants.length; i += 1) {
        const p = activeParticipants[i];
        if (!p) continue;
        if (canManageAssignmentNotices("", p.roleKind ?? "")) {
          recipientIds.add(p.id);
        }
      }
      for (let i = 0; i < adminDevices.length; i += 1) {
        const d = adminDevices[i];
        if (!d) continue;
        if (!d.revokedAt && typeof d.participantId === "number") {
          recipientIds.add(d.participantId);
        }
      }
      await fanOutWebPush(db, {
        category: "inbox",
        participantIds: Array.from(recipientIds),
        excludeDeviceUid: device.deviceUid,
        payload: {
          type: "inbox",
          tag: `clm-inbox-${noticeUid}`,
          title: "New publisher request",
          body: "Open the app to review a new assignment notice.",
          url: "/app",
        },
      });
    } catch {
      // Best-effort push delivery must never fail assignment notice creation.
    }
  }

  return mobileJson(201, {
    id: noticeUid,
    kind,
    target,
    status: "open",
    sentAt,
  });
}

import { randomBytes } from "node:crypto";
import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { buildLocalGroups, type HallDutyGroup } from "../../../../lib/mobile-hall-duties";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../lib/mobile-http";
import {
  NOTICE_MAX_BODY_CHARS,
  NOTICE_MAX_MESSAGES,
  NOTICE_MAX_TITLE_CHARS,
  NOTICE_OLDER_MAX_MESSAGES,
  canSeeNoticeAudience,
  computeNoticeBoardVersion,
  computeNoticeExpiresAt,
  formatBoardNotice,
  formatLegacyNotice,
  isNoticeActive,
  isValidNoticeAudienceType,
  isValidNoticeCategory,
  parseNoticeAudienceType,
  parseNoticeCategory,
} from "../../../../lib/mobile-notices";
import { readVapidConfig } from "../../../../lib/web-push-sender";
import { webPushFanoutJob } from "../../../../web-push-fanout";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/messages",
    requiredScopes: ["assignments:self", "schedule:read", "session:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  const isBoard = request.query.get("board") === "1";
  const isAdmin = device.mode === "admin";

  let groups: HallDutyGroup[] = [];
  const [allNotices, adminParticipants] =
    isBoard && isAdmin
      ? await Promise.all([
          db.system.notices.list({
            where: { turnedOffAt: { isNull: true } },
            orderBy: { createdAt: "desc" },
            limit: 150,
          }),
          db.system.participants.list({
            where: { active: true },
            limit: 2500,
            columns: { groupLabel: true },
          }),
        ])
      : [
          await db.system.notices.list({
            where: { turnedOffAt: { isNull: true } },
            orderBy: { createdAt: "desc" },
            limit: 150,
          }),
          null,
        ];

  if (adminParticipants !== null) {
    groups = buildLocalGroups(adminParticipants);
  }

  const version = computeNoticeBoardVersion(allNotices);
  const viewer = {
    roleKind: device.participantRoleKind,
    groupLabel: device.participantGroupLabel,
    isAdmin,
  };

  const visible = allNotices.filter(
    (row) => isNoticeActive(row) && canSeeNoticeAudience(row, viewer),
  );

  visible.sort((a, b): number => {
    if (a.isPinned !== b.isPinned) {
      return a.isPinned ? -1 : 1;
    }
    if (a.createdAt < b.createdAt) return 1;
    if (a.createdAt > b.createdAt) return -1;
    return 0;
  });

  if (!isBoard) {
    const legacy: unknown[] = [];
    for (let i = 0; i < visible.length && i < NOTICE_OLDER_MAX_MESSAGES; i += 1) {
      const row = visible[i];
      if (row) legacy.push(formatLegacyNotice(row, device.participantRowId));
    }
    return mobileJson(200, {
      messages: legacy,
      canSend: isAdmin,
      version,
    });
  }

  if (!isAdmin) {
    let needsGroups = false;
    for (let i = 0; i < visible.length && i < NOTICE_MAX_MESSAGES; i += 1) {
      const row = visible[i];
      if (row && row.audienceType === "group") {
        needsGroups = true;
        break;
      }
    }
    if (needsGroups) {
      const activeParticipants = await db.system.participants.list({
        where: { active: true },
        limit: 2500,
        columns: { groupLabel: true },
      });
      groups = buildLocalGroups(activeParticipants);
    }
  }

  const messagesOut: unknown[] = [];
  for (let i = 0; i < visible.length && i < NOTICE_MAX_MESSAGES; i += 1) {
    const row = visible[i];
    if (row) messagesOut.push(formatBoardNotice(row, device.participantRowId, groups));
  }

  if (!isAdmin) {
    return mobileJson(200, {
      messages: messagesOut,
      canSend: false,
      version,
    });
  }

  return mobileJson(200, {
    messages: messagesOut,
    canSend: true,
    version,
    canApprove: true,
    textOptional: false,
    groups,
    attachmentsEnabled: false,
    attachmentsSetupMessage: "Attachments are managed from the web console.",
    attachmentMaxBytes: 0,
    attachmentMaxTotalBytes: 0,
    maxAttachments: 0,
    acceptedAttachmentTypes: [] as string[],
  });
}

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/messages",
    requiredScopes: ["assignments:self", "schedule:read", "session:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (device.mode !== "admin") {
    return mobileError(403, "forbidden", "Only an administrator can post notices.");
  }

  const payload = parseJsonObject(request.body);
  if (!payload) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const title = typeof payload.title === "string" ? payload.title.trim() : "";
  const body = typeof payload.body === "string" ? payload.body.trim() : "";
  if (title.length > NOTICE_MAX_TITLE_CHARS) {
    return mobileError(400, "invalid_request", "Title is too long.");
  }
  if (body === "" || body.length > NOTICE_MAX_BODY_CHARS) {
    return mobileError(400, "message_required", "Enter a notice message.");
  }

  const categoryRaw = typeof payload.category === "string" ? payload.category.trim() : "general";
  if (!isValidNoticeCategory(categoryRaw)) {
    return mobileError(400, "invalid_request", "Invalid notice category.");
  }
  const category = parseNoticeCategory(categoryRaw);

  const audienceRaw =
    typeof payload.audienceType === "string" ? payload.audienceType.trim() : "all";
  if (!isValidNoticeAudienceType(audienceRaw)) {
    return mobileError(400, "invalid_request", "Invalid notice audience.");
  }
  const audienceType = parseNoticeAudienceType(audienceRaw);

  let groups: HallDutyGroup[] = [];
  let audienceGroupLabel: string | null = null;
  if (audienceType === "group") {
    const gid = payload.audienceGroupId;
    if (typeof gid !== "number" || !Number.isInteger(gid) || gid < 1) {
      return mobileError(400, "invalid_request", "Choose a valid group for group notices.");
    }
    const activeParticipants = await db.system.participants.list({
      where: { active: true },
      limit: 2500,
      columns: { groupLabel: true },
    });
    groups = buildLocalGroups(activeParticipants);
    let foundLabel: string | null = null;
    for (let i = 0; i < groups.length; i += 1) {
      const g = groups[i];
      if (g && g.id === gid) {
        foundLabel = g.label;
        break;
      }
    }
    if (!foundLabel) {
      return mobileError(400, "invalid_request", "Selected group was not found.");
    }
    audienceGroupLabel = foundLabel;
  }

  const isPinned = payload.isPinned === true;
  const isStanding = payload.isStanding === true;
  const expiryRaw =
    typeof payload.expiryDays === "number" && Number.isInteger(payload.expiryDays)
      ? payload.expiryDays
      : 30;
  const expiresAt = computeNoticeExpiresAt(isStanding, expiryRaw);
  const nowIso = new Date().toISOString();
  const noticeUid = `notice_${randomBytes(8).toString("hex")}`;
  const revision = randomBytes(16).toString("hex") as string;

  const created = await db.system.notices.create({
    noticeUid,
    title,
    body,
    category,
    isPinned,
    isStanding,
    audienceType,
    audienceGroupLabel,
    authorParticipantId: device.participantRowId,
    authorName: device.participantDisplayName,
    expiresAt,
    turnedOffAt: null,
    revision,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  if (readVapidConfig()) {
    try {
      await webPushFanoutJob.enqueue({
        category: "messages",
        excludeDeviceUid: device.deviceUid,
        targetScope:
          audienceType === "all"
            ? { kind: "all" }
            : {
                kind: "notice_audience",
                audienceType,
                audienceGroupLabel,
              },
        payload: {
          type: "messages",
          tag: `clm-notice-${noticeUid}`,
          title: "New notice",
          body: "Open the app to read the latest notice.",
          url: "/app",
        },
      });
    } catch {
      // Best-effort push delivery must never fail notice creation.
    }
  }

  const isBoard = request.query.get("board") === "1";
  return mobileJson(
    201,
    isBoard
      ? formatBoardNotice(created, device.participantRowId, groups)
      : formatLegacyNotice(created, device.participantRowId),
  );
}

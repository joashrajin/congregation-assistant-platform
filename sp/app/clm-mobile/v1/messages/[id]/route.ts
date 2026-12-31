import { randomBytes } from "node:crypto";
import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { buildLocalGroups } from "../../../../../lib/mobile-hall-duties";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";
import {
  NOTICE_MAX_BODY_CHARS,
  NOTICE_MAX_TITLE_CHARS,
  computeNoticeExpiresAt,
  formatBoardNotice,
  isValidNoticeAudienceType,
  isValidNoticeCategory,
  parseNoticeAudienceType,
  parseNoticeCategory,
} from "../../../../../lib/mobile-notices";

export const access = "anyone";

export async function PATCH(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const noticeUid = (request.params.id ?? "").trim();
  if (noticeUid === "" || noticeUid.length > 64) {
    return mobileError(400, "invalid_request", "Invalid notice ID.");
  }

  const auth = await requireMobileAuth(request, db, {
    method: "PATCH",
    routePath: `/clm-mobile/v1/messages/${noticeUid}`,
    requiredScopes: ["assignments:self", "schedule:read", "session:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (device.mode !== "admin") {
    return mobileError(403, "forbidden", "Only an administrator can edit notices.");
  }

  const payload = parseJsonObject(request.body);
  if (!payload) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const [existingRows, activeParticipants] = await Promise.all([
    db.system.notices.list({ where: { noticeUid }, limit: 1 }),
    db.system.participants.list({
      where: { active: true },
      limit: 2500,
      columns: { groupLabel: true },
    }),
  ]);
  const existing = existingRows[0];
  if (!existing || existing.turnedOffAt) {
    return mobileError(404, "not_found", "Notice not found.");
  }

  const expectedRevision =
    typeof payload.revision === "string" ? payload.revision.trim() : "";
  if (expectedRevision !== "" && expectedRevision !== existing.revision) {
    return mobileError(
      409,
      "stale_row",
      "This notice was updated elsewhere. Reload and try again.",
    );
  }

  const groups = buildLocalGroups(activeParticipants);

  const nextTitle =
    typeof payload.title === "string" ? payload.title.trim() : existing.title;
  const nextBody =
    typeof payload.body === "string" ? payload.body.trim() : existing.body;
  if (nextTitle.length > NOTICE_MAX_TITLE_CHARS) {
    return mobileError(400, "invalid_request", "Title is too long.");
  }
  if (nextBody === "" || nextBody.length > NOTICE_MAX_BODY_CHARS) {
    return mobileError(400, "message_required", "Enter a notice message.");
  }

  let nextCategory = existing.category;
  if (typeof payload.category === "string") {
    const rawCat = payload.category.trim();
    if (!isValidNoticeCategory(rawCat)) {
      return mobileError(400, "invalid_request", "Invalid notice category.");
    }
    nextCategory = parseNoticeCategory(rawCat);
  }

  let nextAudience = existing.audienceType;
  if (typeof payload.audienceType === "string") {
    const rawAud = payload.audienceType.trim();
    if (!isValidNoticeAudienceType(rawAud)) {
      return mobileError(400, "invalid_request", "Invalid notice audience.");
    }
    nextAudience = parseNoticeAudienceType(rawAud);
  }

  let nextGroupLabel: string | null =
    nextAudience === "group" ? existing.audienceGroupLabel : null;
  if (nextAudience === "group" && Object.hasOwn(payload, "audienceGroupId")) {
    const gid = payload.audienceGroupId;
    if (typeof gid !== "number" || !Number.isInteger(gid) || gid < 1) {
      return mobileError(400, "invalid_request", "Choose a valid group.");
    }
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
    nextGroupLabel = foundLabel;
  }

  const nextPinned =
    typeof payload.isPinned === "boolean" ? payload.isPinned : existing.isPinned;
  const nextStanding =
    typeof payload.isStanding === "boolean" ? payload.isStanding : existing.isStanding;

  let nextExpiresAt = existing.expiresAt;
  if (nextStanding) {
    nextExpiresAt = computeNoticeExpiresAt(true, 30);
  } else if (typeof payload.expiryDays === "number" && Number.isInteger(payload.expiryDays)) {
    nextExpiresAt = computeNoticeExpiresAt(false, payload.expiryDays);
  }

  const nowIso = new Date().toISOString();
  const nextRevision = randomBytes(16).toString("hex") as string;
  const updated = await db.system.notices.update(existing.id, {
    title: nextTitle,
    body: nextBody,
    category: nextCategory,
    isPinned: nextPinned,
    isStanding: nextStanding,
    audienceType: nextAudience,
    audienceGroupLabel: nextGroupLabel,
    expiresAt: nextExpiresAt,
    revision: nextRevision,
    updatedAt: nowIso,
  });

  return mobileJson(200, formatBoardNotice(updated, device.participantRowId, groups));
}

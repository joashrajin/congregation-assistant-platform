import { randomBytes } from "node:crypto";
import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { buildLocalGroups } from "../../../../../../lib/mobile-hall-duties";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../../lib/mobile-http";
import { formatBoardNotice } from "../../../../../../lib/mobile-notices";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const noticeUid = (request.params.id ?? "").trim();
  if (noticeUid === "" || noticeUid.length > 64) {
    return mobileError(400, "invalid_request", "Invalid notice ID.");
  }

  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/messages/${noticeUid}/pin`,
    requiredScopes: ["assignments:self", "schedule:read", "session:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (device.mode !== "admin") {
    return mobileError(403, "forbidden", "Only an administrator can pin notices.");
  }

  const payload = parseJsonObject(request.body);
  if (!payload || typeof payload.pinned !== "boolean") {
    return mobileError(400, "invalid_request", "pinned boolean is required.");
  }
  const pinnedValue: boolean = payload.pinned === true;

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

  const updated = await db.system.notices.update(existing.id, {
    isPinned: pinnedValue,
    revision: randomBytes(16).toString("hex") as string,
    updatedAt: new Date().toISOString(),
  });
  const groups = buildLocalGroups(activeParticipants);
  return mobileJson(200, formatBoardNotice(updated, device.participantRowId, groups));
}

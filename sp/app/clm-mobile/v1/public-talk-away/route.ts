import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../lib/mobile-http";
import { canManagePublicTalks } from "../../../../lib/mobile-ministry";
import { isValidIsoDate } from "../../../../lib/mobile-pioneers";
import { generateUid } from "../../../../lib/mobile-requests";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/public-talk-away",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManagePublicTalks(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Managing away talks requires authorization.");
  }
  const body = parseJsonObject(request.body);
  if (!body) return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  const talkDate = typeof body.date === "string" ? body.date.trim() : "";
  const speakerName =
    typeof body.speakerName === "string" ? body.speakerName.trim().slice(0, 120) : "";
  const hostCongregation =
    typeof body.hostCongregation === "string" ? body.hostCongregation.trim().slice(0, 160) : "";
  if (!isValidIsoDate(talkDate) || speakerName === "" || hostCongregation === "") {
    return mobileError(
      400,
      "invalid_request",
      "date, speakerName, and hostCongregation are required.",
    );
  }
  const awayTalkUid = generateUid("awaytalk");
  const outlineNumber =
    typeof body.outlineNumber === "number" ? Math.floor(body.outlineNumber) : undefined;
  const title = typeof body.title === "string" ? body.title.trim().slice(0, 240) : "";
  const notes =
    (typeof body.notes === "string" ? body.notes.trim() : "") !== ""
      ? (typeof body.notes === "string" ? body.notes.trim() : "").slice(0, 500)
      : undefined;

  await db.system.away_talks.create({
    awayTalkUid,
    talkDate,
    speakerName,
    hostCongregation,
    outlineNumber,
    title,
    notes,
    updatedAt: new Date().toISOString(),
  });

  return mobileJson(201, {
    id: awayTalkUid,
    date: talkDate,
    speakerName,
    hostCongregation,
    outlineNumber: outlineNumber ?? null,
    title,
  });
}

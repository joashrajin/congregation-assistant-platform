import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../../lib/mobile-http";
import { canManagePublicTalks } from "../../../../../../lib/mobile-ministry";

export const access = "anyone";

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "PUT",
    routePath: `/clm-mobile/v1/public-talks/${id}/details`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManagePublicTalks(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Managing public talks requires authorization.");
  }
  const rows = await db.system.public_talks.list({ where: { talkUid: id }, limit: 1 });
  const row = rows[0];
  if (!row) return mobileError(404, "not_found", "Public talk not found.");
  const body = parseJsonObject(request.body);
  if (!body) return mobileError(400, "invalid_request", "Request body must be a JSON object.");

  const title = typeof body.title === "string" ? body.title.trim().slice(0, 240) : row.title;
  const speakerName =
    typeof body.speakerName === "string" ? body.speakerName.trim().slice(0, 120) : row.speakerName;
  const speakerCongregation =
    typeof body.speakerCongregation === "string"
      ? body.speakerCongregation.trim().slice(0, 120)
      : row.speakerCongregation;
  const outlineNumber =
    typeof body.outlineNumber === "number"
      ? Math.floor(body.outlineNumber)
      : row.outlineNumber;
  const songNumber =
    typeof body.songNumber === "number" ? Math.floor(body.songNumber) : row.songNumber;
  const isDraft = typeof body.isDraft === "boolean" ? body.isDraft : row.isDraft;
  const notes =
    typeof body.notes === "string" ? body.notes.trim().slice(0, 1000) : row.notes;

  await db.system.public_talks.update(row.id, {
    title,
    speakerName,
    speakerCongregation,
    outlineNumber,
    songNumber,
    isDraft,
    notes,
    updatedAt: new Date().toISOString(),
  });

  return mobileJson(200, {
    id: row.talkUid,
    title,
    speakerName,
    speakerCongregation,
    outlineNumber: outlineNumber ?? null,
    songNumber: songNumber ?? null,
    isDraft,
  });
}

import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../../lib/mobile-http";
import { canManagePublicTalks } from "../../../../../../lib/mobile-ministry";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: `/clm-mobile/v1/public-talks/${id}/hospitality`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const rows = await db.system.public_talks.list({ where: { talkUid: id }, limit: 1 });
  const row = rows[0];
  if (!row) return mobileError(404, "not_found", "Public talk not found.");
  const body = parseJsonObject(request.body);
  if (!body) return mobileError(400, "invalid_request", "Request body must be a JSON object.");

  const action = typeof body.action === "string" ? body.action.trim() : "offer";
  if (action === "release") {
    const canManage = canManagePublicTalks(device.mode, device.participantRoleKind);
    if (!canManage && row.hospitalityHostParticipantId !== device.participantRowId) {
      return mobileError(403, "forbidden", "Only the host or coordinator can release hospitality.");
    }
    await db.system.public_talks.update(row.id, {
      hospitalityHostParticipantId: undefined,
      hospitalityHostName: undefined,
      updatedAt: new Date().toISOString(),
    });
    return mobileJson(200, { id: row.talkUid, hospitalityHostName: null });
  }

  const rawHostName = typeof body.hostName === "string" ? body.hostName.trim() : "";
  const hostName =
    canManagePublicTalks(device.mode, device.participantRoleKind) && rawHostName !== ""
      ? rawHostName.slice(0, 120)
      : device.participantDisplayName;
  const hospitalityGroup =
    (typeof body.groupLabel === "string" ? body.groupLabel.trim() : "") !== ""
      ? (typeof body.groupLabel === "string" ? body.groupLabel.trim() : "").slice(0, 60)
      : row.hospitalityGroup;

  await db.system.public_talks.update(row.id, {
    hospitalityHostParticipantId:
      hostName === device.participantDisplayName ? device.participantRowId : undefined,
    hospitalityHostName: hostName,
    hospitalityGroup,
    updatedAt: new Date().toISOString(),
  });

  return mobileJson(200, {
    id: row.talkUid,
    hospitalityGroup: hospitalityGroup ?? null,
    hospitalityHostName: hostName,
  });
}

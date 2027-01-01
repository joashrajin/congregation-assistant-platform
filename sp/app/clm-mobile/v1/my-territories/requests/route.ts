import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";
import { generateUid } from "../../../../../lib/mobile-requests";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/my-territories/requests",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const body = parseJsonObject(request.body);
  if (!body) return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  const territoryUid =
    (typeof body.territoryId === "string" ? body.territoryId.trim() : "") !== ""
      ? (typeof body.territoryId === "string" ? body.territoryId.trim() : "").slice(0, 64)
      : undefined;
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
  const device = auth.device!;
  const requestUid = generateUid("treq");
  await db.system.territory_requests.create({
    requestUid,
    participantId: device.participantRowId,
    participantName: device.participantDisplayName,
    territoryUid,
    note,
    status: "open",
  });
  return mobileJson(201, {
    id: requestUid,
    territoryId: territoryUid ?? null,
    status: "open",
  });
}

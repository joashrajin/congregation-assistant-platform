import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileJson,
  parseJsonObject,
} from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateMobileRequest({
    method: "POST",
    routePath: "/clm-mobile/v1/privacy-notice/acknowledgement",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
    requiredScopes: [],
  });
  const device = auth.device;
  if (!auth.ok || !device) {
    return auth.error ?? mobileJson(401, { code: "clm_mobile_auth_failed", message: "Unauthorized", data: { status: 401 } });
  }

  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Expected a JSON object body.");
  }

  const revision = Number(body.revision);
  if (!Number.isInteger(revision) || revision < 1 || revision > 999999) {
    return mobileError(400, "invalid_request", "revision must be an integer between 1 and 999999.");
  }

  const settingsRows = await db.system.workspace_settings.list({
    where: { singletonKey: "default" },
    limit: 1,
  });
  const settings = settingsRows[0];
  if (
    !settings ||
    !settings.privacyNoticeEnabled ||
    settings.privacyNoticeRevision !== revision
  ) {
    return mobileError(
      409,
      "privacy_notice_changed",
      "The privacy notice has changed. Please read the new one.",
    );
  }

  await db.system.participants.update(device.participantRowId, {
    privacyNoticeRevisionAck: revision,
    privacyNoticeAckAt: new Date().toISOString(),
  });

  return mobileJson(200, {
    acknowledged: true,
    revision,
  });
}

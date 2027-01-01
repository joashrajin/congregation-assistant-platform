import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";
import { readVapidConfig } from "../../../../../lib/web-push-sender";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/web-push/subscription",
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const vapid = readVapidConfig();
  const rows = await db.system.push_subscriptions.list({
    where: { deviceUid: device.deviceUid },
    limit: 1,
  });
  const sub = rows[0];
  return mobileJson(200, {
    vapidPublicKey: vapid ? vapid.publicKeyB64u : "",
    subscribed: Boolean(sub),
    notifyMessages: sub ? sub.notifyMessages : true,
    notifyAssignments: sub ? sub.notifyAssignments : true,
    notifyInbox: sub ? sub.notifyInbox : true,
    notifyReports: sub ? sub.notifyReports : false,
    reportRemindersAvailable: vapid !== null,
  });
}

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "PUT",
    routePath: "/clm-mobile/v1/web-push/subscription",
  });
  if (!auth.ok) return auth.response!;
  const vapid = readVapidConfig();
  if (!vapid) {
    return mobileError(
      503,
      "push_not_configured",
      "Push notifications are not enabled on this server yet.",
    );
  }
  const body = parseJsonObject(request.body);
  if (!body) return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
  if (!endpoint.startsWith("https://") || endpoint.length > 1024) {
    return mobileError(400, "invalid_request", "Push endpoint must be a valid HTTPS URL.");
  }
  const keysRaw = body.keys;
  if (!keysRaw || typeof keysRaw !== "object" || Array.isArray(keysRaw)) {
    return mobileError(400, "invalid_request", "Push subscription keys are required.");
  }
  const keysObj = keysRaw as Record<string, unknown>;
  const p256dh = typeof keysObj.p256dh === "string" ? keysObj.p256dh.trim() : "";
  const authSecret = typeof keysObj.auth === "string" ? keysObj.auth.trim() : "";
  if (
    p256dh.length < 16 ||
    p256dh.length > 256 ||
    authSecret.length < 8 ||
    authSecret.length > 128
  ) {
    return mobileError(400, "invalid_request", "Invalid push encryption keys.");
  }

  const notifyMessages = body.notifyMessages !== false;
  const notifyAssignments = body.notifyAssignments !== false;
  const notifyInbox = body.notifyInbox !== false;
  const notifyReports = body.notifyReports === true;
  const nowIso = new Date().toISOString();
  const device = auth.device!;

  const existingRows = await db.system.push_subscriptions.list({
    where: { deviceUid: device.deviceUid },
    limit: 1,
  });
  const existing = existingRows[0];
  if (existing) {
    await db.system.push_subscriptions.update(existing.id, {
      endpoint,
      p256dh,
      authSecret,
      notifyMessages,
      notifyAssignments,
      notifyInbox,
      notifyReports,
      updatedAt: nowIso,
    });
  } else {
    await db.system.push_subscriptions.create({
      deviceId: device.deviceRowId,
      deviceUid: device.deviceUid,
      participantId: device.participantRowId,
      endpoint,
      p256dh,
      authSecret,
      notifyMessages,
      notifyAssignments,
      notifyInbox,
      notifyReports,
      updatedAt: nowIso,
    });
  }

  return mobileJson(200, {
    vapidPublicKey: vapid.publicKeyB64u,
    subscribed: true,
    notifyMessages,
    notifyAssignments,
    notifyInbox,
    notifyReports,
    reportRemindersAvailable: true,
  });
}

export async function DELETE(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "DELETE",
    routePath: "/clm-mobile/v1/web-push/subscription",
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const existingRows = await db.system.push_subscriptions.list({
    where: { deviceUid: device.deviceUid },
    limit: 1,
  });
  const existing = existingRows[0];
  if (existing) {
    await db.system.push_subscriptions.purge(existing.id);
  }
  return mobileJson(200, { subscribed: false });
}

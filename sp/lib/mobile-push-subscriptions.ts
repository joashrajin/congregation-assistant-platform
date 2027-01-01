import type { Db, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileError, mobileJson, parseJsonObject, requireMobileAuth } from "./mobile-http";
import { validateOutboundHttpsUrl } from "./outbound-http";
import { readVapidConfig } from "./web-push-sender";

export interface PushSubscriptionRouteMeta {
  method: string;
  routePath: string;
}

export async function handlePushSubscriptionStatus(
  request: RouteRequest,
  db: Db,
  meta: PushSubscriptionRouteMeta,
): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: meta.method,
    routePath: meta.routePath,
  });
  if (!auth.ok) {
    return auth.response!;
  }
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

export async function handlePushSubscriptionUpsert(
  request: RouteRequest,
  db: Db,
  meta: PushSubscriptionRouteMeta,
): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: meta.method,
    routePath: meta.routePath,
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const vapid = readVapidConfig();
  if (!vapid) {
    return mobileError(
      503,
      "push_not_configured",
      "Push notifications are not enabled on this server yet.",
    );
  }

  const payload = parseJsonObject(request.body);
  if (!payload) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const endpoint = typeof payload.endpoint === "string" ? payload.endpoint.trim() : "";
  if (endpoint.length > 1024 || validateOutboundHttpsUrl(endpoint) === null) {
    return mobileError(400, "invalid_request", "Push endpoint must be a valid HTTPS URL.");
  }
  const keysRaw = payload.keys;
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

  const notifyMessages = payload.notifyMessages !== false;
  const notifyAssignments = payload.notifyAssignments !== false;
  const notifyInbox = payload.notifyInbox !== false;
  const notifyReports = payload.notifyReports === true;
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

export async function handlePushSubscriptionDelete(
  request: RouteRequest,
  db: Db,
  meta: PushSubscriptionRouteMeta,
): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: meta.method,
    routePath: meta.routePath,
  });
  if (!auth.ok) {
    return auth.response!;
  }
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

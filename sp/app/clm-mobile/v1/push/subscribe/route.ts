import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";

export const access = "anyone";

function hasVapidKeys(): boolean {
  const pub = (process.env.CLM_VAPID_PUBLIC_KEY ?? "").trim();
  const priv = (process.env.CLM_VAPID_PRIVATE_KEY ?? "").trim();
  return pub !== "" && priv !== "";
}

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/push/subscribe",
  });
  if (!auth.ok) {
    return auth.response!;
  }
  if (!hasVapidKeys()) {
    return mobileError(
      503,
      "push_not_configured",
      "Push notifications are not enabled on this server yet.",
    );
  }
  const device = auth.device!;
  const payload = parseJsonObject(request.body);
  if (!payload) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const endpoint = typeof payload.endpoint === "string" ? payload.endpoint.trim() : "";
  if (!endpoint.startsWith("https://") || endpoint.length > 1024) {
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
    vapidPublicKey: (process.env.CLM_VAPID_PUBLIC_KEY ?? "").trim(),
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
    routePath: "/clm-mobile/v1/push/subscribe",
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

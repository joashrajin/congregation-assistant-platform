import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { mobileJson, requireMobileAuth } from "../../../../../lib/mobile-http";

export const access = "anyone";

function readVapidPublicKey(): string {
  const pub = (process.env.CLM_VAPID_PUBLIC_KEY ?? "").trim();
  const priv = (process.env.CLM_VAPID_PRIVATE_KEY ?? "").trim();
  return pub !== "" && priv !== "" ? pub : "";
}

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/push/status",
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  const vapidPublicKey = readVapidPublicKey();

  const rows = await db.system.push_subscriptions.list({
    where: { deviceUid: device.deviceUid },
    limit: 1,
  });
  const sub = rows[0];

  return mobileJson(200, {
    vapidPublicKey,
    subscribed: Boolean(sub),
    notifyMessages: sub ? sub.notifyMessages : true,
    notifyAssignments: sub ? sub.notifyAssignments : true,
    notifyInbox: sub ? sub.notifyInbox : true,
    notifyReports: sub ? sub.notifyReports : false,
    reportRemindersAvailable: vapidPublicKey !== "",
  });
}

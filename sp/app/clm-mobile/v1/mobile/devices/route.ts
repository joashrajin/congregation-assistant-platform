import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  canManageDeviceRow,
  formatAdminDeviceRecord,
  indexParticipantsMap,
  requireAdminDevice,
} from "../../../../../lib/mobile-admin-pairing";
import { mobileJson } from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireAdminDevice(
    request,
    db,
    "GET",
    "/clm-mobile/v1/mobile/devices",
    ["schedule:read", "session:self"],
    "Only administrator devices can view connected devices.",
  );
  if (!auth.ok || !auth.device) {
    return auth.response!;
  }
  const caller = auth.device;

  const [deviceRows, participantRows] = await Promise.all([
    db.system.mobile_devices.list({ orderBy: { createdAt: "desc" }, limit: 500 }),
    db.system.participants.list({ limit: 500 }),
  ]);

  const participantsById = indexParticipantsMap(participantRows);
  const nowMs = Date.now();
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < deviceRows.length; i += 1) {
    const row = deviceRows[i];
    if (!row) continue;
    if (canManageDeviceRow(row, caller)) {
      out.push(formatAdminDeviceRecord(row, participantsById, nowMs));
    }
  }

  return mobileJson(200, out);
}

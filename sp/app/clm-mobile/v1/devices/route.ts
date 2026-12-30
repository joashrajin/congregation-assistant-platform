import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  indexById,
  type IdIndex,
  type IndexedParticipant,
} from "../../../../lib/collections";
import {
  formatMobileDateTime,
  parseMobileDateTimeMs,
} from "../../../../lib/mobile-auth";
import { mobileError, mobileJson, requireMobileAuth } from "../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/devices",
    requiredScopes: ["schedule:read", "session:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;

  if (device.mode !== "admin") {
    return mobileError(
      403,
      "forbidden",
      "Only administrator devices can view connected devices.",
    );
  }

  const [deviceRows, allParticipants] = await Promise.all([
    db.system.mobile_devices.list({ orderBy: { createdAt: "desc" }, limit: 500 }),
    db.system.participants.list({ limit: 500 }),
  ]);

  const participantsById = indexById(allParticipants) as IdIndex<IndexedParticipant>;

  const nowMs = Date.now();
  const out: unknown[] = [];
  for (let i = 0; i < deviceRows.length; i += 1) {
    const row = deviceRows[i];
    if (!row) continue;

    const refreshExpMs = parseMobileDateTimeMs(row.refreshExpiresAt);
    let connectionStatus: "connected" | "inactive" | "expired" | "revoked" = "connected";
    if (row.revokedAt) {
      connectionStatus = "revoked";
    } else if (!Number.isFinite(refreshExpMs) || refreshExpMs <= nowMs) {
      connectionStatus = "expired";
    } else if (!row.lastSeenAt) {
      connectionStatus = "inactive";
    }

    let lastSeenAtFormatted: string | null = null;
    if (row.lastSeenAt) {
      const seenMs = parseMobileDateTimeMs(row.lastSeenAt);
      if (Number.isFinite(seenMs)) {
        lastSeenAtFormatted = formatMobileDateTime(new Date(seenMs));
      }
    }

    const participant = participantsById[String(row.participantId)] ?? null;
    const participantName = participant ? participant.displayName : null;
    const isAdmin = row.mode === "admin";
    out.push({
      id: row.deviceUid,
      mode: isAdmin ? "admin" : "participant",
      platform: row.platform === "web" ? "web" : "android",
      deviceName: row.deviceName,
      participantName,
      ownerName: isAdmin ? participantName : null,
      pairedByName: null,
      lastSeenAt: lastSeenAtFormatted,
      connectionStatus,
      thisDevice: row.deviceUid === device.deviceUid,
    });
  }

  return mobileJson(200, {
    contractVersion: 1,
    devices: out,
  });
}

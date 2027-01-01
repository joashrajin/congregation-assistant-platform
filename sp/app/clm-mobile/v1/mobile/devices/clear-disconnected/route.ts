import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  MAX_DISCONNECTED_SCAN_LIMIT,
  canManageDeviceRow,
  requireAdminDevice,
} from "../../../../../../lib/mobile-admin-pairing";
import { parseMobileDateTimeMs } from "../../../../../../lib/mobile-auth";
import { mobileJson } from "../../../../../../lib/mobile-http";

const IN_QUERY_CHUNK_SIZE = 250;
const PURGE_BATCH_SIZE = 25;
const NONCE_PAGE_LIMIT = 500;
const MAX_NONCES_PER_DEVICE = 100;
const PUSH_SUB_PAGE_LIMIT = 500;
const MAX_PUSH_SUBS_PER_DEVICE = 5;

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireAdminDevice(
    request,
    db,
    "POST",
    "/clm-mobile/v1/mobile/devices/clear-disconnected",
    ["schedule:read", "session:self"],
    "Only administrator devices can clear disconnected devices.",
  );
  if (!auth.ok || !auth.device) {
    return auth.response!;
  }
  const caller = auth.device;

  const deviceRows = await db.system.mobile_devices.list({
    columns: {
      id: true,
      deviceUid: true,
      mode: true,
      participantId: true,
      refreshExpiresAt: true,
      revokedAt: true,
    },
    orderBy: { createdAt: "asc" },
    limit: MAX_DISCONNECTED_SCAN_LIMIT,
  });

  const nowMs = Date.now();
  const clearable: { id: number; deviceUid: string }[] = [];
  for (let i = 0; i < deviceRows.length; i += 1) {
    const row = deviceRows[i];
    if (!row) continue;
    if (row.deviceUid === caller.deviceUid) continue;
    if (!canManageDeviceRow(row, caller)) continue;
    const refreshExpMs = parseMobileDateTimeMs(row.refreshExpiresAt);
    const isExpired = !Number.isFinite(refreshExpMs) || refreshExpMs < nowMs;
    if (row.revokedAt || isExpired) {
      clearable.push({ id: row.id, deviceUid: row.deviceUid });
    }
  }

  if (clearable.length === 0) {
    return mobileJson(200, { cleared: 0 });
  }

  const clearableUids: string[] = [];
  for (let i = 0; i < clearable.length; i += 1) {
    const target = clearable[i];
    if (target) {
      clearableUids.push(target.deviceUid);
    }
  }

  for (let start = 0; start < clearableUids.length; start += IN_QUERY_CHUNK_SIZE) {
    const end = Math.min(start + IN_QUERY_CHUNK_SIZE, clearableUids.length);
    const uidChunk: string[] = [];
    for (let i = start; i < end; i += 1) {
      const uid = clearableUids[i];
      if (uid !== undefined) {
        uidChunk.push(uid);
      }
    }
    if (uidChunk.length === 0) continue;

    try {
      let remaining = uidChunk.length * MAX_NONCES_PER_DEVICE;
      while (remaining > 0) {
        const pageLimit = Math.min(NONCE_PAGE_LIMIT, remaining);
        const nonces = await db.system.mobile_request_nonces.list({
          where: { deviceUid: { in: uidChunk } },
          columns: { id: true },
          limit: pageLimit,
        });
        if (nonces.length === 0) break;
        let fulfilled = 0;
        for (let bStart = 0; bStart < nonces.length; bStart += PURGE_BATCH_SIZE) {
          const bEnd = Math.min(bStart + PURGE_BATCH_SIZE, nonces.length);
          const batch: Promise<unknown>[] = [];
          for (let n = bStart; n < bEnd; n += 1) {
            const nonceRow = nonces[n];
            if (nonceRow) {
              batch.push(db.system.mobile_request_nonces.purge(nonceRow.id));
            }
          }
          if (batch.length > 0) {
            const results = await Promise.allSettled(batch);
            for (let r = 0; r < results.length; r += 1) {
              const res = results[r];
              if (res && res.status === "fulfilled") {
                fulfilled += 1;
              }
            }
          }
        }
        remaining -= nonces.length;
        if (nonces.length < pageLimit || fulfilled === 0) break;
      }
    } catch {
      // Best-effort cleanup of replay nonces for cleared devices.
    }

    try {
      let remaining = uidChunk.length * MAX_PUSH_SUBS_PER_DEVICE;
      while (remaining > 0) {
        const pageLimit = Math.min(PUSH_SUB_PAGE_LIMIT, remaining);
        const subs = await db.system.push_subscriptions.list({
          where: { deviceUid: { in: uidChunk } },
          columns: { id: true },
          limit: pageLimit,
        });
        if (subs.length === 0) break;
        let fulfilled = 0;
        for (let bStart = 0; bStart < subs.length; bStart += PURGE_BATCH_SIZE) {
          const bEnd = Math.min(bStart + PURGE_BATCH_SIZE, subs.length);
          const batch: Promise<unknown>[] = [];
          for (let s = bStart; s < bEnd; s += 1) {
            const subRow = subs[s];
            if (subRow) {
              batch.push(db.system.push_subscriptions.purge(subRow.id));
            }
          }
          if (batch.length > 0) {
            const results = await Promise.allSettled(batch);
            for (let r = 0; r < results.length; r += 1) {
              const res = results[r];
              if (res && res.status === "fulfilled") {
                fulfilled += 1;
              }
            }
          }
        }
        remaining -= subs.length;
        if (subs.length < pageLimit || fulfilled === 0) break;
      }
    } catch {
      // Best-effort cleanup of push subscriptions for cleared devices.
    }
  }

  let cleared = 0;
  const nowIso = new Date(nowMs).toISOString();
  const clearDevice = async (targetId: number): Promise<void> => {
    await db.system.mobile_devices.purge(targetId);
    await db.system.audit_events.create({
      action: "mobile.device.clear",
      targetType: "mobile_device",
      targetId,
      outcome: "ok",
      summary: "Cleared disconnected mobile device record.",
      createdAt: nowIso,
    });
    cleared += 1;
  };

  for (let start = 0; start < clearable.length; start += PURGE_BATCH_SIZE) {
    const end = Math.min(start + PURGE_BATCH_SIZE, clearable.length);
    const batch: Promise<void>[] = [];
    for (let i = start; i < end; i += 1) {
      const target = clearable[i];
      if (!target) continue;
      batch.push(clearDevice(target.id));
    }
    if (batch.length > 0) {
      await Promise.all(batch);
    }
  }

  return mobileJson(200, { cleared });
}

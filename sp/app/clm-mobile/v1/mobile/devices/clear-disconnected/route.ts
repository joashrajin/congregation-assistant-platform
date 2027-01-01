import type { Db, RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  MAX_DISCONNECTED_SCAN_LIMIT,
  canManageDeviceRow,
  requireAdminDevice,
} from "../../../../../../lib/mobile-admin-pairing";
import { parseMobileDateTimeMs } from "../../../../../../lib/mobile-auth";
import { mobileJson } from "../../../../../../lib/mobile-http";

const CLEAR_IN_CHUNK_SIZE = 250;
const CLEAR_PURGE_BATCH_SIZE = 25;
const CLEAR_NONCE_PAGE_LIMIT = 500;
const CLEAR_NONCE_PER_DEVICE_CAP = 100;
const CLEAR_PUSH_SUB_PER_DEVICE_CAP = 5;

export const access = "anyone";

async function purgeDeviceAndAudit(
  db: Db,
  targetId: number,
  nowIso: string,
): Promise<number> {
  await db.system.mobile_devices.purge(targetId);
  await db.system.audit_events.create({
    action: "mobile.device.clear",
    targetType: "mobile_device",
    targetId,
    outcome: "ok",
    summary: "Cleared disconnected mobile device record.",
    createdAt: nowIso,
  });
  return 1;
}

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
    orderBy: { createdAt: "asc" },
    limit: MAX_DISCONNECTED_SCAN_LIMIT,
    columns: {
      id: true,
      deviceUid: true,
      mode: true,
      participantId: true,
      refreshExpiresAt: true,
      revokedAt: true,
    },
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

  const uidChunks: string[][] = [];
  for (let start = 0; start < clearable.length; start += CLEAR_IN_CHUNK_SIZE) {
    const end = Math.min(start + CLEAR_IN_CHUNK_SIZE, clearable.length);
    const uidChunk: string[] = [];
    for (let i = start; i < end; i += 1) {
      const target = clearable[i];
      if (target) {
        uidChunk.push(target.deviceUid);
      }
    }
    if (uidChunk.length > 0) {
      uidChunks.push(uidChunk);
    }
  }

  for (let c = 0; c < uidChunks.length; c += 1) {
    const uidChunk = uidChunks[c];
    if (!uidChunk || uidChunk.length === 0) continue;

    try {
      const maxNonces = uidChunk.length * CLEAR_NONCE_PER_DEVICE_CAP;
      let processedNonces = 0;
      while (processedNonces < maxNonces) {
        const pageLimit = Math.min(CLEAR_NONCE_PAGE_LIMIT, maxNonces - processedNonces);
        const nonces = await db.system.mobile_request_nonces.list({
          where: { deviceUid: { in: uidChunk } },
          limit: pageLimit,
          columns: { id: true },
        });
        if (nonces.length === 0) break;
        processedNonces += nonces.length;

        let succeeded = 0;
        for (let start = 0; start < nonces.length; start += CLEAR_PURGE_BATCH_SIZE) {
          const end = Math.min(start + CLEAR_PURGE_BATCH_SIZE, nonces.length);
          const batch: Promise<unknown>[] = [];
          for (let i = start; i < end; i += 1) {
            const nonceRow = nonces[i];
            if (nonceRow) {
              batch.push(db.system.mobile_request_nonces.purge(nonceRow.id));
            }
          }
          if (batch.length > 0) {
            const results = await Promise.allSettled(batch);
            for (let r = 0; r < results.length; r += 1) {
              const result = results[r];
              if (result && result.status === "fulfilled") {
                succeeded += 1;
              }
            }
          }
        }

        if (nonces.length < pageLimit || succeeded === 0) {
          break;
        }
      }
    } catch {
      // Best-effort cleanup of replay nonces for cleared devices.
    }

    try {
      const subs = await db.system.push_subscriptions.list({
        where: { deviceUid: { in: uidChunk } },
        limit: uidChunk.length * CLEAR_PUSH_SUB_PER_DEVICE_CAP,
        columns: { id: true },
      });
      for (let start = 0; start < subs.length; start += CLEAR_PURGE_BATCH_SIZE) {
        const end = Math.min(start + CLEAR_PURGE_BATCH_SIZE, subs.length);
        const batch: Promise<unknown>[] = [];
        for (let i = start; i < end; i += 1) {
          const subRow = subs[i];
          if (subRow) {
            batch.push(db.system.push_subscriptions.purge(subRow.id));
          }
        }
        if (batch.length > 0) {
          await Promise.allSettled(batch);
        }
      }
    } catch {
      // Best-effort cleanup of push subscriptions for cleared devices.
    }
  }

  let cleared = 0;
  const nowIso = new Date(nowMs).toISOString();
  for (let start = 0; start < clearable.length; start += CLEAR_PURGE_BATCH_SIZE) {
    const end = Math.min(start + CLEAR_PURGE_BATCH_SIZE, clearable.length);
    const batch: Promise<number>[] = [];
    for (let i = start; i < end; i += 1) {
      const target = clearable[i];
      if (!target) continue;
      batch.push(purgeDeviceAndAudit(db, target.id, nowIso));
    }
    if (batch.length > 0) {
      const results = await Promise.all(batch);
      for (let r = 0; r < results.length; r += 1) {
        cleared += results[r] ?? 0;
      }
    }
  }

  return mobileJson(200, { cleared });
}

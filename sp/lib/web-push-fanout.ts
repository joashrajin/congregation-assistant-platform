import type { Db } from "spacepress/server";
import { readVapidConfig, sendWebPushNotification } from "./web-push-sender";

export type WebPushCategory = "messages" | "assignments" | "inbox" | "reports";

interface PushSubscriptionTargetRow {
  id: number;
  deviceUid: string;
  participantId: number;
  endpoint: string;
  p256dh: string;
  authSecret: string;
  notifyMessages: boolean;
  notifyAssignments: boolean;
  notifyInbox: boolean;
  notifyReports: boolean;
}

interface DeviceStatusRow {
  deviceUid: string;
  revokedAt?: string | null;
}

interface ParticipantStatusRow {
  id: number;
  active: boolean;
}

export interface PurgePushSubscriptionsFilter {
  deviceUid?: string;
  participantId?: number;
}

export interface WebPushFanoutOptions {
  category: WebPushCategory;
  payload: Record<string, unknown>;
  participantIds?: number[];
  excludeDeviceUid?: string;
  maxSubscriptions?: number;
}

export interface WebPushFanoutResult {
  sent: number;
  skipped: boolean;
  purged: number;
  failed: number;
}

const DEFAULT_MAX_SUBSCRIPTIONS = 500;
const STATUS_LOOKUP_LIMIT = 2500;
const BATCH_SIZE = 4;

/**
 * Best-effort helper to purge `push_subscriptions` rows for a revoked/disconnected
 * device (`deviceUid`) or a deactivated participant (`participantId`).
 * Never logs endpoints or keys, and never throws.
 */
export async function purgePushSubscriptions(
  db: Db,
  filter: PurgePushSubscriptionsFilter,
): Promise<number> {
  let purged = 0;
  try {
    const rawDeviceUid = filter.deviceUid;
    const deviceUid = typeof rawDeviceUid === "string" ? rawDeviceUid.trim() : "";
    const rawParticipantId = filter.participantId;
    const participantId =
      typeof rawParticipantId === "number" &&
      Number.isInteger(rawParticipantId) &&
      rawParticipantId >= 1
        ? rawParticipantId
        : 0;

    if (deviceUid !== "") {
      const subs = await db.system.push_subscriptions.list({
        where: { deviceUid },
        limit: 50,
        columns: { id: true },
      });
      for (let i = 0; i < subs.length; i += 1) {
        const sub = subs[i];
        if (!sub) continue;
        try {
          await db.system.push_subscriptions.purge(sub.id);
          purged += 1;
        } catch {
          // Best-effort cleanup of push subscriptions.
        }
      }
    } else if (participantId > 0) {
      const subs = await db.system.push_subscriptions.list({
        where: { participantId },
        limit: 500,
        columns: { id: true },
      });
      for (let i = 0; i < subs.length; i += 1) {
        const sub = subs[i];
        if (!sub) continue;
        try {
          await db.system.push_subscriptions.purge(sub.id);
          purged += 1;
        } catch {
          // Best-effort cleanup of push subscriptions.
        }
      }
    }
  } catch {
    // Best-effort cleanup of push subscriptions.
  }
  return purged;
}

function isCategoryEnabled(row: PushSubscriptionTargetRow, category: WebPushCategory): boolean {
  if (category === "messages") return row.notifyMessages === true;
  if (category === "assignments") return row.notifyAssignments === true;
  if (category === "inbox") return row.notifyInbox === true;
  return row.notifyReports === true;
}

function isParticipantAllowed(
  participantId: number,
  allowlist: number[] | undefined,
): boolean {
  if (!allowlist) return true;
  for (let i = 0; i < allowlist.length; i += 1) {
    if (allowlist[i] === participantId) return true;
  }
  return false;
}

async function deliverOne(
  db: Db,
  sub: PushSubscriptionTargetRow,
  payload: Record<string, unknown>,
  result: WebPushFanoutResult,
): Promise<void> {
  try {
    const res = await sendWebPushNotification(
      {
        endpoint: sub.endpoint,
        p256dh: sub.p256dh,
        authSecret: sub.authSecret,
      },
      payload,
    );
    if (res.ok) {
      result.sent += 1;
      return;
    }
    if (res.gone) {
      try {
        await db.system.push_subscriptions.purge(sub.id);
        result.purged += 1;
      } catch {
        result.failed += 1;
      }
      return;
    }
    result.failed += 1;
  } catch {
    result.failed += 1;
  }
}

/**
 * Best-effort bounded RFC 8291/8292 Web Push fan-out helper.
 *
 * - Returns immediately with zero DB reads when VAPID is not configured.
 * - Filters out revoked/missing devices and inactive/missing participants (fails closed on lookup error).
 * - Auto-purges stale subscriptions whose owning device is revoked or missing.
 * - Filters by category flag, optional participantIds allowlist, and optional excludeDeviceUid.
 * - Sends in bounded batches of at most 4 concurrent deliveries (<= 5).
 * - Auto-purges subscriptions returning `gone: true` (HTTP 404/410).
 * - Never logs endpoints, keys, or notification payloads, and never throws.
 */
export async function fanOutWebPush(
  db: Db,
  options: WebPushFanoutOptions,
): Promise<WebPushFanoutResult> {
  const result: WebPushFanoutResult = {
    sent: 0,
    skipped: false,
    purged: 0,
    failed: 0,
  };

  let configured = false;
  try {
    configured = readVapidConfig() !== null;
  } catch {
    result.skipped = true;
    return result;
  }
  if (!configured) {
    result.skipped = true;
    return result;
  }

  if (options.participantIds && options.participantIds.length === 0) {
    return result;
  }

  let rows: PushSubscriptionTargetRow[] = [];
  try {
    const limit =
      typeof options.maxSubscriptions === "number" && options.maxSubscriptions > 0
        ? Math.min(options.maxSubscriptions, 1000)
        : DEFAULT_MAX_SUBSCRIPTIONS;
    rows = await db.system.push_subscriptions.list({ limit });
  } catch {
    return result;
  }

  if (rows.length === 0) {
    return result;
  }

  let deviceRows: DeviceStatusRow[] = [];
  let participantRows: ParticipantStatusRow[] = [];
  try {
    const [devices, participants] = await Promise.all([
      db.system.mobile_devices.list({
        limit: STATUS_LOOKUP_LIMIT,
        columns: { deviceUid: true, revokedAt: true },
      }),
      db.system.participants.list({
        where: { active: true },
        limit: STATUS_LOOKUP_LIMIT,
        columns: { id: true, active: true },
      }),
    ]);
    deviceRows = devices;
    participantRows = participants;
  } catch {
    // Fail closed if active device or participant status cannot be verified.
    return result;
  }

  const activeDeviceUids = new Set<string>();
  for (let i = 0; i < deviceRows.length; i += 1) {
    const d = deviceRows[i];
    if (!d) continue;
    const rawRevokedAt = d.revokedAt;
    const revokedAt = typeof rawRevokedAt === "string" ? rawRevokedAt.trim() : "";
    const rawUid = d.deviceUid;
    if (revokedAt === "" && typeof rawUid === "string") {
      if (rawUid.trim() !== "") {
        activeDeviceUids.add(rawUid);
      }
    }
  }

  const activeParticipantIds = new Set<number>();
  for (let i = 0; i < participantRows.length; i += 1) {
    const p = participantRows[i];
    if (!p) continue;
    const pid = p.id;
    if (p.active === true && typeof pid === "number") {
      activeParticipantIds.add(pid);
    }
  }

  const excludeUid =
    typeof options.excludeDeviceUid === "string" && options.excludeDeviceUid.trim() !== ""
      ? options.excludeDeviceUid.trim()
      : null;

  const staleDeviceSubIds: number[] = [];
  const targets: PushSubscriptionTargetRow[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;
    if (!activeDeviceUids.has(row.deviceUid)) {
      staleDeviceSubIds.push(row.id);
      continue;
    }
    if (!activeParticipantIds.has(row.participantId)) continue;
    if (!isCategoryEnabled(row, options.category)) continue;
    if (!isParticipantAllowed(row.participantId, options.participantIds)) continue;
    if (excludeUid && row.deviceUid === excludeUid) continue;
    targets.push(row);
  }

  for (let i = 0; i < staleDeviceSubIds.length; i += 1) {
    const staleId = staleDeviceSubIds[i];
    if (typeof staleId !== "number") continue;
    try {
      await db.system.push_subscriptions.purge(staleId);
      result.purged += 1;
    } catch {
      // Best-effort cleanup of stale subscriptions for revoked/missing devices.
    }
  }

  for (let offset = 0; offset < targets.length; offset += BATCH_SIZE) {
    const s0 = targets[offset];
    const s1 = targets[offset + 1];
    const s2 = targets[offset + 2];
    const s3 = targets[offset + 3];
    const pending: Promise<void>[] = [];
    if (s0) pending.push(deliverOne(db, s0, options.payload, result));
    if (s1) pending.push(deliverOne(db, s1, options.payload, result));
    if (s2) pending.push(deliverOne(db, s2, options.payload, result));
    if (s3) pending.push(deliverOne(db, s3, options.payload, result));
    await Promise.all(pending);
  }

  return result;
}

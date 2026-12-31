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
const BATCH_SIZE = 4;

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

  const excludeUid =
    typeof options.excludeDeviceUid === "string" && options.excludeDeviceUid.trim() !== ""
      ? options.excludeDeviceUid.trim()
      : null;

  const targets: PushSubscriptionTargetRow[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;
    if (!isCategoryEnabled(row, options.category)) continue;
    if (!isParticipantAllowed(row.participantId, options.participantIds)) continue;
    if (excludeUid && row.deviceUid === excludeUid) continue;
    targets.push(row);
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

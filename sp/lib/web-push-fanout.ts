import {
  readVapidConfig,
  sendWebPushNotification,
  type PushSendResult,
  type PushSubscriptionTarget,
  type VapidConfig,
} from "./web-push-sender";

export type WebPushCategory = "messages" | "assignments" | "inbox" | "reports";

export interface PushSubscriptionRow {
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

export interface WebPushFanoutDb {
  system: {
    push_subscriptions: {
      list: (opts: { limit: number }) => Promise<PushSubscriptionRow[]>;
      purge: (id: number) => Promise<void>;
    };
  };
}

export interface WebPushFanoutOptions {
  category: WebPushCategory;
  payload: Record<string, unknown>;
  participantIds?: number[];
  excludeDeviceUid?: string;
  maxSubscriptions?: number;
  sendFn?: (
    target: PushSubscriptionTarget,
    payload: Record<string, unknown>,
    vapidOverride?: VapidConfig,
  ) => Promise<PushSendResult>;
}

export interface WebPushFanoutResult {
  sent: number;
  skipped: boolean;
  purged: number;
  failed: number;
}

const DEFAULT_MAX_SUBSCRIPTIONS = 500;
const BATCH_SIZE = 4;

function isCategoryEnabled(row: PushSubscriptionRow, category: WebPushCategory): boolean {
  if (category === "messages") return row.notifyMessages === true;
  if (category === "assignments") return row.notifyAssignments === true;
  if (category === "inbox") return row.notifyInbox === true;
  return row.notifyReports === true;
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
  db: WebPushFanoutDb,
  options: WebPushFanoutOptions,
): Promise<WebPushFanoutResult> {
  const result: WebPushFanoutResult = {
    sent: 0,
    skipped: false,
    purged: 0,
    failed: 0,
  };

  let vapid: VapidConfig | null = null;
  try {
    vapid = readVapidConfig();
  } catch {
    result.skipped = true;
    return result;
  }
  if (!vapid) {
    result.skipped = true;
    return result;
  }

  if (options.participantIds && options.participantIds.length === 0) {
    return result;
  }

  let rows: PushSubscriptionRow[] = [];
  try {
    const limit =
      typeof options.maxSubscriptions === "number" && options.maxSubscriptions > 0
        ? Math.min(options.maxSubscriptions, 1000)
        : DEFAULT_MAX_SUBSCRIPTIONS;
    rows = await db.system.push_subscriptions.list({ limit });
  } catch {
    return result;
  }

  const allowedSet =
    options.participantIds && options.participantIds.length > 0
      ? new Set<number>(options.participantIds)
      : null;
  const excludeUid =
    typeof options.excludeDeviceUid === "string" && options.excludeDeviceUid.trim() !== ""
      ? options.excludeDeviceUid.trim()
      : null;

  const targets: PushSubscriptionRow[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;
    if (!isCategoryEnabled(row, options.category)) continue;
    if (allowedSet && !allowedSet.has(row.participantId)) continue;
    if (excludeUid && row.deviceUid === excludeUid) continue;
    targets.push(row);
  }

  const sendFn = options.sendFn ?? sendWebPushNotification;
  const vapidConfig = vapid;

  for (let offset = 0; offset < targets.length; offset += BATCH_SIZE) {
    const batch: PushSubscriptionRow[] = [];
    for (let k = 0; k < BATCH_SIZE && offset + k < targets.length; k += 1) {
      const candidate = targets[offset + k];
      if (candidate) batch.push(candidate);
    }

    const batchPromises = batch.map(async (sub): Promise<void> => {
      try {
        const res = await sendFn(
          {
            endpoint: sub.endpoint,
            p256dh: sub.p256dh,
            authSecret: sub.authSecret,
          },
          options.payload,
          vapidConfig,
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
    });

    await Promise.all(batchPromises);
  }

  return result;
}

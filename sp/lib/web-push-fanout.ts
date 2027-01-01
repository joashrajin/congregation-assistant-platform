import type { Db, SystemDb } from "spacepress/server";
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
const PARTICIPANT_QUERY_CHUNK_SIZE = 250;

function deviceKey(deviceUid: string): string {
  return `d:${deviceUid}`;
}

function participantKey(participantId: number): string {
  return `p:${participantId}`;
}

function subscriptionKey(subId: number): string {
  return `s:${subId}`;
}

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
  allowedLookup: Record<string, true> | null,
): boolean {
  if (!allowedLookup) return true;
  return Object.hasOwn(allowedLookup, participantKey(participantId));
}

async function queryPushSubscriptionsPage(
  db: SystemDb,
  category: WebPushCategory,
  participantChunk: number[] | null,
  limit: number,
): Promise<PushSubscriptionTargetRow[]> {
  if (participantChunk !== null) {
    if (category === "messages") {
      return db.push_subscriptions.list({
        where: { notifyMessages: true, participantId: { in: participantChunk } },
        limit,
        columns: {
          id: true,
          deviceUid: true,
          participantId: true,
          endpoint: true,
          p256dh: true,
          authSecret: true,
          notifyMessages: true,
          notifyAssignments: true,
          notifyInbox: true,
          notifyReports: true,
        },
      });
    }
    if (category === "assignments") {
      return db.push_subscriptions.list({
        where: { notifyAssignments: true, participantId: { in: participantChunk } },
        limit,
        columns: {
          id: true,
          deviceUid: true,
          participantId: true,
          endpoint: true,
          p256dh: true,
          authSecret: true,
          notifyMessages: true,
          notifyAssignments: true,
          notifyInbox: true,
          notifyReports: true,
        },
      });
    }
    if (category === "inbox") {
      return db.push_subscriptions.list({
        where: { notifyInbox: true, participantId: { in: participantChunk } },
        limit,
        columns: {
          id: true,
          deviceUid: true,
          participantId: true,
          endpoint: true,
          p256dh: true,
          authSecret: true,
          notifyMessages: true,
          notifyAssignments: true,
          notifyInbox: true,
          notifyReports: true,
        },
      });
    }
    return db.push_subscriptions.list({
      where: { notifyReports: true, participantId: { in: participantChunk } },
      limit,
      columns: {
        id: true,
        deviceUid: true,
        participantId: true,
        endpoint: true,
        p256dh: true,
        authSecret: true,
        notifyMessages: true,
        notifyAssignments: true,
        notifyInbox: true,
        notifyReports: true,
      },
    });
  }

  if (category === "messages") {
    return db.push_subscriptions.list({
      where: { notifyMessages: true },
      limit,
      columns: {
        id: true,
        deviceUid: true,
        participantId: true,
        endpoint: true,
        p256dh: true,
        authSecret: true,
        notifyMessages: true,
        notifyAssignments: true,
        notifyInbox: true,
        notifyReports: true,
      },
    });
  }
  if (category === "assignments") {
    return db.push_subscriptions.list({
      where: { notifyAssignments: true },
      limit,
      columns: {
        id: true,
        deviceUid: true,
        participantId: true,
        endpoint: true,
        p256dh: true,
        authSecret: true,
        notifyMessages: true,
        notifyAssignments: true,
        notifyInbox: true,
        notifyReports: true,
      },
    });
  }
  if (category === "inbox") {
    return db.push_subscriptions.list({
      where: { notifyInbox: true },
      limit,
      columns: {
        id: true,
        deviceUid: true,
        participantId: true,
        endpoint: true,
        p256dh: true,
        authSecret: true,
        notifyMessages: true,
        notifyAssignments: true,
        notifyInbox: true,
        notifyReports: true,
      },
    });
  }
  return db.push_subscriptions.list({
    where: { notifyReports: true },
    limit,
    columns: {
      id: true,
      deviceUid: true,
      participantId: true,
      endpoint: true,
      p256dh: true,
      authSecret: true,
      notifyMessages: true,
      notifyAssignments: true,
      notifyInbox: true,
      notifyReports: true,
    },
  });
}

async function deliverOne(
  sub: PushSubscriptionTargetRow,
  payload: Record<string, unknown>,
  result: WebPushFanoutResult,
  staleIds: number[],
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
      staleIds.push(sub.id);
      return;
    }
    result.failed += 1;
  } catch {
    result.failed += 1;
  }
}

async function purgeOne(
  db: SystemDb,
  subId: number,
  result: WebPushFanoutResult,
  countFailure = true,
): Promise<void> {
  try {
    await db.push_subscriptions.purge(subId);
    result.purged += 1;
  } catch {
    if (countFailure) {
      result.failed += 1;
    }
  }
}

function collectTargetRows(
  rows: PushSubscriptionTargetRow[],
  targets: PushSubscriptionTargetRow[],
  seenSubIds: Record<string, true>,
  limit: number,
  category: WebPushCategory,
  allowedLookup: Record<string, true> | null,
  excludeUid: string | null,
): void {
  for (let i = 0; i < rows.length; i += 1) {
    if (targets.length >= limit) break;
    const row = rows[i];
    if (!row) continue;
    const subKey = subscriptionKey(row.id);
    if (Object.hasOwn(seenSubIds, subKey)) continue;
    if (!isCategoryEnabled(row, category)) continue;
    if (!isParticipantAllowed(row.participantId, allowedLookup)) continue;
    if (excludeUid && row.deviceUid === excludeUid) continue;
    seenSubIds[subKey] = true;
    targets.push(row);
  }
}

/**
 * Best-effort bounded RFC 8291/8292 Web Push fan-out helper operating on `SystemDb`.
 *
 * - Returns immediately with zero DB reads when VAPID is not configured.
 * - Filters at the database layer by category flag, `columns` projection, and
 *   chunked `participantId` IN queries (<= 250 IDs per chunk).
 * - Filters out revoked/missing devices and inactive/missing participants (fails closed on lookup error).
 * - Sends in bounded batches of at most 4 concurrent deliveries (<= 4).
 * - Auto-purges stale subscriptions for revoked/missing devices and subscriptions
 *   returning `gone: true` (HTTP 404/410) in bounded batches after delivery waves finish.
 * - Never logs endpoints, keys, or notification payloads, and never throws.
 */
export async function fanOutWebPushSystem(
  db: SystemDb,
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

  let allowedLookup: Record<string, true> | null = null;
  let uniqueParticipantIds: number[] | null = null;
  const inputParticipantIds = options.participantIds;
  if (inputParticipantIds !== undefined) {
    if (inputParticipantIds.length === 0) {
      return result;
    }
    const lookup: Record<string, true> = {};
    const deduped: number[] = [];
    for (let i = 0; i < inputParticipantIds.length; i += 1) {
      const pid = inputParticipantIds[i];
      if (typeof pid !== "number") continue;
      const key = participantKey(pid);
      if (!Object.hasOwn(lookup, key)) {
        lookup[key] = true;
        deduped.push(pid);
      }
    }
    if (deduped.length === 0) {
      return result;
    }
    allowedLookup = lookup;
    uniqueParticipantIds = deduped;
  }

  const limit =
    typeof options.maxSubscriptions === "number" && options.maxSubscriptions > 0
      ? Math.min(options.maxSubscriptions, 1000)
      : DEFAULT_MAX_SUBSCRIPTIONS;

  const excludeUid =
    typeof options.excludeDeviceUid === "string" && options.excludeDeviceUid.trim() !== ""
      ? options.excludeDeviceUid.trim()
      : null;

  const candidates: PushSubscriptionTargetRow[] = [];
  const seenSubIds: Record<string, true> = {};

  try {
    if (uniqueParticipantIds === null) {
      const rows = await queryPushSubscriptionsPage(db, options.category, null, limit);
      collectTargetRows(
        rows,
        candidates,
        seenSubIds,
        limit,
        options.category,
        allowedLookup,
        excludeUid,
      );
    } else {
      for (
        let start = 0;
        start < uniqueParticipantIds.length && candidates.length < limit;
        start += PARTICIPANT_QUERY_CHUNK_SIZE
      ) {
        const remaining = limit - candidates.length;
        const end =
          start + PARTICIPANT_QUERY_CHUNK_SIZE < uniqueParticipantIds.length
            ? start + PARTICIPANT_QUERY_CHUNK_SIZE
            : uniqueParticipantIds.length;
        const chunk: number[] = [];
        for (let j = start; j < end; j += 1) {
          const pid = uniqueParticipantIds[j];
          if (pid !== undefined) {
            chunk.push(pid);
          }
        }
        if (chunk.length === 0) continue;
        const rows = await queryPushSubscriptionsPage(db, options.category, chunk, remaining);
        collectTargetRows(
          rows,
          candidates,
          seenSubIds,
          limit,
          options.category,
          allowedLookup,
          excludeUid,
        );
      }
    }
  } catch {
    return result;
  }

  if (candidates.length === 0) {
    return result;
  }

  let deviceRows: DeviceStatusRow[] = [];
  let participantRows: ParticipantStatusRow[] = [];
  try {
    const [devices, participants] = await Promise.all([
      db.mobile_devices.list({
        limit: STATUS_LOOKUP_LIMIT,
        columns: { deviceUid: true, revokedAt: true },
      }),
      db.participants.list({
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

  const activeDeviceUids: Record<string, true> = {};
  for (let i = 0; i < deviceRows.length; i += 1) {
    const d = deviceRows[i];
    if (!d) continue;
    const rawRevokedAt = d.revokedAt;
    const revokedAt = typeof rawRevokedAt === "string" ? rawRevokedAt.trim() : "";
    const rawUid = d.deviceUid;
    if (revokedAt === "" && typeof rawUid === "string") {
      if (rawUid.trim() !== "") {
        activeDeviceUids[deviceKey(rawUid)] = true;
      }
    }
  }

  const activeParticipantIds: Record<string, true> = {};
  for (let i = 0; i < participantRows.length; i += 1) {
    const p = participantRows[i];
    if (!p) continue;
    const pid = p.id;
    if (p.active === true && typeof pid === "number") {
      activeParticipantIds[participantKey(pid)] = true;
    }
  }

  const staleDeviceSubIds: number[] = [];
  const targets: PushSubscriptionTargetRow[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const row = candidates[i];
    if (!row) continue;
    if (!Object.hasOwn(activeDeviceUids, deviceKey(row.deviceUid))) {
      staleDeviceSubIds.push(row.id);
      continue;
    }
    if (!Object.hasOwn(activeParticipantIds, participantKey(row.participantId))) continue;
    targets.push(row);
  }

  const staleIds: number[] = [];

  for (let offset = 0; offset < targets.length; offset += BATCH_SIZE) {
    const s0 = targets[offset];
    const s1 = targets[offset + 1];
    const s2 = targets[offset + 2];
    const s3 = targets[offset + 3];
    const pending: Promise<void>[] = [];
    if (s0) pending.push(deliverOne(s0, options.payload, result, staleIds));
    if (s1) pending.push(deliverOne(s1, options.payload, result, staleIds));
    if (s2) pending.push(deliverOne(s2, options.payload, result, staleIds));
    if (s3) pending.push(deliverOne(s3, options.payload, result, staleIds));
    await Promise.all(pending);
  }

  for (let offset = 0; offset < staleDeviceSubIds.length; offset += BATCH_SIZE) {
    const id0 = staleDeviceSubIds[offset];
    const id1 = staleDeviceSubIds[offset + 1];
    const id2 = staleDeviceSubIds[offset + 2];
    const id3 = staleDeviceSubIds[offset + 3];
    const pendingPurges: Promise<void>[] = [];
    if (id0 !== undefined) pendingPurges.push(purgeOne(db, id0, result, false));
    if (id1 !== undefined) pendingPurges.push(purgeOne(db, id1, result, false));
    if (id2 !== undefined) pendingPurges.push(purgeOne(db, id2, result, false));
    if (id3 !== undefined) pendingPurges.push(purgeOne(db, id3, result, false));
    await Promise.all(pendingPurges);
  }

  for (let offset = 0; offset < staleIds.length; offset += BATCH_SIZE) {
    const id0 = staleIds[offset];
    const id1 = staleIds[offset + 1];
    const id2 = staleIds[offset + 2];
    const id3 = staleIds[offset + 3];
    const pendingPurges: Promise<void>[] = [];
    if (id0 !== undefined) pendingPurges.push(purgeOne(db, id0, result, true));
    if (id1 !== undefined) pendingPurges.push(purgeOne(db, id1, result, true));
    if (id2 !== undefined) pendingPurges.push(purgeOne(db, id2, result, true));
    if (id3 !== undefined) pendingPurges.push(purgeOne(db, id3, result, true));
    await Promise.all(pendingPurges);
  }

  return result;
}

/**
 * Convenience wrapper accepting a route/mutation `Db` handle and delegating to
 * `fanOutWebPushSystem(db.system, options)`.
 */
export async function fanOutWebPush(
  db: Db,
  options: WebPushFanoutOptions,
): Promise<WebPushFanoutResult> {
  return fanOutWebPushSystem(db.system, options);
}

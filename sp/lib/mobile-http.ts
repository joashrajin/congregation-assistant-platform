import { randomBytes } from "node:crypto";
import type { Db, RouteResponse } from "spacepress/server";
import { constantTimeEqualHex, readValidConfiguredKeys } from "./crypto";
import {
  MOBILE_NEVER_EXPIRES,
  MOBILE_NEVER_EXPIRES_ISO,
  MOBILE_TIMESTAMP_SKEW_SEC,
  buildCanonicalRequest,
  computeInboxVersion,
  defaultPlanForParticipant,
  deriveInboxVersionToken,
  formatDayLabel,
  formatMobileDateTime,
  hashMobileSecret,
  isValidIsoDate,
  parseMobileDateTimeMs,
  parseScopesJson,
  verifyMobileSignature,
} from "./mobile-auth";

export const MOBILE_LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000;
export const MOBILE_NONCE_PRUNE_BATCH_SIZE = 20;
const MOBILE_NONCE_PRUNE_THRESHOLD = 10;
const MOBILE_NONCE_PRUNE_CONCURRENCY = 5;

export interface QueryLike {
  entries(): [string, string][];
}

export interface QueryGetter {
  get(name: string): string | null | undefined;
}

export interface MobileDateRange {
  today: string;
  fromDate: string;
  toDate: string;
}

export type MobileDateRangeResult =
  | { ok: true; range: MobileDateRange; error: null }
  | { ok: false; range: null; error: RouteResponse };

export interface MobileTerminologySettings {
  midweekMeetingDay: string;
  weekendMeetingDay: string;
  publicTalkLabel: string;
}

export interface MobileTerminology {
  midweekMeetingDay: string;
  midweekMeetingDayLabel: string;
  midweekMeetingLabel: string;
  weekendMeetingDay: string;
  weekendMeetingDayLabel: string;
  weekendMeetingLabel: string;
  publicTalkLabel: string;
}

const DEFAULT_DATE_RANGE_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

export type QueryParamSource = QueryGetter | Record<string, string>;

export function readQueryParam(
  query: QueryParamSource,
  name: string,
): string | null | undefined {
  if (typeof (query as QueryGetter).get === "function") {
    return (query as QueryGetter).get(name);
  }
  const record = query as Record<string, string>;
  return Object.hasOwn(record, name) ? record[name] : undefined;
}

export function parseMobileDateRange(
  query: QueryParamSource,
  nowMs?: number,
): MobileDateRangeResult {
  const referenceMs = typeof nowMs === "number" ? nowMs : Date.now();
  const today = new Date(referenceMs).toISOString().slice(0, 10);
  const fromParam = (readQueryParam(query, "from") ?? "").trim();
  const toParam = (readQueryParam(query, "to") ?? "").trim();
  const fromDate = fromParam !== "" ? fromParam : today;
  const toDate =
    toParam !== ""
      ? toParam
      : new Date(referenceMs + DEFAULT_DATE_RANGE_DAYS * DAY_MS).toISOString().slice(0, 10);

  if (!isValidIsoDate(fromDate) || !isValidIsoDate(toDate) || fromDate > toDate) {
    return {
      ok: false,
      range: null,
      error: mobileError(
        400,
        "invalid_date_range",
        "from and to must be valid YYYY-MM-DD dates with from <= to.",
      ),
    };
  }

  return {
    ok: true,
    range: {
      today,
      fromDate,
      toDate,
    },
    error: null,
  };
}

export function buildMobileTerminology(
  settings?: MobileTerminologySettings | null,
): MobileTerminology {
  const midweekDay = settings ? settings.midweekMeetingDay : "thursday";
  const weekendDay = settings ? settings.weekendMeetingDay : "sunday";
  const midweekLabel = formatDayLabel(midweekDay);
  const weekendLabel = formatDayLabel(weekendDay);
  const publicTalkLabel = settings ? settings.publicTalkLabel : "Public talk";

  return {
    midweekMeetingDay: midweekDay,
    midweekMeetingDayLabel: midweekLabel,
    midweekMeetingLabel: `${midweekLabel} meeting`,
    weekendMeetingDay: weekendDay,
    weekendMeetingDayLabel: weekendLabel,
    weekendMeetingLabel: `${weekendLabel} meeting`,
    publicTalkLabel,
  };
}

export const MOBILE_SECURITY_HEADERS: Record<string, string> = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export function mobileJson(status: number, payload: unknown): RouteResponse {
  return {
    status,
    headers: MOBILE_SECURITY_HEADERS,
    body: JSON.stringify(payload),
  };
}

export function mobileError(status: number, code: string, message: string): RouteResponse {
  return mobileJson(status, {
    code: `clm_${code}`,
    message,
    data: { status },
  });
}

export function getHeader(headers: Record<string, string>, name: string): string {
  const target = name.toLowerCase();
  const entries = Object.entries(headers);
  for (let i = 0; i < entries.length; i += 1) {
    const pair = entries[i];
    if (pair && pair[0].toLowerCase() === target) {
      return pair[1].trim();
    }
  }
  return "";
}

export type StrictQueryResult =
  | { ok: true; query: Record<string, string>; error: null }
  | { ok: false; query: null; error: RouteResponse };

export function extractStrictQueryRecord(query: QueryLike): StrictQueryResult {
  const out: Record<string, string> = {};
  const seen = new Set<string>();
  const entries = query.entries();
  for (let i = 0; i < entries.length; i += 1) {
    const pair = entries[i];
    if (!pair) {
      return {
        ok: false,
        query: null,
        error: mobileError(400, "invalid_query", "Query parameters must have non-empty unique keys."),
      };
    }
    const key = pair[0] ?? "";
    const val = pair[1] ?? "";
    if (key === "" || key === "__proto__") {
      return {
        ok: false,
        query: null,
        error: mobileError(400, "invalid_query", "Query parameters must have non-empty unique keys."),
      };
    }
    if (seen.has(key)) {
      return {
        ok: false,
        query: null,
        error: mobileError(400, "invalid_query", "Duplicate query parameter keys are not allowed."),
      };
    }
    seen.add(key);
    out[key] = val;
  }
  return { ok: true, query: out, error: null };
}

export function parseJsonObject(raw: string): Record<string, unknown> | null {
  if (raw.trim() === "") {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export interface AuthenticatedMobileDevice {
  deviceRowId: number;
  deviceUid: string;
  participantRowId: number;
  participantUid: string;
  participantDisplayName: string;
  participantGroupLabel: string | null;
  participantRoleKind:
    | "publisher"
    | "group_overseer"
    | "ministerial_servant"
    | "elder"
    | "secretary"
    | "coordinator";
  participantPrivacyAckRev: number;
  mode: "participant" | "admin";
  platform: "android" | "web";
  scopes: string[];
  accessExpiresAt: string;
  refreshExpiresAt: string;
  presentedTokenHash: string;
  tokenKey: Buffer;
}

export interface MobileWorkspaceSettings {
  congregationName: string;
  timezone: string;
  midweekMeetingDay: string;
  weekendMeetingDay: string;
  publicTalkLabel: string;
  privacyNoticeEnabled: boolean;
  privacyNoticeRevision: number;
  updatedAt: string;
}

export type MobileAuthResult =
  | {
      ok: true;
      device: AuthenticatedMobileDevice;
      query: Record<string, string>;
      workspaceSettings: MobileWorkspaceSettings | null;
      error: null;
    }
  | {
      ok: false;
      device: null;
      query: null;
      workspaceSettings: null;
      error: RouteResponse;
    };

export interface MobileAuthRequest {
  headers: Record<string, string>;
  query: QueryLike;
  body: string;
}

export interface PrivacyNoticeSettingsLike {
  privacyNoticeEnabled: boolean;
  privacyNoticeRevision: number;
  privacyNoticeText?: string | null;
}

export function isPrivacyNoticeAckPending(
  settings: PrivacyNoticeSettingsLike | null | undefined,
  participantPrivacyAckRev: number,
): boolean {
  return Boolean(
    settings &&
      settings.privacyNoticeEnabled &&
      settings.privacyNoticeText &&
      settings.privacyNoticeText.trim() !== "" &&
      participantPrivacyAckRev < settings.privacyNoticeRevision,
  );
}

export interface RequireMobileAuthOptions {
  method: string;
  routePath: string;
  requiredScopes?: readonly string[];
  isRefresh?: boolean;
  skipLastSeenUpdate?: boolean;
  allowUnacknowledgedPrivacyNotice?: boolean;
}

export type RequireMobileAuthResult =
  | {
      ok: true;
      device: AuthenticatedMobileDevice;
      query: Record<string, string>;
      workspaceSettings: MobileWorkspaceSettings | null;
    }
  | { ok: false; response: RouteResponse };

export function resolveMobileAuthResult(auth: MobileAuthResult): RequireMobileAuthResult {
  if (!auth.ok || !auth.device || !auth.query) {
    return {
      ok: false,
      response: auth.error ?? mobileError(401, "mobile_auth_failed", "Unauthorized"),
    };
  }
  return {
    ok: true,
    device: auth.device,
    query: auth.query,
    workspaceSettings: auth.workspaceSettings ?? null,
  };
}

export async function requireMobileAuth(
  request: MobileAuthRequest,
  db: Db,
  options: RequireMobileAuthOptions,
): Promise<RequireMobileAuthResult> {
  const defaultScopes: readonly string[] = [];
  const auth = await authenticateMobileRequest({
    method: options.method,
    routePath: options.routePath,
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
    requiredScopes: options.requiredScopes ?? defaultScopes,
    isRefresh: options.isRefresh,
    skipLastSeenUpdate: options.skipLastSeenUpdate,
    allowUnacknowledgedPrivacyNotice: options.allowUnacknowledgedPrivacyNotice,
  });
  return resolveMobileAuthResult(auth);
}

async function recordMobileNonce(
  db: Db,
  deviceUid: string,
  nonceHash: string,
  expiresAt: string,
): Promise<boolean> {
  try {
    await db.system.mobile_request_nonces.create({
      deviceUid,
      nonceHash,
      expiresAt,
    });
    return true;
  } catch (err) {
    const raw: unknown = err;
    if (typeof raw === "object" && raw !== null) {
      const candidate = raw as { status?: unknown; code?: unknown };
      if (candidate.status === 409 && candidate.code === "unique_violation") {
        return false;
      }
    }
    throw err;
  }
}

async function loadDefaultPrivacyNoticeSettings(
  db: Db,
  checkPrivacyNotice: boolean,
): Promise<MobileWorkspaceSettings | null> {
  if (!checkPrivacyNotice) {
    return null;
  }
  const rows = await db.system.workspace_settings.list({
    where: { singletonKey: "default" },
    limit: 1,
    columns: {
      congregationName: true,
      timezone: true,
      midweekMeetingDay: true,
      weekendMeetingDay: true,
      publicTalkLabel: true,
      privacyNoticeEnabled: true,
      privacyNoticeRevision: true,
      updatedAt: true,
    },
  });
  return rows[0] ?? null;
}

export async function pruneExpiredMobileNonces(db: Db, nowIso: string): Promise<number> {
  const expired = await db.system.mobile_request_nonces.list({
    where: { expiresAt: { lt: nowIso } },
    limit: MOBILE_NONCE_PRUNE_BATCH_SIZE,
    columns: { id: true },
  });
  if (expired.length === 0) {
    return 0;
  }
  let purged = 0;
  for (let offset = 0; offset < expired.length; offset += MOBILE_NONCE_PRUNE_CONCURRENCY) {
    const batch = expired.slice(offset, offset + MOBILE_NONCE_PRUNE_CONCURRENCY);
    const results = await Promise.allSettled(
      batch.map(async (row) => {
        await db.system.mobile_request_nonces.purge(row.id);
      }),
    );
    for (let i = 0; i < results.length; i += 1) {
      const result = results[i];
      if (!result) continue;
      if (result.status === "fulfilled") {
        purged += 1;
      }
    }
  }
  return purged;
}

export async function authenticateMobileRequest(params: {
  method: string;
  routePath: string;
  headers: Record<string, string>;
  query: QueryLike;
  body: string;
  db: Db;
  requiredScopes: readonly string[];
  isRefresh?: boolean;
  skipLastSeenUpdate?: boolean;
  allowUnacknowledgedPrivacyNotice?: boolean;
}): Promise<MobileAuthResult> {
  const keys = readValidConfiguredKeys();
  if (!keys) {
    return {
      ok: false,
      device: null,
      query: null,
      workspaceSettings: null,
      error: mobileError(503, "mobile_unavailable", "Mobile authentication keys are not configured."),
    };
  }

  const authHeader = getHeader(params.headers, "authorization");
  if (!authHeader.startsWith("Bearer ")) {
    return {
      ok: false,
      device: null,
      query: null,
      workspaceSettings: null,
      error: mobileError(401, "mobile_auth_failed", "Mobile authentication failed."),
    };
  }
  const token = authHeader.slice(7).trim();
  const deviceUid = getHeader(params.headers, "x-clm-device-id");
  const timestamp = getHeader(params.headers, "x-clm-timestamp");
  const nonce = getHeader(params.headers, "x-clm-nonce");
  const signature = getHeader(params.headers, "x-clm-signature");

  if (token === "" || deviceUid === "" || timestamp === "" || nonce === "" || signature === "") {
    return {
      ok: false,
      device: null,
      query: null,
      workspaceSettings: null,
      error: mobileError(401, "mobile_auth_failed", "Mobile authentication failed."),
    };
  }

  if (!/^\d+$/.test(timestamp)) {
    return {
      ok: false,
      device: null,
      query: null,
      workspaceSettings: null,
      error: mobileError(401, "mobile_auth_failed", "Invalid request timestamp."),
    };
  }
  const tsSec = Number(timestamp);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsSec) || Math.abs(nowSec - tsSec) > MOBILE_TIMESTAMP_SKEW_SEC) {
    return {
      ok: false,
      device: null,
      query: null,
      workspaceSettings: null,
      error: mobileError(401, "mobile_timestamp_expired", "Request timestamp is outside the allowed window."),
    };
  }

  if (nonce.length < 16 || nonce.length > 128) {
    return {
      ok: false,
      device: null,
      query: null,
      workspaceSettings: null,
      error: mobileError(401, "mobile_auth_failed", "Invalid request nonce."),
    };
  }

  const devices = await params.db.system.mobile_devices.list({
    where: { deviceUid },
    limit: 1,
  });
  const device = devices[0];
  if (!device || device.revokedAt) {
    return {
      ok: false,
      device: null,
      query: null,
      workspaceSettings: null,
      error: mobileError(401, "mobile_auth_failed", "Mobile authentication failed."),
    };
  }

  const isRefresh = params.isRefresh === true;
  const presentedHash = hashMobileSecret(
    isRefresh ? "mobile.refresh" : "mobile.access",
    token,
    keys.tokenKey,
  );
  const storedHash = isRefresh ? device.refreshTokenHash : device.accessTokenHash;
  const previousRefreshHash = device.previousRefreshTokenHash ?? "";
  // A phone that never received the answer to its last renewal still holds the
  // token before it. That token may renew again until the new login is used.
  const isRecovery =
    isRefresh &&
    previousRefreshHash !== "" &&
    constantTimeEqualHex(presentedHash, previousRefreshHash);
  if (!isRecovery && !constantTimeEqualHex(presentedHash, storedHash)) {
    return {
      ok: false,
      device: null,
      query: null,
      workspaceSettings: null,
      error: mobileError(401, "mobile_auth_failed", "Mobile authentication failed."),
    };
  }

  const expiryRaw = isRefresh ? device.refreshExpiresAt : device.accessExpiresAt;
  const expiryMs = parseMobileDateTimeMs(expiryRaw);
  if (!Number.isFinite(expiryMs) || expiryMs <= Date.now()) {
    return {
      ok: false,
      device: null,
      query: null,
      workspaceSettings: null,
      error: mobileError(401, "mobile_token_expired", "Mobile credential has expired."),
    };
  }

  const parsedQuery = extractStrictQueryRecord(params.query);
  const verifiedQuery = parsedQuery.query;
  if (!parsedQuery.ok || !verifiedQuery) {
    return {
      ok: false,
      device: null,
      query: null,
      workspaceSettings: null,
      error:
        parsedQuery.error ??
        mobileError(400, "invalid_query", "Query parameters must have non-empty unique keys."),
    };
  }

  const canonical = buildCanonicalRequest({
    method: params.method,
    route: params.routePath,
    query: verifiedQuery,
    body: params.body,
    timestamp,
    nonce,
    token,
  });

  if (!verifyMobileSignature(device.publicKeySpkiB64, canonical, signature)) {
    return {
      ok: false,
      device: null,
      query: null,
      workspaceSettings: null,
      error: mobileError(401, "mobile_auth_failed", "Mobile authentication failed."),
    };
  }

  const nonceHash = hashMobileSecret(
    "mobile.nonce",
    `${device.deviceUid}\0${nonce}`,
    keys.tokenKey,
  );
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const nonceExpiresAt = new Date(nowMs + MOBILE_TIMESTAMP_SKEW_SEC * 2 * 1000).toISOString();

  const checkPrivacyNotice = params.allowUnacknowledgedPrivacyNotice !== true;
  const [nonceAccepted, participant, privacyNoticeSettings] = await Promise.all([
    recordMobileNonce(params.db, device.deviceUid, nonceHash, nonceExpiresAt),
    params.db.system.participants.get(device.participantId),
    loadDefaultPrivacyNoticeSettings(params.db, checkPrivacyNotice),
  ]);

  if (!nonceAccepted) {
    return {
      ok: false,
      device: null,
      query: null,
      workspaceSettings: null,
      error: mobileError(401, "mobile_replay", "Request nonce was already used."),
    };
  }

  if (!participant || !participant.active) {
    return {
      ok: false,
      device: null,
      query: null,
      workspaceSettings: null,
      error: mobileError(403, "participant_required", "This device is not linked to an active participant."),
    };
  }

  if (
    checkPrivacyNotice &&
    privacyNoticeSettings &&
    privacyNoticeSettings.privacyNoticeEnabled &&
    participant.privacyNoticeRevisionAck < privacyNoticeSettings.privacyNoticeRevision
  ) {
    const noticeTextRows = await params.db.system.workspace_settings.list({
      where: { singletonKey: "default" },
      limit: 1,
      columns: { privacyNoticeText: true },
    });
    const noticeTextRow = noticeTextRows[0];
    if (
      isPrivacyNoticeAckPending(
        {
          privacyNoticeEnabled: privacyNoticeSettings.privacyNoticeEnabled,
          privacyNoticeRevision: privacyNoticeSettings.privacyNoticeRevision,
          privacyNoticeText: noticeTextRow ? noticeTextRow.privacyNoticeText : null,
        },
        participant.privacyNoticeRevisionAck,
      )
    ) {
      return {
        ok: false,
        device: null,
        query: null,
        workspaceSettings: null,
        error: mobileError(
          403,
          "privacy_notice_required",
          "You must acknowledge the congregation privacy notice before accessing this data.",
        ),
      };
    }
  }

  const platformValue: "android" | "web" = device.platform === "web" ? "web" : "android";
  const allowedPlan = defaultPlanForParticipant(participant.roleKind, platformValue);
  const modeValue: "participant" | "admin" =
    device.mode === "admin" && allowedPlan.mode === "admin" ? "admin" : "participant";

  const storedScopes = parseScopesJson(device.scopesJson);
  const scopes: string[] = [];
  for (let i = 0; i < storedScopes.length; i += 1) {
    const entry = storedScopes[i];
    if (entry && allowedPlan.scopes.includes(entry) && !scopes.includes(entry)) {
      scopes.push(entry);
    }
  }

  if (params.requiredScopes.length > 0) {
    let hasScope = false;
    for (let i = 0; i < params.requiredScopes.length; i += 1) {
      const req = params.requiredScopes[i] ?? "";
      if (scopes.includes(req)) {
        hasScope = true;
      }
    }
    if (!hasScope) {
      return {
        ok: false,
        device: null,
        query: null,
        workspaceSettings: null,
        error: mobileError(403, "mobile_scope_denied", "This device does not have permission for this action."),
      };
    }
  }

  if (params.skipLastSeenUpdate !== true) {
    let shouldUpdateLastSeen = !device.lastSeenAt;
    if (!shouldUpdateLastSeen && device.lastSeenAt) {
      const lastSeenMs = parseMobileDateTimeMs(device.lastSeenAt);
      shouldUpdateLastSeen = !Number.isFinite(lastSeenMs) || nowMs - lastSeenMs >= MOBILE_LAST_SEEN_THROTTLE_MS;
    }
    if (previousRefreshHash !== "") {
      // The phone holds the current login, so the token before it is never needed again.
      await params.db.system.mobile_devices.update(device.id, {
        lastSeenAt: nowIso,
        previousRefreshTokenHash: null,
      });
    } else if (shouldUpdateLastSeen) {
      await params.db.system.mobile_devices.update(device.id, {
        lastSeenAt: nowIso,
      });
    }
  }

  const pruneRoll = randomBytes(1)[0] ?? 255;
  if (pruneRoll < MOBILE_NONCE_PRUNE_THRESHOLD) {
    try {
      await pruneExpiredMobileNonces(params.db, nowIso);
    } catch {
      // Lazy pruning is best-effort and must never fail an authenticated response.
    }
  }

  const accessExpMs = parseMobileDateTimeMs(device.accessExpiresAt);
  const accessExpiresAt = Number.isFinite(accessExpMs)
    ? formatMobileDateTime(new Date(accessExpMs))
    : device.accessExpiresAt;

  let refreshExpiresAt = MOBILE_NEVER_EXPIRES;
  if (
    device.refreshExpiresAt !== MOBILE_NEVER_EXPIRES_ISO &&
    device.refreshExpiresAt !== MOBILE_NEVER_EXPIRES
  ) {
    const refreshExpMs = parseMobileDateTimeMs(device.refreshExpiresAt);
    refreshExpiresAt = Number.isFinite(refreshExpMs)
      ? formatMobileDateTime(new Date(refreshExpMs))
      : device.refreshExpiresAt;
  }

  return {
    ok: true,
    device: {
      deviceRowId: device.id,
      deviceUid: device.deviceUid,
      participantRowId: participant.id,
      participantUid: participant.participantUid,
      participantDisplayName: participant.displayName,
      participantGroupLabel: participant.groupLabel ?? null,
      participantRoleKind: participant.roleKind,
      participantPrivacyAckRev: participant.privacyNoticeRevisionAck,
      mode: modeValue,
      platform: platformValue,
      scopes,
      accessExpiresAt,
      refreshExpiresAt,
      presentedTokenHash: presentedHash,
      tokenKey: keys.tokenKey,
    },
    query: verifiedQuery,
    workspaceSettings: privacyNoticeSettings,
    error: null,
  };
}

export async function listRecentMobileNotifications(db: Db, participantId: number) {
  return db.system.mobile_notifications.list({
    where: { participantId },
    orderBy: { createdAt: "desc" },
    limit: 50,
  });
}

export interface InboxNotificationRow {
  notificationUid: string;
  kind: string;
  category: string;
  title: string;
  body: string;
  targetTab: string;
  occurrenceDate: string | null;
  createdAt: string;
  readAt: string | null;
}

export interface InboxFeedPayload {
  items: unknown[];
  unreadCount: number;
  version: string;
  versionToken: string;
}

export function formatInboxFeedPayload(
  rows: InboxNotificationRow[],
  device: AuthenticatedMobileDevice,
): InboxFeedPayload {
  const items: unknown[] = [];
  const versionInput: { notificationUid: string; readAt: string | null }[] = [];
  let unreadCount = 0;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;
    if (!row.readAt) {
      unreadCount += 1;
    }
    versionInput.push({ notificationUid: row.notificationUid, readAt: row.readAt });
    items.push({
      id: row.notificationUid,
      kind: row.kind,
      category: row.category,
      title: row.title,
      body: row.body,
      targetTab: row.targetTab,
      occurrenceDate: row.occurrenceDate,
      previousDate: null,
      month: null,
      year: null,
      createdAt: row.createdAt,
      readAt: row.readAt,
    });
  }

  return {
    items,
    unreadCount,
    version: computeInboxVersion(versionInput),
    versionToken: deriveInboxVersionToken(device.deviceUid, device.tokenKey),
  };
}

export async function buildInboxFeedPayload(
  db: Db,
  device: AuthenticatedMobileDevice,
): Promise<InboxFeedPayload> {
  const rows = await listRecentMobileNotifications(db, device.participantRowId);

  return formatInboxFeedPayload(rows, device);
}

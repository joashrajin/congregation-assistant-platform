import type { Db, RouteResponse } from "spacepress/server";
import { constantTimeEqualHex, readConfiguredKeys } from "./crypto";
import {
  MOBILE_NEVER_EXPIRES,
  MOBILE_NEVER_EXPIRES_ISO,
  MOBILE_TIMESTAMP_SKEW_SEC,
  buildCanonicalRequest,
  computeInboxVersion,
  deriveInboxVersionToken,
  formatDayLabel,
  formatMobileDateTime,
  hashMobileSecret,
  isValidIsoDate,
  parseMobileDateTimeMs,
  parseScopesJson,
  verifyMobileSignature,
} from "./mobile-auth";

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

export function parseMobileDateRange(
  query: QueryGetter,
  nowMs?: number,
): MobileDateRangeResult {
  const referenceMs = typeof nowMs === "number" ? nowMs : Date.now();
  const today = new Date(referenceMs).toISOString().slice(0, 10);
  const fromParam = (query.get("from") ?? "").trim();
  const toParam = (query.get("to") ?? "").trim();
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

export function extractQueryRecord(query: QueryLike): Record<string, string> {
  const out: Record<string, string> = {};
  const entries = query.entries();
  for (let i = 0; i < entries.length; i += 1) {
    const pair = entries[i];
    if (pair) {
      const key = pair[0] ?? "";
      const val = pair[1] ?? "";
      if (key !== "") {
        out[key] = val;
      }
    }
  }
  return out;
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
  participantPrivacyAckRev: number;
  mode: "participant" | "admin";
  platform: "android" | "web";
  scopes: string[];
  accessExpiresAt: string;
  refreshExpiresAt: string;
  tokenKey: Buffer;
}

export type MobileAuthResult =
  | { ok: true; device: AuthenticatedMobileDevice; error: null }
  | { ok: false; device: null; error: RouteResponse };

export async function authenticateMobileRequest(params: {
  method: string;
  routePath: string;
  headers: Record<string, string>;
  query: QueryLike;
  body: string;
  db: Db;
  requiredScopes: readonly string[];
  isRefresh?: boolean;
}): Promise<MobileAuthResult> {
  const keys = readConfiguredKeys();
  if (!keys.tokenKey || !keys.dataKey || !keys.keysDistinct) {
    return {
      ok: false,
      device: null,
      error: mobileError(503, "mobile_unavailable", "Mobile authentication keys are not configured."),
    };
  }

  const authHeader = getHeader(params.headers, "authorization");
  if (!authHeader.startsWith("Bearer ")) {
    return {
      ok: false,
      device: null,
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
      error: mobileError(401, "mobile_auth_failed", "Mobile authentication failed."),
    };
  }

  if (!/^\d+$/.test(timestamp)) {
    return {
      ok: false,
      device: null,
      error: mobileError(401, "mobile_auth_failed", "Invalid request timestamp."),
    };
  }
  const tsSec = Number(timestamp);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsSec) || Math.abs(nowSec - tsSec) > MOBILE_TIMESTAMP_SKEW_SEC) {
    return {
      ok: false,
      device: null,
      error: mobileError(401, "mobile_timestamp_expired", "Request timestamp is outside the allowed window."),
    };
  }

  if (nonce.length < 16 || nonce.length > 128) {
    return {
      ok: false,
      device: null,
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
  if (!constantTimeEqualHex(presentedHash, storedHash)) {
    return {
      ok: false,
      device: null,
      error: mobileError(401, "mobile_auth_failed", "Mobile authentication failed."),
    };
  }

  const expiryRaw = isRefresh ? device.refreshExpiresAt : device.accessExpiresAt;
  const expiryMs = parseMobileDateTimeMs(expiryRaw);
  if (!Number.isFinite(expiryMs) || expiryMs <= Date.now()) {
    return {
      ok: false,
      device: null,
      error: mobileError(401, "mobile_token_expired", "Mobile credential has expired."),
    };
  }

  const canonical = buildCanonicalRequest({
    method: params.method,
    route: params.routePath,
    query: extractQueryRecord(params.query),
    body: params.body,
    timestamp,
    nonce,
    token,
  });

  if (!verifyMobileSignature(device.publicKeySpkiB64, canonical, signature)) {
    return {
      ok: false,
      device: null,
      error: mobileError(401, "mobile_auth_failed", "Mobile authentication failed."),
    };
  }

  const nonceHash = hashMobileSecret("mobile.nonce", nonce, keys.tokenKey);
  const seenNonces = await params.db.system.mobile_request_nonces.list({
    where: { deviceUid: device.deviceUid, nonceHash },
    limit: 1,
  });
  if (seenNonces.length > 0) {
    return {
      ok: false,
      device: null,
      error: mobileError(401, "mobile_replay", "Request nonce was already used."),
    };
  }

  await params.db.system.mobile_request_nonces.create({
    deviceUid: device.deviceUid,
    nonceHash,
    expiresAt: new Date(Date.now() + MOBILE_TIMESTAMP_SKEW_SEC * 2 * 1000).toISOString(),
  });

  const scopes = parseScopesJson(device.scopesJson);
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
        error: mobileError(403, "mobile_scope_denied", "This device does not have permission for this action."),
      };
    }
  }

  const participant = await params.db.system.participants.get(device.participantId);
  if (!participant || !participant.active) {
    return {
      ok: false,
      device: null,
      error: mobileError(403, "participant_required", "This device is not linked to an active participant."),
    };
  }

  await params.db.system.mobile_devices.update(device.id, {
    lastSeenAt: new Date().toISOString(),
  });

  const modeValue: "participant" | "admin" = device.mode === "admin" ? "admin" : "participant";
  const platformValue: "android" | "web" = device.platform === "web" ? "web" : "android";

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
      participantPrivacyAckRev: participant.privacyNoticeRevisionAck,
      mode: modeValue,
      platform: platformValue,
      scopes,
      accessExpiresAt,
      refreshExpiresAt,
      tokenKey: keys.tokenKey,
    },
    error: null,
  };
}

export async function buildInboxFeedPayload(
  db: Db,
  device: AuthenticatedMobileDevice,
): Promise<{
  items: unknown[];
  unreadCount: number;
  version: string;
  versionToken: string;
}> {
  const rows = await db.system.mobile_notifications.list({
    where: { participantId: device.participantRowId },
    orderBy: { createdAt: "desc" },
    limit: 50,
  });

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

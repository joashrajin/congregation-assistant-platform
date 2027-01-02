import { randomUUID } from "node:crypto";
import type { Db, RouteRequest, RouteResponse } from "spacepress/server";
import { home_url } from "spacepress/server/wp";
import { readValidConfiguredKeys } from "./crypto";
import { purgePushSubscriptions } from "./web-push-fanout";
import {
  addDaysIso,
  buildHallCongregations,
  findCongregationByPeerId,
  mondayOfDate,
  type HallDutyRowLike,
  type HallPeerRowLike,
} from "./mobile-hall-duties";
import {
  MOBILE_NEVER_EXPIRES,
  MOBILE_NEVER_EXPIRES_ISO,
  MOBILE_PAIRING_TTL_MS,
  MOBILE_TOKEN_PATTERN,
  PAIRING_CONTRACT_VERSION,
  defaultPlanForParticipant,
  formatMobileDateTime,
  generateMobileToken,
  hashMobileSecret,
  parseMobileDateTimeMs,
  parseScopesJson,
} from "./mobile-auth";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
  type AuthenticatedMobileDevice,
} from "./mobile-http";
import { renderQrDataUri } from "./qr-svg";

const ID_PARAM_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_WAITING_GRANTS_PER_MAKER = 50;
export const MAX_PAIRING_LIST_LIMIT = 200;
export const MAX_DISCONNECTED_SCAN_LIMIT = 500;
const PARTICIPANT_IN_CHUNK_SIZE = 250;
const PARTICIPANT_BATCH_CONCURRENCY = 4;
const HALL_ROTA_WEEKS = 26;

export const HALL_ROTA_HEADERS: Record<string, string> = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "private, no-store, no-cache, must-revalidate, max-age=0",
  "pragma": "no-cache",
  "x-robots-tag": "noindex, nofollow, noarchive, nosnippet",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

export interface ParticipantRowLike {
  id: number;
  participantUid: string;
  displayName: string;
  groupLabel: string | null;
  roleKind:
    | "publisher"
    | "group_overseer"
    | "ministerial_servant"
    | "elder"
    | "secretary"
    | "coordinator";
  active: boolean;
}

export interface PairingGrantRowLike {
  id?: number;
  grantUid: string;
  participantId: number;
  mode: "participant" | "admin";
  clientType: "android" | "web";
  scopesJson?: string;
  createdByUserId: number;
  expiresAt: string;
  consumedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface LegacyMobileDeviceRowLike {
  id?: number;
  deviceUid: string;
  participantId: number;
  mode: "participant" | "admin";
  platform: "android" | "web";
  deviceName: string;
  refreshExpiresAt: string;
  revokedAt: string | null;
  lastSeenAt: string | null;
}

export interface MobileDeviceRowLike extends LegacyMobileDeviceRowLike {
  appVersion: string;
  scopesJson: string;
  accessExpiresAt: string;
  createdAt: string;
}

export interface AdminDeviceAuthOk {
  ok: true;
  device: AuthenticatedMobileDevice;
  response: null;
}

export interface AdminDeviceAuthFail {
  ok: false;
  device: null;
  response: RouteResponse;
}

export type AdminDeviceAuthResult = AdminDeviceAuthOk | AdminDeviceAuthFail;

export function isValidRouteId(raw: string): boolean {
  return ID_PARAM_PATTERN.test(raw);
}

export function isValidHallRotaKey(raw: string): boolean {
  return MOBILE_TOKEN_PATTERN.test(raw);
}

export function isCoordinatorRole(roleKind: string): boolean {
  return roleKind === "coordinator";
}

export function isExactConnectLinkRole(roleKind: string): boolean {
  return roleKind === "coordinator" || roleKind === "secretary";
}

export function isAdminRoleKind(roleKind: string): boolean {
  return roleKind === "coordinator" || roleKind === "secretary";
}

export function roleLabelForRoleKind(roleKind: string): string {
  if (roleKind === "coordinator") return "Coordinator";
  if (roleKind === "secretary") return "Secretary";
  if (roleKind === "elder") return "Elder";
  if (roleKind === "ministerial_servant") return "Ministerial Servant";
  if (roleKind === "group_overseer") return "Group Overseer";
  return "Publisher";
}

export function hasOnlyAllowedKeys(
  obj: Record<string, unknown>,
  allowed: readonly string[],
): boolean {
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i] ?? "";
    if (!allowed.includes(key)) {
      return false;
    }
  }
  return true;
}

function formatNullableDateTime(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const ms = parseMobileDateTimeMs(raw);
  if (!Number.isFinite(ms)) return null;
  return formatMobileDateTime(new Date(ms));
}

function isNeverExpires(raw: string | null | undefined): boolean {
  return raw === MOBILE_NEVER_EXPIRES || raw === MOBILE_NEVER_EXPIRES_ISO;
}

function computeConnectionStatus(
  revokedAt: string | null | undefined,
  refreshExpiresAt: string,
  lastSeenAt: string | null | undefined,
  nowMs: number,
): "connected" | "inactive" | "expired" | "revoked" {
  if (revokedAt) return "revoked";
  const refreshMs = parseMobileDateTimeMs(refreshExpiresAt);
  if (!Number.isFinite(refreshMs) || refreshMs <= nowMs) return "expired";
  if (!lastSeenAt) return "inactive";
  return "connected";
}

export function indexParticipantsMap(
  rows: readonly ParticipantRowLike[],
): Record<string, ParticipantRowLike> {
  const out: Record<string, ParticipantRowLike> = {};
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row) {
      out[String(row.id)] = row;
    }
  }
  return out;
}

export function findParticipantByRef(
  rows: readonly ParticipantRowLike[],
  ref: string | number,
): ParticipantRowLike | null {
  if (typeof ref === "number") {
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row && row.id === ref) return row;
    }
    return null;
  }
  const trimmed = ref.trim();
  if (trimmed === "") return null;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row && row.participantUid === trimmed) return row;
  }
  if (/^\d+$/.test(trimmed)) {
    const numericId = Number(trimmed);
    if (Number.isInteger(numericId) && numericId >= 1) {
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        if (row && row.id === numericId) return row;
      }
    }
  }
  return null;
}

export function sortParticipantsByName(rows: readonly ParticipantRowLike[]): ParticipantRowLike[] {
  const copy: ParticipantRowLike[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row) copy.push(row);
  }
  copy.sort((a: ParticipantRowLike, b: ParticipantRowLike): number => {
    const al = a.displayName.toLowerCase();
    const bl = b.displayName.toLowerCase();
    if (al < bl) return -1;
    if (al > bl) return 1;
    return a.id - b.id;
  });
  return copy;
}

export function canManageDeviceRow(
  deviceRow: { mode: string; participantId: number },
  caller: AuthenticatedMobileDevice,
): boolean {
  if (caller.mode !== "admin") return false;
  if (isCoordinatorRole(caller.participantRoleKind)) return true;
  if (deviceRow.mode === "participant") return true;
  return deviceRow.participantId === caller.participantRowId;
}

export function mobileMakerKey(participantRowId: number): number {
  return -Math.abs(participantRowId);
}

export function canManageGrantRow(
  grantRow: { mode: string; participantId: number; createdByUserId: number },
  caller: AuthenticatedMobileDevice,
): boolean {
  if (caller.mode !== "admin") return false;
  if (isCoordinatorRole(caller.participantRoleKind)) return true;
  if (grantRow.createdByUserId === mobileMakerKey(caller.participantRowId)) return true;
  if (grantRow.mode === "participant") return true;
  return grantRow.participantId === caller.participantRowId;
}

export function formatAdminDeviceRecord(
  row: MobileDeviceRowLike,
  participantsById: Record<string, ParticipantRowLike>,
  nowMs: number,
): Record<string, unknown> {
  const participant = participantsById[String(row.participantId)] ?? null;
  const participantName = participant ? participant.displayName : null;
  const isAdmin = row.mode === "admin";
  const accessExp = formatNullableDateTime(row.accessExpiresAt);
  const refreshExp = isNeverExpires(row.refreshExpiresAt)
    ? null
    : formatNullableDateTime(row.refreshExpiresAt);
  const platformLabel = row.platform === "web" ? "Web" : "Android";

  return {
    id: row.deviceUid,
    mode: isAdmin ? "admin" : "participant",
    participantId: participant ? participant.participantUid : null,
    participantName,
    wpUserId: null,
    ownerName: isAdmin ? participantName : null,
    pairedByName: null,
    scopes: parseScopesJson(row.scopesJson),
    deviceName: row.deviceName,
    platform: row.platform === "web" ? "web" : "android",
    appVersion: row.appVersion,
    appVersionLabel: `${platformLabel} ${row.appVersion}`,
    createdAt: formatNullableDateTime(row.createdAt) ?? row.createdAt,
    lastSeenAt: formatNullableDateTime(row.lastSeenAt),
    accessExpiresAt: accessExp ?? row.accessExpiresAt,
    refreshExpiresAt: refreshExp,
    revokedAt: formatNullableDateTime(row.revokedAt),
    connectionStatus: computeConnectionStatus(
      row.revokedAt,
      row.refreshExpiresAt,
      row.lastSeenAt,
      nowMs,
    ),
  };
}

export function isGrantWaiting(grant: PairingGrantRowLike, nowMs: number): boolean {
  if (grant.consumedAt || grant.revokedAt) return false;
  const expMs = parseMobileDateTimeMs(grant.expiresAt);
  return Number.isFinite(expMs) && expMs >= nowMs;
}

export function formatWaitingCodeRecord(
  grant: PairingGrantRowLike,
  participantsById: Record<string, ParticipantRowLike>,
): Record<string, unknown> {
  const participant = participantsById[String(grant.participantId)] ?? null;
  const creator =
    grant.createdByUserId < 0
      ? (participantsById[String(-grant.createdByUserId)] ?? null)
      : null;
  const isParticipantMode = grant.mode === "participant";
  const createdForOther =
    grant.createdByUserId < 0
      ? -grant.createdByUserId !== grant.participantId
      : true;
  return {
    id: grant.grantUid,
    mode: grant.mode,
    clientType: grant.clientType,
    participantName: isParticipantMode ? (participant ? participant.displayName : null) : null,
    personName: isParticipantMode ? null : (participant ? participant.displayName : null),
    groupLabel: isParticipantMode ? (participant ? (participant.groupLabel ?? "") : "") : null,
    forOther: !isParticipantMode && createdForOther,
    createdByName: creator ? creator.displayName : null,
    createdAt: formatNullableDateTime(grant.createdAt) ?? grant.createdAt,
    expiresAt: formatNullableDateTime(grant.expiresAt) ?? grant.expiresAt,
  };
}

export function buildPairingPersonEntry(
  person: ParticipantRowLike,
  caller: AuthenticatedMobileDevice,
  includeScopes: boolean,
): Record<string, unknown> {
  const isAdminPerson = isAdminRoleKind(person.roleKind);
  const callerIsCoord = isCoordinatorRole(caller.participantRoleKind);
  const isSelf = person.id === caller.participantRowId;

  if (!isAdminPerson) {
    return {
      id: person.participantUid,
      displayName: person.displayName,
      groupLabel: person.groupLabel ?? "",
      kind: "publisher",
      available: true,
    };
  }

  const roleLabel = roleLabelForRoleKind(person.roleKind);
  const available = callerIsCoord || isSelf;
  if (!available) {
    return {
      id: person.participantUid,
      displayName: person.displayName,
      groupLabel: person.groupLabel ?? "",
      kind: "administrator",
      roleLabel,
      available: false,
      reason: "Only the Coordinator can connect another administrator's app.",
    };
  }

  if (includeScopes) {
    const plan = defaultPlanForParticipant(person.roleKind, "android");
    return {
      id: person.participantUid,
      displayName: person.displayName,
      groupLabel: person.groupLabel ?? "",
      kind: "administrator",
      roleLabel,
      available: true,
      scopes: plan.scopes,
    };
  }

  return {
    id: person.participantUid,
    displayName: person.displayName,
    groupLabel: person.groupLabel ?? "",
    kind: "administrator",
    roleLabel,
    available: true,
  };
}

function formatConnectLinkRow(
  grant: PairingGrantRowLike,
  participantsById: Record<string, ParticipantRowLike>,
  nowMs: number,
): Record<string, unknown> {
  const participant = participantsById[String(grant.participantId)] ?? null;
  const creator =
    grant.createdByUserId < 0
      ? (participantsById[String(-grant.createdByUserId)] ?? null)
      : null;
  const isAdminGrant = grant.mode === "admin";
  const expMs = parseMobileDateTimeMs(grant.expiresAt);
  let status: "waiting" | "used" | "revoked" | "expired" = "waiting";
  if (grant.consumedAt) {
    status = "used";
  } else if (grant.revokedAt) {
    status = "revoked";
  } else if (!Number.isFinite(expMs) || expMs < nowMs) {
    status = "expired";
  }

  const base: Record<string, unknown> = {
    id: grant.grantUid,
    participantId: participant ? participant.participantUid : null,
    participantName: participant ? participant.displayName : null,
    groupLabel: participant ? (participant.groupLabel ?? "") : "",
    createdByName: creator ? creator.displayName : null,
    createdAt: formatNullableDateTime(grant.createdAt) ?? grant.createdAt,
    expiresAt: formatNullableDateTime(grant.expiresAt) ?? grant.expiresAt,
    usedAt: formatNullableDateTime(grant.consumedAt),
    revokedAt: formatNullableDateTime(grant.revokedAt),
    revokedByName: null,
    status,
    clientType: grant.clientType,
    kind: isAdminGrant ? "administrator" : "publisher",
  };

  if (isAdminGrant && participant) {
    if (isAdminRoleKind(participant.roleKind)) {
      base.roleLabel = roleLabelForRoleKind(participant.roleKind);
    }
  }
  return base;
}

function buildBaseSiteUrl(): string {
  return String(home_url("")).replace(/\/+$/, "");
}

function buildMobileServerUrl(): string {
  return `${buildBaseSiteUrl()}/clm-mobile/v1`;
}

function buildWebAppUrl(): string {
  return `${buildBaseSiteUrl()}/app/`;
}

function buildConnectLinkUrl(code: string, isAdmin: boolean): string {
  const encodedServer = encodeURIComponent("/clm-mobile/v1");
  const modeSuffix = isAdmin ? "&m=a" : "";
  return `${buildBaseSiteUrl()}/clm/connect/#c=${code}&r=${encodedServer}${modeSuffix}`;
}

export async function requireAdminDevice(
  request: RouteRequest,
  db: Db,
  method: string,
  routePath: string,
  requiredScopes: readonly string[],
  forbiddenMessage: string,
): Promise<AdminDeviceAuthResult> {
  const auth = await requireMobileAuth(request, db, {
    method,
    routePath,
    requiredScopes,
  });
  if (!auth.ok) {
    return {
      ok: false,
      device: null,
      response: auth.response ?? mobileError(401, "mobile_auth_failed", "Unauthorized"),
    };
  }
  const device = auth.device;
  if (!device) {
    return {
      ok: false,
      device: null,
      response: mobileError(401, "mobile_auth_failed", "Unauthorized"),
    };
  }
  if (device.mode !== "admin") {
    return {
      ok: false,
      device: null,
      response: mobileError(403, "forbidden", forbiddenMessage),
    };
  }
  return { ok: true, device, response: null };
}

export async function resolveParticipantByRef(
  db: Db,
  ref: string | number,
): Promise<ParticipantRowLike | null> {
  if (typeof ref === "number") {
    if (!Number.isInteger(ref) || ref < 1) {
      return null;
    }
    const row = await db.system.participants.get(ref, {
      columns: {
        id: true,
        participantUid: true,
        displayName: true,
        groupLabel: true,
        roleKind: true,
        active: true,
      },
    });
    return row ?? null;
  }

  const trimmed = ref.trim();
  if (trimmed === "") {
    return null;
  }

  const byUidRows = await db.system.participants.list({
    where: { participantUid: trimmed },
    limit: 1,
    columns: {
      id: true,
      participantUid: true,
      displayName: true,
      groupLabel: true,
      roleKind: true,
      active: true,
    },
  });
  const byUid = byUidRows[0];
  if (byUid) {
    return byUid;
  }

  if (/^\d+$/.test(trimmed)) {
    const numericId = Number(trimmed);
    if (Number.isInteger(numericId) && numericId >= 1) {
      const byId = await db.system.participants.get(numericId, {
        columns: {
          id: true,
          participantUid: true,
          displayName: true,
          groupLabel: true,
          roleKind: true,
          active: true,
        },
      });
      if (byId) {
        return byId;
      }
    }
  }

  return null;
}

export async function loadParticipantsByIds(
  db: Db,
  ids: readonly number[],
): Promise<Record<string, ParticipantRowLike>> {
  const seen: Record<string, boolean> = {};
  const uniqueIds: number[] = [];
  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i];
    if (typeof id !== "number" || !Number.isInteger(id) || id < 1) continue;
    const key = String(id);
    if (!Object.hasOwn(seen, key)) {
      seen[key] = true;
      uniqueIds.push(id);
    }
  }
  if (uniqueIds.length === 0) {
    return {};
  }

  const chunks: number[][] = [];
  for (let start = 0; start < uniqueIds.length; start += PARTICIPANT_IN_CHUNK_SIZE) {
    const end = Math.min(start + PARTICIPANT_IN_CHUNK_SIZE, uniqueIds.length);
    const chunk: number[] = [];
    for (let i = start; i < end; i += 1) {
      const id = uniqueIds[i];
      if (id !== undefined) {
        chunk.push(id);
      }
    }
    if (chunk.length > 0) {
      chunks.push(chunk);
    }
  }

  const out: Record<string, ParticipantRowLike> = {};
  for (
    let batchStart = 0;
    batchStart < chunks.length;
    batchStart += PARTICIPANT_BATCH_CONCURRENCY
  ) {
    const batchEnd = Math.min(batchStart + PARTICIPANT_BATCH_CONCURRENCY, chunks.length);
    const promises: Promise<ParticipantRowLike[]>[] = [];
    for (let c = batchStart; c < batchEnd; c += 1) {
      const chunk = chunks[c];
      if (!chunk || chunk.length === 0) continue;
      promises.push(
        db.system.participants.list({
          where: { id: { in: chunk } },
          limit: chunk.length,
          columns: {
            id: true,
            participantUid: true,
            displayName: true,
            groupLabel: true,
            roleKind: true,
            active: true,
          },
        }),
      );
    }
    if (promises.length > 0) {
      const results = await Promise.all(promises);
      for (let r = 0; r < results.length; r += 1) {
        const rows = results[r];
        if (!rows) continue;
        for (let j = 0; j < rows.length; j += 1) {
          const row = rows[j];
          if (row) {
            out[String(row.id)] = row;
          }
        }
      }
    }
  }

  return out;
}

export async function countWaitingGrantsForMaker(
  db: Db,
  makerParticipantId: number,
  nowMs: number,
): Promise<number> {
  const nowDate = new Date(nowMs);
  const nowIso = nowDate.toISOString();
  return db.system.mobile_pairing_grants.count({
    where: {
      createdByUserId: mobileMakerKey(makerParticipantId),
      consumedAt: { isNull: true },
      revokedAt: { isNull: true },
      expiresAt: { gte: nowIso },
    },
  });
}

export function buildHallRotaViewResponse(params: {
  ownCongName: string;
  ownPeerId: string;
  todayIso: string;
  peerRows: readonly HallPeerRowLike[];
  dutyRows: readonly HallDutyRowLike[];
}): Record<string, unknown> {
  const ownName = params.ownCongName.trim() !== "" ? params.ownCongName.trim() : "Our congregation";
  const mutablePeers: HallPeerRowLike[] = [];
  for (let i = 0; i < params.peerRows.length; i += 1) {
    const p = params.peerRows[i];
    if (p) mutablePeers.push(p);
  }
  const congIndex = buildHallCongregations(mutablePeers, params.ownPeerId);
  const congregationNames: string[] = [ownName];
  for (let i = 0; i < congIndex.items.length; i += 1) {
    const item = congIndex.items[i];
    if (item) congregationNames.push(item.name);
  }

  const fromMonday = mondayOfDate(params.todayIso);
  const byKey: Record<string, string> = {};
  for (let i = 0; i < params.dutyRows.length; i += 1) {
    const row = params.dutyRows[i];
    if (!row) continue;
    const ws = mondayOfDate(row.weekStart);
    const holder = row.holderPeerId.trim();
    let label = "Other congregation";
    if (holder === params.ownPeerId) {
      label = ownName;
    } else {
      const cong = findCongregationByPeerId(congIndex, holder);
      label = cong ? cong.name : "Other congregation";
    }
    byKey[`${ws}:${row.duty}`] = label;
  }

  const weeks: { weekStart: string; cleaning: string | null; gardening: string | null }[] = [];
  for (let i = 0; i < HALL_ROTA_WEEKS; i += 1) {
    const ws = addDaysIso(fromMonday, i * 7);
    const cleanKey = `${ws}:cleaning`;
    const gardenKey = `${ws}:gardening`;
    weeks.push({
      weekStart: ws,
      cleaning: Object.hasOwn(byKey, cleanKey) ? (byKey[cleanKey] ?? null) : null,
      gardening: Object.hasOwn(byKey, gardenKey) ? (byKey[gardenKey] ?? null) : null,
    });
  }

  return {
    congregation: ownName,
    congregations: congregationNames,
    from: fromMonday,
    thisWeek: fromMonday,
    weeks,
  };
}

export async function buildConnectLinksPayload(
  db: Db,
  caller: AuthenticatedMobileDevice,
): Promise<Record<string, unknown>> {
  const [activeParticipantRows, grantRows] = await Promise.all([
    db.system.participants.list({
      where: { active: true },
      limit: 500,
      columns: {
        id: true,
        participantUid: true,
        displayName: true,
        groupLabel: true,
        roleKind: true,
        active: true,
      },
    }),
    db.system.mobile_pairing_grants.list({
      orderBy: { createdAt: "desc" },
      limit: MAX_PAIRING_LIST_LIMIT,
      columns: {
        grantUid: true,
        participantId: true,
        mode: true,
        clientType: true,
        createdByUserId: true,
        expiresAt: true,
        consumedAt: true,
        revokedAt: true,
        createdAt: true,
      },
    }),
  ]);

  const participantsById = indexParticipantsMap(activeParticipantRows);
  const visibleGrants: PairingGrantRowLike[] = [];
  const missingParticipantIds: number[] = [];
  for (let i = 0; i < grantRows.length; i += 1) {
    const g = grantRows[i];
    if (!g) continue;
    if (!canManageGrantRow(g, caller)) continue;
    visibleGrants.push(g);
    if (!Object.hasOwn(participantsById, String(g.participantId))) {
      missingParticipantIds.push(g.participantId);
    }
    if (g.createdByUserId < 0) {
      const creatorId = -g.createdByUserId;
      if (!Object.hasOwn(participantsById, String(creatorId))) {
        missingParticipantIds.push(creatorId);
      }
    }
  }

  if (missingParticipantIds.length > 0) {
    const extraParticipants = await loadParticipantsByIds(db, missingParticipantIds);
    const extraKeys = Object.keys(extraParticipants);
    for (let i = 0; i < extraKeys.length; i += 1) {
      const key = extraKeys[i];
      if (key === undefined) continue;
      const extraRow = extraParticipants[key];
      if (extraRow) {
        participantsById[key] = extraRow;
      }
    }
  }

  const sorted = sortParticipantsByName(activeParticipantRows);
  const people: Record<string, unknown>[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const p = sorted[i];
    if (p) {
      people.push(buildPairingPersonEntry(p, caller, false));
    }
  }

  const nowMs = Date.now();
  const links: Record<string, unknown>[] = [];
  for (let i = 0; i < visibleGrants.length; i += 1) {
    const g = visibleGrants[i];
    if (!g) continue;
    links.push(formatConnectLinkRow(g, participantsById, nowMs));
  }

  return {
    people,
    links,
    webCodes: true,
  };
}

export async function handleCreateConnectLinkRequest(params: {
  request: RouteRequest;
  db: Db;
  caller: AuthenticatedMobileDevice;
  allowWebClient: boolean;
  auditSource: "wp_admin" | "app";
}): Promise<RouteResponse> {
  const keys = readValidConfiguredKeys();
  if (!keys) {
    return mobileError(503, "mobile_unavailable", "Mobile pairing keys are not configured.");
  }

  const body = parseJsonObject(params.request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Expected a JSON object with participantId and optional clientType.");
  }
  if (!hasOnlyAllowedKeys(body, ["participantId", "clientType"])) {
    return mobileError(400, "invalid_request", "Expected a JSON object with participantId and optional clientType.");
  }

  const rawParticipantId =
    typeof body.participantId === "string" || typeof body.participantId === "number"
      ? body.participantId
      : "";
  if (String(rawParticipantId).trim() === "") {
    return mobileError(400, "invalid_request", "participantId is required.");
  }

  const hasClientType = Object.hasOwn(body, "clientType");
  let clientType: "android" | "web" = "android";
  if (hasClientType) {
    const ctRaw = body.clientType;
    if (params.allowWebClient) {
      if (ctRaw !== "android" && ctRaw !== "web") {
        return mobileError(400, "invalid_request", "clientType must be android or web.");
      }
      clientType = ctRaw;
    } else {
      if (ctRaw !== "android") {
        return mobileError(400, "invalid_request", "clientType must be android.");
      }
      clientType = "android";
    }
  }

  const target = await resolveParticipantByRef(params.db, rawParticipantId);
  if (!target || !target.active) {
    return mobileError(404, "not_found", "Selected person was not found or is inactive.");
  }

  const isAdminTarget = isAdminRoleKind(target.roleKind);
  const callerIsCoord = isCoordinatorRole(params.caller.participantRoleKind);
  const isSelf = target.id === params.caller.participantRowId;

  if (isAdminTarget && params.auditSource === "app" && params.caller.platform === "web") {
    return mobileError(
      403,
      "forbidden",
      "Only an Android administrator phone can create an administrator connect link or code.",
    );
  }

  if (isAdminTarget && !callerIsCoord && !isSelf) {
    return mobileError(
      403,
      "connect_administrator_forbidden",
      "Only the Coordinator can connect another administrator's app.",
    );
  }

  if (isAdminTarget && !hasClientType) {
    const msg =
      params.auditSource === "wp_admin"
        ? `WordPress was updated since this page loaded. Reload the page, then create ${target.displayName}'s link again.`
        : `Update the app, or make ${target.displayName}'s code on the Mobile App page.`;
    return mobileError(426, "administrator_needs_new_app", msg);
  }

  const nowMs = Date.now();
  const waitingCount = await countWaitingGrantsForMaker(
    params.db,
    params.caller.participantRowId,
    nowMs,
  );
  if (waitingCount >= MAX_WAITING_GRANTS_PER_MAKER) {
    return mobileError(
      429,
      "rate_limited",
      "Too many waiting pairing codes or connect links. Revoke unused ones first.",
    );
  }

  const plan = defaultPlanForParticipant(target.roleKind, clientType);
  const rawCode = generateMobileToken();
  const tokenHash = hashMobileSecret("mobile.pairing", rawCode, keys.tokenKey);
  const nowDate = new Date(nowMs);
  const expiresDate = new Date(nowMs + MOBILE_PAIRING_TTL_MS);
  const nowIso = nowDate.toISOString();
  const expiresIso = expiresDate.toISOString();
  const expiresFormatted = formatMobileDateTime(expiresDate);

  const created = await params.db.system.mobile_pairing_grants.create({
    grantUid: randomUUID() as string,
    participantId: target.id,
    mode: plan.mode,
    clientType,
    scopesJson: JSON.stringify(plan.scopes),
    tokenHash,
    createdByUserId: mobileMakerKey(params.caller.participantRowId),
    expiresAt: expiresIso,
    createdAt: nowIso,
  });

  await params.db.system.audit_events.create({
    action: "mobile.connect_link.create",
    targetType: "mobile_pairing_grant",
    targetId: created.id,
    outcome: "ok",
    summary: `Connect ${clientType} ${plan.mode} grant created via ${params.auditSource}.`,
    createdAt: nowIso,
  });

  if (clientType === "web") {
    const out: Record<string, unknown> = {
      id: created.grantUid,
      clientType: "web",
      kind: isAdminTarget ? "administrator" : "publisher",
      code: rawCode,
      appUrl: buildWebAppUrl(),
      expiresAt: expiresFormatted,
      participantName: target.displayName,
    };
    if (isAdminTarget) {
      out.roleLabel = roleLabelForRoleKind(target.roleKind);
    }
    return mobileJson(201, out);
  }

  const url = buildConnectLinkUrl(rawCode, isAdminTarget);
  if (!hasClientType) {
    return mobileJson(201, {
      id: created.grantUid,
      url,
      expiresAt: expiresFormatted,
      participantName: target.displayName,
    });
  }

  const out: Record<string, unknown> = {
    id: created.grantUid,
    url,
    expiresAt: expiresFormatted,
    participantName: target.displayName,
    clientType: "android",
    kind: isAdminTarget ? "administrator" : "publisher",
  };
  if (isAdminTarget) {
    out.roleLabel = roleLabelForRoleKind(target.roleKind);
  }
  return mobileJson(201, out);
}

export async function revokeGrantByUid(params: {
  db: Db;
  caller: AuthenticatedMobileDevice;
  grantUid: string;
  auditAction: string;
  usedErrorCode: string;
  usedErrorMessage: string;
  notFoundMessage: string;
  auditSource: "wp_admin" | "app";
}): Promise<RouteResponse | null> {
  const rows = await params.db.system.mobile_pairing_grants.list({
    where: { grantUid: params.grantUid },
    limit: 1,
  });
  const grant = rows[0];
  if (!grant) {
    return mobileError(404, "not_found", params.notFoundMessage);
  }
  if (!canManageGrantRow(grant, params.caller)) {
    return mobileError(404, "not_found", params.notFoundMessage);
  }
  if (grant.consumedAt) {
    return mobileError(409, params.usedErrorCode, params.usedErrorMessage);
  }
  const nowMs = Date.now();
  const expMs = parseMobileDateTimeMs(grant.expiresAt);
  if (grant.revokedAt || !Number.isFinite(expMs) || expMs < nowMs) {
    return null;
  }
  const nowIso = new Date(nowMs).toISOString();
  await params.db.system.mobile_pairing_grants.update(grant.id, {
    revokedAt: nowIso,
  });
  await params.db.system.audit_events.create({
    action: params.auditAction,
    targetType: "mobile_pairing_grant",
    targetId: grant.id,
    outcome: "ok",
    summary: `Pairing grant revoked via ${params.auditSource}.`,
    createdAt: nowIso,
  });
  return null;
}

export function buildPairingCreateResponse(params: {
  grantUid: string;
  mode: "participant" | "admin";
  clientType: "android" | "web";
  scopes: string[];
  expiresFormatted: string;
  pairingCode: string;
  isAutoMode: boolean;
  roleKind: string;
}): Record<string, unknown> {
  const serverUrl = buildMobileServerUrl();
  const pairingPayload = JSON.stringify({
    version: PAIRING_CONTRACT_VERSION,
    server: serverUrl,
    pairingCode: params.pairingCode,
    mode: params.mode,
    clientType: params.clientType,
  });
  const pairingQrSvgDataUri =
    params.clientType === "android" ? renderQrDataUri(pairingPayload, 280) : null;

  const out: Record<string, unknown> = {
    id: params.grantUid,
    mode: params.mode,
    clientType: params.clientType,
    scopes: params.scopes,
    expiresAt: params.expiresFormatted,
    pairingCode: params.pairingCode,
    pairingPayload,
    pairingQrSvgDataUri: pairingQrSvgDataUri === "" ? null : pairingQrSvgDataUri,
  };

  if (params.isAutoMode) {
    out.kind = params.mode === "admin" ? "administrator" : "publisher";
    if (params.mode === "admin") {
      out.roleLabel = roleLabelForRoleKind(params.roleKind);
    }
  }
  return out;
}

const CONNECT_LINK_FORBIDDEN_MESSAGE =
  "Only the Coordinator or Secretary can manage connect links.";

export async function requireConnectLinkAdminDevice(
  request: RouteRequest,
  db: Db,
  method: string,
  routePath: string,
  requiredScopes: readonly string[],
): Promise<AdminDeviceAuthResult> {
  const auth = await requireAdminDevice(
    request,
    db,
    method,
    routePath,
    requiredScopes,
    CONNECT_LINK_FORBIDDEN_MESSAGE,
  );
  if (!auth.ok || !auth.device) {
    return {
      ok: false,
      device: null,
      response: auth.response ?? mobileError(401, "mobile_auth_failed", "Unauthorized"),
    };
  }
  const device = auth.device;
  if (!isExactConnectLinkRole(device.participantRoleKind)) {
    return {
      ok: false,
      device: null,
      response: mobileError(403, "forbidden", CONNECT_LINK_FORBIDDEN_MESSAGE),
    };
  }
  return { ok: true, device, response: null };
}

export async function handleGetConnectLinksRoute(
  request: RouteRequest,
  db: Db,
  options: {
    routePath: string;
    requiredScopes: readonly string[];
  },
): Promise<RouteResponse> {
  const auth = await requireConnectLinkAdminDevice(
    request,
    db,
    "GET",
    options.routePath,
    options.requiredScopes,
  );
  if (!auth.ok || !auth.device) {
    return auth.response ?? mobileError(401, "mobile_auth_failed", "Unauthorized");
  }
  const payload = await buildConnectLinksPayload(db, auth.device);
  return mobileJson(200, payload);
}

export async function handleCreateConnectLinkRoute(
  request: RouteRequest,
  db: Db,
  options: {
    routePath: string;
    requiredScopes: readonly string[];
    allowWebClient: boolean;
    auditSource: "wp_admin" | "app";
  },
): Promise<RouteResponse> {
  const auth = await requireConnectLinkAdminDevice(
    request,
    db,
    "POST",
    options.routePath,
    options.requiredScopes,
  );
  if (!auth.ok || !auth.device) {
    return auth.response ?? mobileError(401, "mobile_auth_failed", "Unauthorized");
  }
  return handleCreateConnectLinkRequest({
    request,
    db,
    caller: auth.device,
    allowWebClient: options.allowWebClient,
    auditSource: options.auditSource,
  });
}

export async function handleRevokeConnectLinkRoute(
  request: RouteRequest,
  db: Db,
  options: {
    method: "POST" | "DELETE";
    routePath: string;
    grantUid: string;
    requiredScopes: readonly string[];
    auditSource: "wp_admin" | "app";
    returnOverview: boolean;
  },
): Promise<RouteResponse> {
  const auth = await requireConnectLinkAdminDevice(
    request,
    db,
    options.method,
    options.routePath,
    options.requiredScopes,
  );
  if (!auth.ok || !auth.device) {
    return auth.response ?? mobileError(401, "mobile_auth_failed", "Unauthorized");
  }
  const caller = auth.device;

  if (!isValidRouteId(options.grantUid)) {
    return mobileError(400, "invalid_request", "Connect link ID is required.");
  }

  const errResponse = await revokeGrantByUid({
    db,
    caller,
    grantUid: options.grantUid,
    auditAction: "mobile.connect_link.revoke",
    usedErrorCode: "connect_link_used",
    usedErrorMessage:
      "This connect link was already used. To remove that phone, disconnect it under Connected devices.",
    notFoundMessage: "Connect link not found.",
    auditSource: options.auditSource,
  });
  if (errResponse) {
    return errResponse;
  }

  if (options.returnOverview) {
    const payload = await buildConnectLinksPayload(db, caller);
    return mobileJson(200, payload);
  }
  return mobileJson(200, { success: true });
}

export function formatLegacyDeviceRecord(
  row: LegacyMobileDeviceRowLike,
  participantsById: Record<string, ParticipantRowLike>,
  callerDeviceUid: string,
  nowMs: number,
): Record<string, unknown> {
  const participant = participantsById[String(row.participantId)] ?? null;
  const participantName = participant ? participant.displayName : null;
  const isAdmin = row.mode === "admin";

  return {
    id: row.deviceUid,
    mode: isAdmin ? "admin" : "participant",
    platform: row.platform === "web" ? "web" : "android",
    deviceName: row.deviceName,
    participantName,
    ownerName: isAdmin ? participantName : null,
    pairedByName: null,
    lastSeenAt: formatNullableDateTime(row.lastSeenAt),
    connectionStatus: computeConnectionStatus(
      row.revokedAt,
      row.refreshExpiresAt,
      row.lastSeenAt,
      nowMs,
    ),
    thisDevice: row.deviceUid === callerDeviceUid,
  };
}

export async function handleListDevicesRoute(
  request: RouteRequest,
  db: Db,
  options: {
    routePath: string;
    enforceManageScope: boolean;
    responseFormat: "legacy" | "admin";
  },
): Promise<RouteResponse> {
  const auth = await requireAdminDevice(
    request,
    db,
    "GET",
    options.routePath,
    ["schedule:read", "session:self"],
    "Only administrator devices can view connected devices.",
  );
  if (!auth.ok || !auth.device) {
    return auth.response ?? mobileError(401, "mobile_auth_failed", "Unauthorized");
  }
  const caller = auth.device;
  const nowMs = Date.now();

  if (options.responseFormat === "legacy") {
    const deviceRows = await db.system.mobile_devices.list({
      orderBy: { createdAt: "desc" },
      limit: 500,
      columns: {
        deviceUid: true,
        participantId: true,
        mode: true,
        platform: true,
        deviceName: true,
        refreshExpiresAt: true,
        revokedAt: true,
        lastSeenAt: true,
      },
    });

    const visibleDevices: LegacyMobileDeviceRowLike[] = [];
    const participantIds: number[] = [];
    for (let i = 0; i < deviceRows.length; i += 1) {
      const row = deviceRows[i];
      if (!row) continue;
      if (options.enforceManageScope && !canManageDeviceRow(row, caller)) {
        continue;
      }
      visibleDevices.push(row);
      participantIds.push(row.participantId);
    }

    const participantsById = await loadParticipantsByIds(db, participantIds);
    const out: Record<string, unknown>[] = [];
    for (let i = 0; i < visibleDevices.length; i += 1) {
      const row = visibleDevices[i];
      if (!row) continue;
      out.push(formatLegacyDeviceRecord(row, participantsById, caller.deviceUid, nowMs));
    }

    return mobileJson(200, {
      contractVersion: 1,
      devices: out,
    });
  }

  const deviceRows = await db.system.mobile_devices.list({
    orderBy: { createdAt: "desc" },
    limit: 500,
    columns: {
      deviceUid: true,
      participantId: true,
      mode: true,
      platform: true,
      deviceName: true,
      appVersion: true,
      scopesJson: true,
      accessExpiresAt: true,
      refreshExpiresAt: true,
      revokedAt: true,
      lastSeenAt: true,
      createdAt: true,
    },
  });

  const visibleDevices: MobileDeviceRowLike[] = [];
  const participantIds: number[] = [];
  for (let i = 0; i < deviceRows.length; i += 1) {
    const row = deviceRows[i];
    if (!row) continue;
    if (options.enforceManageScope && !canManageDeviceRow(row, caller)) {
      continue;
    }
    visibleDevices.push(row);
    participantIds.push(row.participantId);
  }

  const participantsById = await loadParticipantsByIds(db, participantIds);
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < visibleDevices.length; i += 1) {
    const row = visibleDevices[i];
    if (!row) continue;
    out.push(formatAdminDeviceRecord(row, participantsById, nowMs));
  }

  return mobileJson(200, out);
}

export async function handleRevokeDeviceRoute(
  request: RouteRequest,
  db: Db,
  options: {
    method: "POST" | "DELETE";
    routePath: string;
    targetDeviceUid: string;
    validateRouteId: boolean;
    enforceManageScope: boolean;
    cleanupPushSubscriptions: boolean;
    forbiddenMessage: string;
    notFoundMessage: string;
    auditAction: string;
    auditSummary: string;
    includeAuditCreatedAt: boolean;
  },
): Promise<RouteResponse> {
  const auth = await requireAdminDevice(
    request,
    db,
    options.method,
    options.routePath,
    ["schedule:read", "session:self"],
    options.forbiddenMessage,
  );
  if (!auth.ok || !auth.device) {
    return auth.response ?? mobileError(401, "mobile_auth_failed", "Unauthorized");
  }
  const caller = auth.device;

  const isInvalidId = options.validateRouteId
    ? !isValidRouteId(options.targetDeviceUid)
    : options.targetDeviceUid === "";
  if (isInvalidId) {
    return mobileError(400, "invalid_request", "Device ID is required.");
  }

  if (options.targetDeviceUid === caller.deviceUid) {
    return mobileError(
      409,
      "current_device",
      "Use Sign out on this device to disconnect it.",
    );
  }

  const rows = await db.system.mobile_devices.list({
    where: { deviceUid: options.targetDeviceUid },
    limit: 1,
  });
  const target = rows[0];
  if (!target) {
    return mobileError(404, "not_found", options.notFoundMessage);
  }
  if (options.enforceManageScope && !canManageDeviceRow(target, caller)) {
    return mobileError(403, "forbidden", "You are not allowed to revoke this device.");
  }

  if (!target.revokedAt) {
    const nowDate = new Date(Date.now());
    const nowIso = nowDate.toISOString();
    await db.system.mobile_devices.update(target.id, {
      revokedAt: nowIso,
    });
    if (options.includeAuditCreatedAt) {
      await db.system.audit_events.create({
        action: options.auditAction,
        targetType: "mobile_device",
        targetId: target.id,
        outcome: "ok",
        summary: options.auditSummary,
        createdAt: nowIso,
      });
    } else {
      await db.system.audit_events.create({
        action: options.auditAction,
        targetType: "mobile_device",
        targetId: target.id,
        outcome: "ok",
        summary: options.auditSummary,
      });
    }
  }

  if (options.cleanupPushSubscriptions) {
    await purgePushSubscriptions(db, { deviceUid: target.deviceUid });
  }

  return mobileJson(200, { success: true });
}

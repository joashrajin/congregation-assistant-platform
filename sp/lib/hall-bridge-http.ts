import { randomBytes } from "node:crypto";
import type { Db, RouteRequest, RouteResponse } from "spacepress/server";
import { decryptEnvelope, readConfiguredKeys } from "./crypto";
import {
  BRIDGE_SECRET_PURPOSE,
  BRIDGE_TIMESTAMP_SKEW_SEC,
  BRIDGE_VERSION,
  buildBridgePathAndQuery,
  hashBridgeNonce,
  isBridgeTimestampFresh,
  isValidBridgeId,
  isValidPeerId,
  serializeAssignmentRow,
  serializeCardRow,
  serializeDutyRow,
  verifyBridgeSignature,
  type BridgeAssignmentPayload,
  type BridgeAssignmentStatus,
  type BridgeCardPayload,
  type BridgeDutyPayload,
} from "./hall-bridge";
export {
  serializeAssignmentRow,
  serializeCardRow,
  serializeDutyRow,
} from "./hall-bridge";
import { getHeader, parseJsonObject, type QueryLike } from "./mobile-http";

export const BRIDGE_NONCE_PRUNE_BATCH_SIZE = 20;
export const BRIDGE_NONCE_PRUNE_THRESHOLD = 26;

export const BRIDGE_SECURITY_HEADERS: Record<string, string> = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export function bridgeJson(status: number, payload: unknown): RouteResponse {
  return {
    status,
    headers: BRIDGE_SECURITY_HEADERS,
    body: JSON.stringify(payload),
  };
}

export function bridgeError(
  status: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): RouteResponse {
  const payload: Record<string, unknown> = {
    error: code,
    message,
  };
  if (extra) {
    const entries = Object.entries(extra);
    for (let i = 0; i < entries.length; i += 1) {
      const pair = entries[i];
      if (!pair) continue;
      const key = pair[0];
      if (typeof key === "string") {
        payload[key] = pair[1];
      }
    }
  }
  return bridgeJson(status, payload);
}

export interface AuthenticatedBridgePeer {
  peerRowId: number;
  peerId: string;
  hallUid: string;
  hallName: string;
  displayName: string;
  role: "host" | "partner";
  platform: "wordpress" | "spacefast";
}

export type BridgeAuthResult =
  | { ok: true; peer: AuthenticatedBridgePeer; error: null }
  | { ok: false; peer: null; error: RouteResponse };

async function recordBridgeNonce(
  db: Db,
  peerId: string,
  nonceHash: string,
  expiresAt: string,
): Promise<boolean> {
  try {
    await db.system.hall_bridge_nonces.create({
      peerId,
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

export async function pruneExpiredBridgeNonces(db: Db, nowIso: string): Promise<number> {
  const expired = await db.system.hall_bridge_nonces.list({
    where: { expiresAt: { lt: nowIso } },
    limit: BRIDGE_NONCE_PRUNE_BATCH_SIZE,
  });
  let purged = 0;
  for (let i = 0; i < expired.length; i += 1) {
    const row = expired[i];
    if (!row) continue;
    try {
      await db.system.hall_bridge_nonces.purge(row.id);
      purged += 1;
    } catch {
      // Ignore individual purge failures (e.g. concurrent cleanup of the same row).
    }
  }
  return purged;
}

export async function authenticateBridgeRequest(params: {
  method: string;
  routePath: string;
  headers: Record<string, string>;
  query: QueryLike;
  body: string;
  db: Db;
}): Promise<BridgeAuthResult> {
  const keys = readConfiguredKeys();
  const dataKey = keys.dataKey;
  const tokenKey = keys.tokenKey;
  if (!dataKey || !tokenKey || !keys.keysDistinct) {
    return {
      ok: false,
      peer: null,
      error: bridgeError(503, "clm_bridge_unavailable", "Bridge keys are not configured."),
    };
  }

  const versionHeader = getHeader(params.headers, "x-clm-bridge-version");
  const peerId = getHeader(params.headers, "x-clm-bridge-peer");
  const timestamp = getHeader(params.headers, "x-clm-bridge-timestamp");
  const nonce = getHeader(params.headers, "x-clm-bridge-nonce");
  const signature = getHeader(params.headers, "x-clm-bridge-signature");

  if (
    versionHeader !== String(BRIDGE_VERSION) ||
    !isValidPeerId(peerId) ||
    nonce.length < 16 ||
    nonce.length > 128 ||
    signature === "" ||
    !isBridgeTimestampFresh(timestamp)
  ) {
    return {
      ok: false,
      peer: null,
      error: bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request."),
    };
  }

  const peerRows = await params.db.system.hall_bridge_peers.list({
    where: { peerId },
    limit: 1,
  });
  const peerRow = peerRows[0];
  if (!peerRow || peerRow.revokedAt) {
    return {
      ok: false,
      peer: null,
      error: bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request."),
    };
  }

  let sharedSecret = "";
  try {
    sharedSecret = decryptEnvelope(
      peerRow.secretEncrypted,
      { purpose: BRIDGE_SECRET_PURPOSE, recordId: peerRow.peerId },
      dataKey,
    );
  } catch {
    return {
      ok: false,
      peer: null,
      error: bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request."),
    };
  }

  const pathAndQuery = buildBridgePathAndQuery(params.routePath, params.query.entries());
  const valid = verifyBridgeSignature(
    sharedSecret,
    params.method,
    pathAndQuery,
    timestamp,
    nonce,
    params.body,
    signature,
  );
  if (!valid) {
    return {
      ok: false,
      peer: null,
      error: bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request."),
    };
  }

  const nonceHash = hashBridgeNonce(peerRow.peerId, nonce, tokenKey);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const nonceExpiresAt = new Date(nowMs + BRIDGE_TIMESTAMP_SKEW_SEC * 2 * 1000).toISOString();

  const nonceAccepted = await recordBridgeNonce(
    params.db,
    peerRow.peerId,
    nonceHash,
    nonceExpiresAt,
  );
  if (!nonceAccepted) {
    return {
      ok: false,
      peer: null,
      error: bridgeError(401, "clm_bridge_auth_failed", "Unauthorized bridge request."),
    };
  }

  const pruneRoll = randomBytes(1)[0] ?? 255;
  if (pruneRoll < BRIDGE_NONCE_PRUNE_THRESHOLD) {
    try {
      await pruneExpiredBridgeNonces(params.db, nowIso);
    } catch {
      // Lazy pruning is best-effort and must never fail an authenticated response.
    }
  }

  return {
    ok: true,
    peer: {
      peerRowId: peerRow.id,
      peerId: peerRow.peerId,
      hallUid: peerRow.hallUid,
      hallName: peerRow.hallName,
      displayName: peerRow.displayName,
      role: peerRow.role,
      platform: peerRow.platform,
    },
    error: null,
  };
}

export interface BridgeAssignmentRowLike {
  bridgeAssignmentId: string;
  bridgeCardId: string;
  code: string;
  scheduledMonth: string;
  dueDate: string | null;
  holderPeerId: string;
  previousHolderPeerId: string | null;
  status: BridgeAssignmentStatus;
  checklistStateJson: string;
  completedDate: string | null;
  durationMinutes: number | null;
  volunteerCount: number | null;
  repairNotes: string;
  completedAtIso: string | null;
  recordedAtIso: string | null;
  rowVersion: number;
  updatedAtIso: string;
}

export function guardBridgeAssignmentMutation(
  peer: AuthenticatedBridgePeer,
  row: BridgeAssignmentRowLike,
): RouteResponse | null {
  if (peer.role !== "host" && row.holderPeerId !== peer.peerId) {
    return bridgeError(
      403,
      "clm_bridge_forbidden",
      "Only the assigned holder congregation or hall host can modify this assignment.",
    );
  }
  if (row.status === "recorded" || row.status === "cancelled") {
    return bridgeError(
      409,
      "bridge_assignment_closed",
      `Bridge assignment is ${row.status} and cannot be modified.`,
      {
        status: row.status,
        current: serializeAssignmentRow(row),
      },
    );
  }
  return null;
}

export function maxIsoWatermark(values: string[]): string {
  let latest = "";
  for (let i = 0; i < values.length; i += 1) {
    const val = values[i];
    if (val && val > latest) {
      latest = val;
    }
  }
  return latest !== "" ? latest : new Date().toISOString();
}

export async function authenticateBridgeRoute(
  request: RouteRequest,
  db: Db,
  method: string,
  routePath: string,
): Promise<BridgeAuthResult> {
  return authenticateBridgeRequest({
    method,
    routePath,
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
  });
}

export type ParseAssignmentMutationResult =
  | {
      ok: true;
      peer: AuthenticatedBridgePeer;
      bridgeAssignmentId: string;
      body: Record<string, unknown>;
      expectedVersion: number;
    }
  | { ok: false; error: RouteResponse };

export async function parseAssignmentMutationRequest(
  request: RouteRequest,
  db: Db,
  action: string,
): Promise<ParseAssignmentMutationResult> {
  const bridgeAssignmentId = (request.params.id ?? "").trim();
  const routePath = `/clm-hall-bridge/v1/maintenance/assignments/${bridgeAssignmentId}/${action}`;

  const auth = await authenticateBridgeRoute(request, db, "POST", routePath);
  if (!auth.ok) return { ok: false, error: auth.error! };

  if (!isValidBridgeId(bridgeAssignmentId)) {
    return {
      ok: false,
      error: bridgeError(400, "invalid_request", "Valid assignment ID is required."),
    };
  }

  const body = parseJsonObject(request.body);
  if (!body) {
    return {
      ok: false,
      error: bridgeError(400, "invalid_request", "Request body must be a JSON object."),
    };
  }

  const expectedVersion =
    typeof body.expectedVersion === "number" ? Math.floor(body.expectedVersion) : 0;

  return { ok: true, peer: auth.peer!, bridgeAssignmentId, body, expectedVersion };
}

export interface BridgeAssignmentRow {
  id: number;
  hallUid: string;
  bridgeAssignmentId: string;
  bridgeCardId: string;
  code: string;
  scheduledMonth: string;
  dueDate: string | null;
  holderPeerId: string;
  previousHolderPeerId: string | null;
  status: BridgeAssignmentStatus;
  checklistStateJson: string;
  completedDate: string | null;
  durationMinutes: number | null;
  volunteerCount: number | null;
  repairNotes: string;
  completedAtIso: string | null;
  recordedAtIso: string | null;
  rowVersion: number;
  updatedAtIso: string;
}

export type LoadAssignmentForMutationResult =
  | { ok: true; row: BridgeAssignmentRow }
  | { ok: false; error: RouteResponse };

export async function loadAssignmentForMutation(
  db: Db,
  peer: AuthenticatedBridgePeer,
  bridgeAssignmentId: string,
  expectedVersion: number,
): Promise<LoadAssignmentForMutationResult> {
  const rows = await db.system.hall_bridge_assignments.list({
    where: { hallUid: peer.hallUid, bridgeAssignmentId },
    limit: 1,
  });
  const row = rows[0];
  if (!row || row.hallUid !== peer.hallUid) {
    return { ok: false, error: bridgeError(404, "not_found", "Bridge assignment not found.") };
  }

  const guardError = guardBridgeAssignmentMutation(peer, row);
  if (guardError) {
    return { ok: false, error: guardError };
  }

  if (expectedVersion > 0 && row.rowVersion > expectedVersion) {
    return {
      ok: false,
      error: bridgeError(
        409,
        "bridge_version_conflict",
        "A newer version of this assignment exists on the hall host.",
        { expectedVersion, currentVersion: row.rowVersion, current: serializeAssignmentRow(row) },
      ),
    };
  }

  return { ok: true, row };
}

const BRIDGE_DUTIES_LIMIT = 500;
const BRIDGE_CARDS_LIMIT = 200;
const BRIDGE_ASSIGNMENTS_LIMIT = 500;

export interface LoadBridgeCollectionsOptions {
  ordered?: boolean;
  since?: string;
}

export interface BridgeCollectionsResult {
  hallDuties: BridgeDutyPayload[];
  maintenanceCards: BridgeCardPayload[];
  maintenanceAssignments: BridgeAssignmentPayload[];
  watermark: string;
}

async function loadBridgeChangeRows(db: Db, hallUid: string, since: string) {
  if (since !== "") {
    const [dutyRowsRaw, cardRowsRaw, assignmentRowsRaw] = await Promise.all([
      db.system.hall_bridge_duties.list({
        where: { hallUid, updatedAtIso: { gt: since } },
        orderBy: { updatedAtIso: "asc" },
        limit: BRIDGE_DUTIES_LIMIT + 1,
      }),
      db.system.hall_bridge_cards.list({
        where: { hallUid, updatedAtIso: { gt: since } },
        orderBy: { updatedAtIso: "asc" },
        limit: BRIDGE_CARDS_LIMIT + 1,
      }),
      db.system.hall_bridge_assignments.list({
        where: { hallUid, updatedAtIso: { gt: since } },
        orderBy: { updatedAtIso: "asc" },
        limit: BRIDGE_ASSIGNMENTS_LIMIT + 1,
      }),
    ]);
    return { dutyRowsRaw, cardRowsRaw, assignmentRowsRaw };
  }

  const [dutyRowsRaw, cardRowsRaw, assignmentRowsRaw] = await Promise.all([
    db.system.hall_bridge_duties.list({
      where: { hallUid },
      orderBy: { updatedAtIso: "asc" },
      limit: BRIDGE_DUTIES_LIMIT + 1,
    }),
    db.system.hall_bridge_cards.list({
      where: { hallUid },
      orderBy: { updatedAtIso: "asc" },
      limit: BRIDGE_CARDS_LIMIT + 1,
    }),
    db.system.hall_bridge_assignments.list({
      where: { hallUid },
      orderBy: { updatedAtIso: "asc" },
      limit: BRIDGE_ASSIGNMENTS_LIMIT + 1,
    }),
  ]);
  return { dutyRowsRaw, cardRowsRaw, assignmentRowsRaw };
}

export async function loadBridgeCollections(
  db: Db,
  hallUid: string,
  options?: LoadBridgeCollectionsOptions,
): Promise<BridgeCollectionsResult> {
  const ordered = options?.ordered === true;
  const since = options?.since ?? "";

  if (ordered) {
    const [dutyRows, cardRows, assignmentRows] = await Promise.all([
      db.system.hall_bridge_duties.list({
        where: { hallUid },
        orderBy: { weekStart: "asc" },
        limit: BRIDGE_DUTIES_LIMIT,
      }),
      db.system.hall_bridge_cards.list({
        where: { hallUid },
        orderBy: { sortOrder: "asc" },
        limit: BRIDGE_CARDS_LIMIT,
      }),
      db.system.hall_bridge_assignments.list({
        where: { hallUid },
        orderBy: { scheduledMonth: "desc" },
        limit: BRIDGE_ASSIGNMENTS_LIMIT,
      }),
    ]);

    const timestamps: string[] = [];
    const hallDuties: BridgeDutyPayload[] = [];
    for (let i = 0; i < dutyRows.length; i += 1) {
      const row = dutyRows[i];
      if (!row || (since !== "" && row.updatedAtIso <= since)) continue;
      timestamps.push(row.updatedAtIso);
      hallDuties.push(serializeDutyRow(row));
    }

    const maintenanceCards: BridgeCardPayload[] = [];
    for (let i = 0; i < cardRows.length; i += 1) {
      const row = cardRows[i];
      if (!row || (since !== "" && row.updatedAtIso <= since)) continue;
      timestamps.push(row.updatedAtIso);
      maintenanceCards.push(serializeCardRow(row));
    }

    const maintenanceAssignments: BridgeAssignmentPayload[] = [];
    for (let i = 0; i < assignmentRows.length; i += 1) {
      const row = assignmentRows[i];
      if (!row || (since !== "" && row.updatedAtIso <= since)) continue;
      timestamps.push(row.updatedAtIso);
      maintenanceAssignments.push(serializeAssignmentRow(row));
    }

    const watermark =
      timestamps.length > 0
        ? maxIsoWatermark(timestamps)
        : since !== ""
          ? since
          : new Date().toISOString();

    return { hallDuties, maintenanceCards, maintenanceAssignments, watermark };
  }

  const { dutyRowsRaw, cardRowsRaw, assignmentRowsRaw } = await loadBridgeChangeRows(
    db,
    hallUid,
    since,
  );

  const dutiesTruncated = dutyRowsRaw.length > BRIDGE_DUTIES_LIMIT;
  const dutyLimit = dutiesTruncated ? BRIDGE_DUTIES_LIMIT : dutyRowsRaw.length;

  const cardsTruncated = cardRowsRaw.length > BRIDGE_CARDS_LIMIT;
  const cardLimit = cardsTruncated ? BRIDGE_CARDS_LIMIT : cardRowsRaw.length;

  const assignmentsTruncated = assignmentRowsRaw.length > BRIDGE_ASSIGNMENTS_LIMIT;
  const assignmentLimit = assignmentsTruncated
    ? BRIDGE_ASSIGNMENTS_LIMIT
    : assignmentRowsRaw.length;

  const timestamps: string[] = [];
  const hallDuties: BridgeDutyPayload[] = [];
  let lastDutyUpdatedAt = "";
  for (let i = 0; i < dutyLimit; i += 1) {
    const row = dutyRowsRaw[i];
    if (!row || (since !== "" && row.updatedAtIso <= since)) continue;
    lastDutyUpdatedAt = row.updatedAtIso;
    timestamps.push(row.updatedAtIso);
    hallDuties.push(serializeDutyRow(row));
  }

  const maintenanceCards: BridgeCardPayload[] = [];
  let lastCardUpdatedAt = "";
  for (let i = 0; i < cardLimit; i += 1) {
    const row = cardRowsRaw[i];
    if (!row || (since !== "" && row.updatedAtIso <= since)) continue;
    lastCardUpdatedAt = row.updatedAtIso;
    timestamps.push(row.updatedAtIso);
    maintenanceCards.push(serializeCardRow(row));
  }

  const maintenanceAssignments: BridgeAssignmentPayload[] = [];
  let lastAssignmentUpdatedAt = "";
  for (let i = 0; i < assignmentLimit; i += 1) {
    const row = assignmentRowsRaw[i];
    if (!row || (since !== "" && row.updatedAtIso <= since)) continue;
    lastAssignmentUpdatedAt = row.updatedAtIso;
    timestamps.push(row.updatedAtIso);
    maintenanceAssignments.push(serializeAssignmentRow(row));
  }

  let watermark = "";
  if (timestamps.length > 0) {
    watermark = maxIsoWatermark(timestamps);
  } else if (since !== "") {
    watermark = since;
  } else {
    watermark = new Date().toISOString();
  }

  let clampBoundary = "";
  if (dutiesTruncated && lastDutyUpdatedAt !== "") {
    clampBoundary = lastDutyUpdatedAt;
  }
  if (cardsTruncated && lastCardUpdatedAt !== "") {
    if (clampBoundary === "" || lastCardUpdatedAt < clampBoundary) {
      clampBoundary = lastCardUpdatedAt;
    }
  }
  if (assignmentsTruncated && lastAssignmentUpdatedAt !== "") {
    if (clampBoundary === "" || lastAssignmentUpdatedAt < clampBoundary) {
      clampBoundary = lastAssignmentUpdatedAt;
    }
  }
  if (clampBoundary !== "" && clampBoundary < watermark) {
    watermark = clampBoundary;
  }

  return { hallDuties, maintenanceCards, maintenanceAssignments, watermark };
}

import { randomUUID } from "node:crypto";
import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { readValidConfiguredKeys } from "../../../../../lib/crypto";
import {
  MAX_PAIRING_LIST_LIMIT,
  MAX_WAITING_GRANTS_PER_MAKER,
  buildPairingCreateResponse,
  canManageGrantRow,
  countWaitingGrantsForMaker,
  formatWaitingCodeRecord,
  hasOnlyAllowedKeys,
  isAdminRoleKind,
  isCoordinatorRole,
  isGrantWaiting,
  loadParticipantsByIds,
  mobileMakerKey,
  requireAdminDevice,
  resolveParticipantByRef,
  type PairingGrantRowLike,
  type ParticipantRowLike,
} from "../../../../../lib/mobile-admin-pairing";
import {
  MOBILE_PAIRING_TTL_MS,
  defaultPlanForParticipant,
  formatMobileDateTime,
  generateMobileToken,
  hashMobileSecret,
} from "../../../../../lib/mobile-auth";
import { mobileError, mobileJson, parseJsonObject } from "../../../../../lib/mobile-http";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireAdminDevice(
    request,
    db,
    "GET",
    "/clm-mobile/v1/mobile/pairings",
    ["schedule:read", "session:self"],
    "Only administrator devices can view waiting pairing codes.",
  );
  if (!auth.ok || !auth.device) {
    return auth.response!;
  }
  const caller = auth.device;

  const nowMs = Date.now();
  const nowDate = new Date(nowMs);
  const nowIso = nowDate.toISOString();

  const grantRows = await db.system.mobile_pairing_grants.list({
    where: {
      consumedAt: { isNull: true },
      revokedAt: { isNull: true },
      expiresAt: { gte: nowIso },
    },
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
  });

  const visibleGrants: PairingGrantRowLike[] = [];
  const participantIds: number[] = [];
  for (let i = 0; i < grantRows.length; i += 1) {
    const row = grantRows[i];
    if (!row) continue;
    if (!isGrantWaiting(row, nowMs)) continue;
    if (!canManageGrantRow(row, caller)) continue;
    visibleGrants.push(row);
    participantIds.push(row.participantId);
    if (row.createdByUserId < 0) {
      participantIds.push(-row.createdByUserId);
    }
  }

  const participantsById = await loadParticipantsByIds(db, participantIds);
  const codes: Record<string, unknown>[] = [];
  for (let i = 0; i < visibleGrants.length; i += 1) {
    const row = visibleGrants[i];
    if (!row) continue;
    codes.push(formatWaitingCodeRecord(row, participantsById));
  }

  return mobileJson(200, { codes });
}

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireAdminDevice(
    request,
    db,
    "POST",
    "/clm-mobile/v1/mobile/pairings",
    ["schedule:read", "session:self"],
    "Only administrator devices can create pairing codes.",
  );
  if (!auth.ok || !auth.device) {
    return auth.response!;
  }
  const caller = auth.device;

  const keys = readValidConfiguredKeys();
  if (!keys) {
    return mobileError(503, "mobile_unavailable", "Mobile pairing keys are not configured.");
  }

  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Expected a JSON object with valid pairing fields.");
  }
  if (!hasOnlyAllowedKeys(body, ["mode", "participantId", "clientType", "wpUserId"])) {
    return mobileError(400, "invalid_request", "Expected a JSON object with valid pairing fields.");
  }

  const modeRaw = body.mode;
  if (modeRaw !== "auto" && modeRaw !== "participant" && modeRaw !== "admin") {
    return mobileError(400, "invalid_request", "mode must be auto, participant, or admin.");
  }

  const clientRaw = body.clientType;
  if (clientRaw !== "android" && clientRaw !== "web") {
    return mobileError(400, "invalid_request", "clientType must be android or web.");
  }
  const clientType: "android" | "web" = clientRaw;

  const hasParticipantId = Object.hasOwn(body, "participantId") && body.participantId !== null && body.participantId !== "";
  const hasWpUserId = Object.hasOwn(body, "wpUserId") && body.wpUserId !== null && body.wpUserId !== "";
  const callerIsCoord = isCoordinatorRole(caller.participantRoleKind);

  let target: ParticipantRowLike | null = null;
  let effectiveMode: "participant" | "admin" = "participant";

  if (modeRaw === "auto") {
    if (hasParticipantId === hasWpUserId) {
      return mobileError(400, "invalid_request", "Provide exactly one of participantId or wpUserId.");
    }
    if (hasWpUserId) {
      const wpUserIdValue = typeof body.wpUserId === "number" ? body.wpUserId : 0;
      if (!Number.isInteger(wpUserIdValue) || wpUserIdValue < 1) {
        return mobileError(400, "invalid_request", "wpUserId must be a positive integer.");
      }
      if (wpUserIdValue !== caller.participantRowId && !callerIsCoord) {
        return mobileError(
          403,
          "connect_administrator_forbidden",
          "Only the Coordinator can connect another administrator's app.",
        );
      }
      target = await resolveParticipantByRef(db, wpUserIdValue);
      if (!target || !target.active) {
        return mobileError(404, "not_found", "Selected account was not found or is inactive.");
      }
      if (!isAdminRoleKind(target.roleKind)) {
        return mobileError(
          409,
          "pairing_target_unavailable",
          "This account does not have an administrator role for the app.",
        );
      }
      effectiveMode = "admin";
    } else {
      const pRef =
        typeof body.participantId === "string" || typeof body.participantId === "number"
          ? body.participantId
          : "";
      if (String(pRef).trim() === "") {
        return mobileError(400, "invalid_request", "participantId is invalid.");
      }
      target = await resolveParticipantByRef(db, pRef);
      if (!target || !target.active) {
        return mobileError(404, "not_found", "Selected person was not found or is inactive.");
      }
      const targetIsAdmin = isAdminRoleKind(target.roleKind);
      if (targetIsAdmin && target.id !== caller.participantRowId && !callerIsCoord) {
        return mobileError(
          403,
          "connect_administrator_forbidden",
          "Only the Coordinator can connect another administrator's app.",
        );
      }
      effectiveMode = targetIsAdmin ? "admin" : "participant";
    }
  } else if (modeRaw === "participant") {
    if (!hasParticipantId) {
      return mobileError(400, "invalid_request", "participantId is required.");
    }
    const pRef =
      typeof body.participantId === "string" || typeof body.participantId === "number"
        ? body.participantId
        : "";
    if (String(pRef).trim() === "") {
      return mobileError(400, "invalid_request", "participantId is invalid.");
    }
    target = await resolveParticipantByRef(db, pRef);
    if (!target || !target.active) {
      return mobileError(404, "not_found", "Selected person was not found or is inactive.");
    }
    if (isAdminRoleKind(target.roleKind) && target.id !== caller.participantRowId && !callerIsCoord) {
      return mobileError(
        403,
        "connect_administrator_forbidden",
        "Only the Coordinator can connect another administrator's app.",
      );
    }
    effectiveMode = "participant";
  } else {
    let targetId = caller.participantRowId;
    if (hasWpUserId) {
      const wpUserIdValue = typeof body.wpUserId === "number" ? body.wpUserId : 0;
      if (!Number.isInteger(wpUserIdValue) || wpUserIdValue < 1) {
        return mobileError(400, "invalid_request", "wpUserId must be a positive integer.");
      }
      targetId = wpUserIdValue;
    }
    if (targetId !== caller.participantRowId && !callerIsCoord) {
      return mobileError(
        403,
        "connect_administrator_forbidden",
        "Only the Coordinator can connect another administrator's app.",
      );
    }
    target = await resolveParticipantByRef(db, targetId);
    if (!target || !target.active) {
      return mobileError(404, "not_found", "Selected account was not found or is inactive.");
    }
    if (!isAdminRoleKind(target.roleKind)) {
      return mobileError(
        409,
        "pairing_target_unavailable",
        "This account does not have an administrator role for the app.",
      );
    }
    effectiveMode = "admin";
  }

  const resolvedTarget = target;
  if (!resolvedTarget) {
    return mobileError(404, "not_found", "Selected person was not found or is inactive.");
  }

  const nowMs = Date.now();
  const waitingCount = await countWaitingGrantsForMaker(db, caller.participantRowId, nowMs);
  if (waitingCount >= MAX_WAITING_GRANTS_PER_MAKER) {
    return mobileError(
      429,
      "rate_limited",
      "Too many waiting pairing codes. Revoke unused codes first.",
    );
  }

  const plan =
    effectiveMode === "admin"
      ? defaultPlanForParticipant(resolvedTarget.roleKind, clientType)
      : defaultPlanForParticipant("publisher", clientType);
  const pairingCode = generateMobileToken();
  const tokenHash = hashMobileSecret("mobile.pairing", pairingCode, keys.tokenKey);
  const expiresDate = new Date(nowMs + MOBILE_PAIRING_TTL_MS);
  const nowIso = new Date(nowMs).toISOString();
  const expiresIso = expiresDate.toISOString();
  const expiresFormatted = formatMobileDateTime(expiresDate);

  const created = await db.system.mobile_pairing_grants.create({
    grantUid: randomUUID() as string,
    participantId: resolvedTarget.id,
    mode: effectiveMode,
    clientType,
    scopesJson: JSON.stringify(plan.scopes),
    tokenHash,
    createdByUserId: mobileMakerKey(caller.participantRowId),
    expiresAt: expiresIso,
    createdAt: nowIso,
  });

  await db.system.audit_events.create({
    action: "mobile.pairing.create",
    targetType: "mobile_pairing_grant",
    targetId: created.id,
    outcome: "ok",
    summary: `One-time ${clientType} ${effectiveMode} pairing code created.`,
    createdAt: nowIso,
  });

  return mobileJson(
    201,
    buildPairingCreateResponse({
      grantUid: created.grantUid,
      mode: effectiveMode,
      clientType,
      scopes: plan.scopes,
      expiresFormatted,
      pairingCode,
      isAutoMode: modeRaw === "auto",
      roleKind: resolvedTarget.roleKind,
    }),
  );
}

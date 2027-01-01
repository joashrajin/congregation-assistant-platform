import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";
import {
  EMERGENCY_RECORD_PURPOSE,
  canManageEmergency,
  decryptProtectedText,
} from "../../../../../lib/mobile-care-and-witnessing";
import { parseStringListJson } from "../../../../../lib/mobile-requests";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: `/clm-mobile/v1/emergency-families/${id}`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManageEmergency(device.mode, device.participantRoleKind)) {
    return mobileError(
      403,
      "forbidden",
      "Emergency records are restricted to authorized coordinators.",
    );
  }
  const rows = await db.system.emergency_families.list({ where: { familyUid: id }, limit: 1 });
  const fam = rows[0];
  if (!fam) return mobileError(404, "not_found", "Household not found.");
  const dec = decryptProtectedText(EMERGENCY_RECORD_PURPOSE, fam.familyUid, fam.recordEncrypted);
  if (!dec.ok) {
    return mobileError(
      503,
      "encryption_unavailable",
      "Encryption keys must be configured to read emergency records.",
    );
  }
  let record: unknown = null;
  if (dec.plaintext !== "") {
    try {
      record = JSON.parse(dec.plaintext);
    } catch {
      record = null;
    }
  }
  return mobileJson(200, {
    id: fam.familyUid,
    groupLabel: fam.groupLabel,
    name: fam.householdName,
    memberParticipantIds: parseStringListJson(fam.memberParticipantUidsJson),
    recordUpdatedAt: fam.recordUpdatedAt ?? null,
    record,
  });
}

export async function PATCH(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "PATCH",
    routePath: `/clm-mobile/v1/emergency-families/${id}`,
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManageEmergency(device.mode, device.participantRoleKind)) {
    return mobileError(
      403,
      "forbidden",
      "Emergency records are restricted to authorized coordinators.",
    );
  }
  const rows = await db.system.emergency_families.list({ where: { familyUid: id }, limit: 1 });
  const fam = rows[0];
  if (!fam) return mobileError(404, "not_found", "Household not found.");
  const body = parseJsonObject(request.body);
  if (!body) return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  const householdName =
    (typeof body.name === "string" ? body.name.trim() : "") !== ""
      ? (typeof body.name === "string" ? body.name.trim() : "").slice(0, 160)
      : fam.householdName;
  const groupLabel =
    (typeof body.groupLabel === "string" ? body.groupLabel.trim() : "") !== ""
      ? (typeof body.groupLabel === "string" ? body.groupLabel.trim() : "").slice(0, 60)
      : fam.groupLabel;
  await db.system.emergency_families.update(fam.id, {
    householdName,
    groupLabel,
    updatedAt: new Date().toISOString(),
  });
  return mobileJson(200, {
    id: fam.familyUid,
    groupLabel,
    name: householdName,
  });
}

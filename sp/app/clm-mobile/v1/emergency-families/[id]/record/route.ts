import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../../lib/mobile-http";
import {
  EMERGENCY_RECORD_PURPOSE,
  canManageEmergency,
  encryptProtectedText,
} from "../../../../../../lib/mobile-care-and-witnessing";

export const access = "anyone";

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const id = (request.params.id ?? "").trim();
  const auth = await requireMobileAuth(request, db, {
    method: "PUT",
    routePath: `/clm-mobile/v1/emergency-families/${id}/record`,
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
  if (!body || !body.payload || typeof body.payload !== "object") {
    return mobileError(400, "invalid_request", "payload object is required.");
  }
  const serialized = JSON.stringify(body.payload) ?? "";
  if (serialized.length > 8000) {
    return mobileError(400, "invalid_request", "Emergency payload is too large.");
  }
  const enc = encryptProtectedText(EMERGENCY_RECORD_PURPOSE, fam.familyUid, serialized);
  if (!enc.ok) {
    return mobileError(
      503,
      "encryption_unavailable",
      "Encryption keys must be configured to write emergency records.",
    );
  }
  const nowIso = new Date().toISOString();
  await db.system.emergency_families.update(fam.id, {
    recordEncrypted: enc.ciphertext,
    recordUpdatedAt: nowIso,
    updatedAt: nowIso,
  });
  return mobileJson(200, {
    id: fam.familyUid,
    recordUpdatedAt: nowIso,
    saved: true,
  });
}

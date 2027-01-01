import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../lib/mobile-http";
import {
  EMERGENCY_RECORD_PURPOSE,
  decryptProtectedText,
  encryptProtectedText,
} from "../../../../lib/mobile-care-and-witnessing";
import { parseStringListJson } from "../../../../lib/mobile-requests";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/self-emergency-info",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const families = await db.system.emergency_families.list({
    limit: 300,
    columns: {
      id: true,
      familyUid: true,
      householdName: true,
      memberParticipantUidsJson: true,
      recordUpdatedAt: true,
    },
  });
  const mine = families.find((f) =>
    parseStringListJson(f.memberParticipantUidsJson).includes(device.participantUid),
  );
  if (!mine) {
    return mobileJson(200, {
      contractVersion: 1,
      hasFamily: false,
      familyId: null,
      record: null,
    });
  }
  const detail = await db.system.emergency_families.get(mine.id, {
    columns: { recordEncrypted: true },
  });
  if (!detail) {
    return mobileJson(200, {
      contractVersion: 1,
      hasFamily: false,
      familyId: null,
      record: null,
    });
  }
  const dec = decryptProtectedText(
    EMERGENCY_RECORD_PURPOSE,
    mine.familyUid,
    detail.recordEncrypted,
  );
  if (!dec.ok) {
    return mobileError(
      503,
      "encryption_unavailable",
      "Encryption keys must be configured to read emergency info.",
    );
  }
  let parsed: unknown = null;
  if (dec.plaintext !== "") {
    try {
      parsed = JSON.parse(dec.plaintext);
    } catch {
      parsed = null;
    }
  }
  return mobileJson(200, {
    contractVersion: 1,
    hasFamily: true,
    familyId: mine.familyUid,
    householdName: mine.householdName,
    recordUpdatedAt: mine.recordUpdatedAt ?? null,
    record: parsed,
  });
}

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "PUT",
    routePath: "/clm-mobile/v1/self-emergency-info",
    requiredScopes: ["assignments:self"],
  });
  if (!auth.ok) return auth.response!;
  const body = parseJsonObject(request.body);
  if (!body || !body.payload || typeof body.payload !== "object") {
    return mobileError(400, "invalid_request", "payload object is required.");
  }
  const device = auth.device!;
  const families = await db.system.emergency_families.list({
    limit: 300,
    columns: {
      id: true,
      familyUid: true,
      memberParticipantUidsJson: true,
    },
  });
  const mine = families.find((f) =>
    parseStringListJson(f.memberParticipantUidsJson).includes(device.participantUid),
  );
  if (!mine) {
    return mobileError(
      404,
      "not_found",
      "No household emergency profile is linked to your account.",
    );
  }
  const serialized = JSON.stringify(body.payload) ?? "";
  if (serialized.length > 8000) {
    return mobileError(400, "invalid_request", "Emergency payload is too large.");
  }
  const enc = encryptProtectedText(EMERGENCY_RECORD_PURPOSE, mine.familyUid, serialized);
  if (!enc.ok) {
    return mobileError(
      503,
      "encryption_unavailable",
      "Encryption keys must be configured to save emergency info.",
    );
  }
  const nowIso = new Date().toISOString();
  await db.system.emergency_families.update(mine.id, {
    recordEncrypted: enc.ciphertext,
    recordUpdatedAt: nowIso,
    updatedAt: nowIso,
  });
  return mobileJson(200, {
    familyId: mine.familyUid,
    recordUpdatedAt: nowIso,
    saved: true,
  });
}

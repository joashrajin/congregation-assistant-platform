import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../lib/mobile-http";
import { canManageEmergency } from "../../../../lib/mobile-care-and-witnessing";
import { generateUid, parseStringListJson } from "../../../../lib/mobile-requests";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/emergency-families",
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
  const rows = await db.system.emergency_families.list({
    limit: 300,
    columns: {
      familyUid: true,
      groupLabel: true,
      householdName: true,
      memberParticipantUidsJson: true,
      recordUpdatedAt: true,
    },
  });
  return mobileJson(200, {
    canManageEmergency: true,
    families: rows.map((f) => {
      const recordUpdatedAt = f.recordUpdatedAt;
      return {
        id: f.familyUid,
        groupLabel: f.groupLabel,
        name: f.householdName,
        memberCount: parseStringListJson(f.memberParticipantUidsJson).length,
        hasRecord: typeof recordUpdatedAt === "string" && recordUpdatedAt.trim() !== "",
        recordUpdatedAt: recordUpdatedAt ?? null,
      };
    }),
  });
}

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/emergency-families",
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
  const body = parseJsonObject(request.body);
  if (!body) return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  const householdName = typeof body.name === "string" ? body.name.trim().slice(0, 160) : "";
  if (householdName === "") {
    return mobileError(400, "invalid_request", "Household name is required.");
  }
  const groupLabel =
    (typeof body.groupLabel === "string" ? body.groupLabel.trim() : "") !== ""
      ? (typeof body.groupLabel === "string" ? body.groupLabel.trim() : "").slice(0, 60)
      : "Group 1";
  const membersRaw = body.memberParticipantIds;
  const members: string[] = [];
  if (Array.isArray(membersRaw)) {
    const items = membersRaw as unknown[];
    for (let i = 0; i < items.length; i += 1) {
      const entry = items[i];
      if (typeof entry === "string" && entry.trim() !== "") {
        members.push(entry.trim().slice(0, 64));
      }
    }
  }
  const familyUid = generateUid("efam");
  await db.system.emergency_families.create({
    familyUid,
    groupLabel,
    householdName,
    memberParticipantUidsJson: JSON.stringify(members),
    updatedAt: new Date().toISOString(),
  });
  return mobileJson(201, {
    id: familyUid,
    groupLabel,
    name: householdName,
    memberCount: members.length,
    hasRecord: false,
  });
}

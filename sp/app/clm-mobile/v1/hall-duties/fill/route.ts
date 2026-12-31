import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { hallBridgePushJob } from "../../../../../hall-bridge-push";
import {
  buildDutyKey,
  isValidBridgeDate,
  slugifyPeerId,
  type BridgeDutyKind,
} from "../../../../../lib/hall-bridge";
import {
  MAX_HALL_DUTY_WEEKS,
  UNASSIGNED_OWN_GROUP_ID,
  addDaysIso,
  buildHallCongregations,
  buildHallDutyPlanResponse,
  buildLocalGroups,
  findCongregationById,
  mondayOfDate,
  type HallCongregationIndex,
  type HallDutyGroup,
} from "../../../../../lib/mobile-hall-duties";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";

export const access = "anyone";

const MAX_PATTERN_LENGTH = 10;

interface PatternSlot {
  holderPeerId: string;
  localGroupLabel: string | null;
}

interface ResolvePatternResult {
  ok: boolean;
  slot: PatternSlot | null;
  error: RouteResponse | null;
}

function findGroupById(groups: HallDutyGroup[], id: number): HallDutyGroup | null {
  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i];
    if (g && g.id === id) return g;
  }
  return null;
}

function resolvePatternEntry(
  raw: unknown,
  groups: HallDutyGroup[],
  congIndex: HallCongregationIndex,
  ownPeerId: string,
): ResolvePatternResult {
  if (raw === null) {
    return { ok: true, slot: null, error: null };
  }
  if (typeof raw === "number" && Number.isInteger(raw)) {
    if (raw === UNASSIGNED_OWN_GROUP_ID) {
      return { ok: true, slot: { holderPeerId: ownPeerId, localGroupLabel: null }, error: null };
    }
    const group = findGroupById(groups, raw);
    if (!group) {
      return {
        ok: false,
        slot: null,
        error: mobileError(400, "invalid_request", `Group ${raw} was not found.`),
      };
    }
    return { ok: true, slot: { holderPeerId: ownPeerId, localGroupLabel: group.label }, error: null };
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const congId = obj.congregationId;
    if (typeof congId === "number" && Number.isInteger(congId)) {
      const cong = findCongregationById(congIndex, congId);
      if (!cong) {
        return {
          ok: false,
          slot: null,
          error: mobileError(400, "invalid_request", `Congregation ${congId} was not found.`),
        };
      }
      return { ok: true, slot: { holderPeerId: cong.peerId, localGroupLabel: null }, error: null };
    }
  }
  return {
    ok: false,
    slot: null,
    error: mobileError(
      400,
      "invalid_request",
      "Each pattern entry must be a group ID, { congregationId }, or null.",
    ),
  };
}

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/hall-duties/fill",
    requiredScopes: ["schedule:read", "session:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  if (device.mode !== "admin") {
    return mobileError(403, "forbidden", "Only an administrator can fill the hall duty rota.");
  }

  const payload = parseJsonObject(request.body);
  if (!payload) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const fromRaw = typeof payload.from === "string" ? payload.from.trim() : "";
  if (!isValidBridgeDate(fromRaw)) {
    return mobileError(400, "invalid_request", "Provide a valid YYYY-MM-DD from date.");
  }
  const startWeek = mondayOfDate(fromRaw);

  const weeksCountRaw = typeof payload.weeks === "number" ? payload.weeks : 0;
  if (!Number.isInteger(weeksCountRaw) || weeksCountRaw < 1 || weeksCountRaw > MAX_HALL_DUTY_WEEKS) {
    return mobileError(
      400,
      "invalid_request",
      `weeks must be an integer between 1 and ${MAX_HALL_DUTY_WEEKS}.`,
    );
  }

  const dutiesRaw = payload.duties;
  if (!Array.isArray(dutiesRaw) || (dutiesRaw as unknown[]).length === 0) {
    return mobileError(400, "invalid_request", "duties must be a non-empty array.");
  }
  const dutyListRaw = dutiesRaw as unknown[];
  const duties: BridgeDutyKind[] = [];
  for (let i = 0; i < dutyListRaw.length; i += 1) {
    const d = dutyListRaw[i];
    if (d === "cleaning") {
      if (!duties.includes("cleaning")) duties.push("cleaning");
    } else if (d === "gardening") {
      if (!duties.includes("gardening")) duties.push("gardening");
    } else {
      return mobileError(400, "invalid_request", "duties entries must be cleaning or gardening.");
    }
  }

  const patternRaw = payload.pattern;
  if (!Array.isArray(patternRaw)) {
    return mobileError(400, "invalid_request", "pattern must be an array.");
  }
  const patternInput = patternRaw as unknown[];
  if (patternInput.length === 0 || patternInput.length > MAX_PATTERN_LENGTH) {
    return mobileError(
      400,
      "invalid_request",
      `pattern must contain between 1 and ${MAX_PATTERN_LENGTH} entries.`,
    );
  }

  const endWeek = addDaysIso(startWeek, (weeksCountRaw - 1) * 7);
  const [settingsRows, participants, peerRows, existingDuties] = await Promise.all([
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.participants.list({
      where: { active: true },
      limit: 2500,
      columns: { groupLabel: true },
    }),
    db.system.hall_bridge_peers.list({ limit: 20 }),
    db.system.hall_bridge_duties.list({
      where: { weekStart: { gte: startWeek, lte: endWeek } },
      limit: 200,
    }),
  ]);

  const settings = settingsRows[0];
  const ownCongName = settings ? settings.congregationName : "Our congregation";
  const ownPeerId = settings ? slugifyPeerId(settings.congregationName) : "partner-cong";
  const groups = buildLocalGroups(participants);
  const congIndex = buildHallCongregations(peerRows, ownPeerId);

  const activePeer = peerRows.find((p) => !p.revokedAt);
  const defaultHallUid = activePeer ? activePeer.hallUid : `hall_${ownPeerId}`;

  const resolvedPattern: (PatternSlot | null)[] = [];
  for (let i = 0; i < patternInput.length; i += 1) {
    const res = resolvePatternEntry(patternInput[i], groups, congIndex, ownPeerId);
    if (!res.ok) {
      return res.error ?? mobileError(400, "invalid_request", "Invalid pattern entry.");
    }
    resolvedPattern.push(res.slot);
  }

  const existingByKey: Record<
    string,
    {
      id: number;
      hallUid: string;
      dutyKey: string;
      holderPeerId: string;
      localGroupLabel: string | null;
      rowVersion: number;
    }
  > = {};
  for (let i = 0; i < existingDuties.length; i += 1) {
    const row = existingDuties[i];
    if (row) existingByKey[`k:${row.dutyKey}`] = row;
  }

  const nowIso = new Date().toISOString();
  let filled = 0;
  const changedByHall: Record<string, string[]> = {};

  for (let w = 0; w < weeksCountRaw; w += 1) {
    const weekStart = addDaysIso(startWeek, w * 7);
    const slot = resolvedPattern[w % resolvedPattern.length] ?? null;
    if (!slot) continue;

    for (let d = 0; d < duties.length; d += 1) {
      const duty = duties[d];
      if (!duty) continue;
      const dutyKey = buildDutyKey(weekStart, duty);
      const mapKey = `k:${dutyKey}`;
      const existing = Object.hasOwn(existingByKey, mapKey) ? existingByKey[mapKey] : undefined;

      // Fill only updates empty slots (matches contract fixture fill=7 out of 8 with 1 pre-filled).
      if (existing) continue;

      await db.system.hall_bridge_duties.create({
        dutyKey,
        hallUid: defaultHallUid,
        weekStart,
        duty,
        holderPeerId: slot.holderPeerId,
        localGroupLabel: slot.localGroupLabel,
        rowVersion: 1,
        updatedAtIso: nowIso,
      });
      filled += 1;
      const hKey = `h:${defaultHallUid}`;
      if (!Object.hasOwn(changedByHall, hKey)) {
        changedByHall[hKey] = [];
      }
      changedByHall[hKey]?.push(dutyKey);
    }
  }

  const hallEntries = Object.entries(changedByHall);
  for (let i = 0; i < hallEntries.length; i += 1) {
    const pair = hallEntries[i];
    if (!pair) continue;
    const hallUid = pair[0].slice(2);
    const dutyKeys = pair[1];
    if (dutyKeys && dutyKeys.length > 0 && activePeer) {
      await hallBridgePushJob.enqueue({ hallUid, dutyKeys });
    }
  }

  const refreshed = await db.system.hall_bridge_duties.list({
    where: { weekStart: { gte: startWeek, lte: endWeek } },
    limit: 200,
  });

  const plan = buildHallDutyPlanResponse({
    canEdit: true,
    ownPeerId,
    ownCongName,
    participantGroupLabel: device.participantGroupLabel,
    from: startWeek,
    thisWeek: mondayOfDate(new Date().toISOString().slice(0, 10)),
    weekCount: weeksCountRaw,
    groups,
    congIndex,
    dutyRows: refreshed,
  });

  return mobileJson(200, {
    ...plan,
    filled,
  });
}

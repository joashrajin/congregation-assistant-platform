import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { hallBridgePushJob } from "../../../../hall-bridge-push";
import {
  buildDutyKey,
  isValidBridgeDate,
  slugifyPeerId,
  type BridgeDutyKind,
} from "../../../../lib/hall-bridge";
import {
  DEFAULT_HALL_DUTY_WEEKS,
  MAX_HALL_DUTY_WEEKS,
  UNASSIGNED_OWN_GROUP_ID,
  buildHallCongregations,
  buildHallDutyPlanResponse,
  buildLocalGroups,
  findCongregationById,
  mondayOfDate,
  type HallCongregationIndex,
  type HallDutyGroup,
} from "../../../../lib/mobile-hall-duties";
import {
  authenticateMobileRequest,
  mobileError,
  mobileJson,
  parseJsonObject,
} from "../../../../lib/mobile-http";

export const access = "anyone";

interface DutyResolution {
  kind: "clear" | "assign";
  holderPeerId: string;
  localGroupLabel: string | null;
}

interface ResolveDutyResult {
  ok: boolean;
  resolution: DutyResolution | null;
  error: RouteResponse | null;
}

interface PlannedDutyMutation {
  weekStart: string;
  duty: BridgeDutyKind;
  dutyKey: string;
  existingId: number | null;
  existingHolderPeerId: string | null;
  existingRowVersion: number;
  existingHallUid: string | null;
  resolution: DutyResolution;
}

function findGroupById(groups: HallDutyGroup[], id: number): HallDutyGroup | null {
  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i];
    if (g && g.id === id) return g;
  }
  return null;
}

function resolveDutyChoice(
  value: unknown,
  groups: HallDutyGroup[],
  congIndex: HallCongregationIndex,
  ownPeerId: string,
  existingHolderPeerId: string | null,
): ResolveDutyResult {
  if (value === null) {
    return {
      ok: true,
      resolution: { kind: "clear", holderPeerId: "", localGroupLabel: null },
      error: null,
    };
  }

  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    if (value === UNASSIGNED_OWN_GROUP_ID) {
      return {
        ok: true,
        resolution: { kind: "assign", holderPeerId: ownPeerId, localGroupLabel: null },
        error: null,
      };
    }
    const group = findGroupById(groups, value);
    if (!group) {
      return {
        ok: false,
        resolution: null,
        error: mobileError(400, "invalid_request", `Unknown group id ${value}.`),
      };
    }
    return {
      ok: true,
      resolution: { kind: "assign", holderPeerId: ownPeerId, localGroupLabel: group.label },
      error: null,
    };
  }

  if (typeof value === "string" && value === "shared") {
    if (existingHolderPeerId && existingHolderPeerId !== ownPeerId) {
      return {
        ok: true,
        resolution: {
          kind: "assign",
          holderPeerId: existingHolderPeerId,
          localGroupLabel: null,
        },
        error: null,
      };
    }
    if (congIndex.items.length === 1) {
      const only = congIndex.items[0];
      if (only) {
        return {
          ok: true,
          resolution: {
            kind: "assign",
            holderPeerId: only.peerId,
            localGroupLabel: null,
          },
          error: null,
        };
      }
    }
    return {
      ok: false,
      resolution: null,
      error: mobileError(
        409,
        "app_update_required",
        "Update the app to pick which congregation has this week.",
      ),
    };
  }

  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const congId = obj.congregationId;
    if (typeof congId === "number" && Number.isInteger(congId) && congId > 0) {
      const cong = findCongregationById(congIndex, congId);
      if (!cong) {
        return {
          ok: false,
          resolution: null,
          error: mobileError(400, "invalid_request", `Unknown congregationId ${congId}.`),
        };
      }
      return {
        ok: true,
        resolution: { kind: "assign", holderPeerId: cong.peerId, localGroupLabel: null },
        error: null,
      };
    }
  }

  return {
    ok: false,
    resolution: null,
    error: mobileError(400, "invalid_request", "Invalid hall duty assignment value."),
  };
}

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateMobileRequest({
    method: "GET",
    routePath: "/clm-mobile/v1/hall-duties",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
    requiredScopes: ["schedule:read", "session:self"],
  });
  const device = auth.device;
  if (!auth.ok || !device) {
    return auth.error ?? mobileError(401, "mobile_auth_failed", "Unauthorized");
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const thisWeek = mondayOfDate(todayIso);

  const fromRaw = (request.query.get("from") ?? "").trim();
  let from = thisWeek;
  if (fromRaw !== "") {
    if (!isValidBridgeDate(fromRaw)) {
      return mobileError(400, "invalid_date", "from must be a YYYY-MM-DD date.");
    }
    from = mondayOfDate(fromRaw);
  }

  const weeksRaw = (request.query.get("weeks") ?? "").trim();
  let weekCount = DEFAULT_HALL_DUTY_WEEKS;
  if (weeksRaw !== "") {
    if (!/^\d+$/.test(weeksRaw)) {
      return mobileError(400, "invalid_weeks", "weeks must be an integer between 1 and 60.");
    }
    const parsedWeeks = Number(weeksRaw);
    if (!Number.isInteger(parsedWeeks) || parsedWeeks < 1 || parsedWeeks > MAX_HALL_DUTY_WEEKS) {
      return mobileError(400, "invalid_weeks", "weeks must be an integer between 1 and 60.");
    }
    weekCount = parsedWeeks;
  }

  const [settingsRows, participantRows, dutyRows, peerRows] = await Promise.all([
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.participants.list({
      where: { active: true },
      limit: 2500,
      columns: { groupLabel: true },
    }),
    db.system.hall_bridge_duties.list({ orderBy: { weekStart: "asc" }, limit: 300 }),
    db.system.hall_bridge_peers.list({ limit: 20 }),
  ]);

  const settings = settingsRows[0];
  const ownCongName = settings ? settings.congregationName : "Our congregation";
  const ownPeerId = settings ? slugifyPeerId(settings.congregationName) : "partner-cong";
  const groups = buildLocalGroups(participantRows);
  const congIndex = buildHallCongregations(peerRows, ownPeerId);

  return mobileJson(
    200,
    buildHallDutyPlanResponse({
      canEdit: device.mode === "admin",
      ownPeerId,
      ownCongName,
      participantGroupLabel: device.participantGroupLabel,
      from,
      thisWeek,
      weekCount,
      groups,
      congIndex,
      dutyRows,
    }),
  );
}

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await authenticateMobileRequest({
    method: "PUT",
    routePath: "/clm-mobile/v1/hall-duties",
    headers: request.headers,
    query: request.query,
    body: request.body,
    db,
    requiredScopes: ["schedule:read", "session:self"],
  });
  const device = auth.device;
  if (!auth.ok || !device) {
    return auth.error ?? mobileError(401, "mobile_auth_failed", "Unauthorized");
  }
  if (device.mode !== "admin") {
    return mobileError(403, "forbidden", "Only an administrator can edit hall cleaning duties.");
  }

  const body = parseJsonObject(request.body);
  if (!body || !Array.isArray(body.weeks)) {
    return mobileError(400, "invalid_request", "weeks array is required.");
  }
  const weeksInput = body.weeks as unknown[];
  if (weeksInput.length === 0 || weeksInput.length > MAX_HALL_DUTY_WEEKS) {
    return mobileError(400, "invalid_request", "weeks must contain 1 to 60 entries.");
  }

  const [settingsRows, participantRows, dutyRows, peerRows] = await Promise.all([
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.participants.list({
      where: { active: true },
      limit: 2500,
      columns: { groupLabel: true },
    }),
    db.system.hall_bridge_duties.list({ orderBy: { weekStart: "asc" }, limit: 300 }),
    db.system.hall_bridge_peers.list({ limit: 20 }),
  ]);

  const settings = settingsRows[0];
  const ownCongName = settings ? settings.congregationName : "Our congregation";
  const ownPeerId = settings ? slugifyPeerId(settings.congregationName) : "partner-cong";
  const groups = buildLocalGroups(participantRows);
  const congIndex = buildHallCongregations(peerRows, ownPeerId);

  let defaultHallUid = `hall_${ownPeerId}`;
  for (let i = 0; i < peerRows.length; i += 1) {
    const p = peerRows[i];
    if (p && !p.revokedAt && p.hallUid.trim() !== "") {
      defaultHallUid = p.hallUid.trim();
      break;
    }
  }
  const firstDuty = dutyRows[0];
  if (defaultHallUid === `hall_${ownPeerId}` && firstDuty && firstDuty.hallUid.trim() !== "") {
    defaultHallUid = firstDuty.hallUid.trim();
  }

  const existingByKey: Record<
    string,
    { id: number; hallUid: string; holderPeerId: string; rowVersion: number }
  > = {};
  for (let i = 0; i < dutyRows.length; i += 1) {
    const r = dutyRows[i];
    if (r) {
      existingByKey[`d:${r.dutyKey}`] = {
        id: r.id,
        hallUid: r.hallUid,
        holderPeerId: r.holderPeerId,
        rowVersion: r.rowVersion,
      };
    }
  }

  // Validate every entry before writing so 400/409 errors never partially mutate state.
  const planned: PlannedDutyMutation[] = [];
  for (let i = 0; i < weeksInput.length; i += 1) {
    const rawWeek = weeksInput[i];
    if (typeof rawWeek !== "object" || rawWeek === null || Array.isArray(rawWeek)) {
      return mobileError(400, "invalid_request", "Each week entry must be an object.");
    }
    const wObj = rawWeek as Record<string, unknown>;
    const weekStart: string = typeof wObj.weekStart === "string" ? wObj.weekStart.trim() : "";
    if (!isValidBridgeDate(weekStart) || mondayOfDate(weekStart) !== weekStart) {
      return mobileError(400, "invalid_date", "weekStart must be an ISO Monday (YYYY-MM-DD).");
    }

    const duties: BridgeDutyKind[] = ["cleaning", "gardening"];
    for (let d = 0; d < duties.length; d += 1) {
      const duty = duties[d];
      if (!duty) continue;
      if (!Object.hasOwn(wObj, duty)) {
        return mobileError(400, "invalid_request", `Missing ${duty} choice for ${weekStart}.`);
      }
      const dutyKey = buildDutyKey(weekStart, duty);
      const mapKey = `d:${dutyKey}`;
      const existing = Object.hasOwn(existingByKey, mapKey) ? existingByKey[mapKey] : undefined;
      const resolved = resolveDutyChoice(
        wObj[duty],
        groups,
        congIndex,
        ownPeerId,
        existing ? existing.holderPeerId : null,
      );
      const resolution = resolved.resolution;
      if (!resolved.ok || !resolution) {
        return resolved.error ?? mobileError(400, "invalid_request", "Invalid hall duty assignment value.");
      }
      planned.push({
        weekStart,
        duty,
        dutyKey,
        existingId: existing ? existing.id : null,
        existingHolderPeerId: existing ? existing.holderPeerId : null,
        existingRowVersion: existing ? existing.rowVersion : 0,
        existingHallUid: existing ? existing.hallUid : null,
        resolution,
      });
    }
  }

  const nowIso = new Date().toISOString();
  const toPush: { hallUid: string; dutyKey: string }[] = [];

  for (let i = 0; i < planned.length; i += 1) {
    const item = planned[i];
    if (!item) continue;
    const resolution = item.resolution;
    if (resolution.kind === "clear") {
      if (item.existingId !== null) {
        await db.system.hall_bridge_duties.purge(item.existingId);
      }
      continue;
    }

    if (item.existingId !== null) {
      const holderChanged = item.existingHolderPeerId !== resolution.holderPeerId;
      if (holderChanged) {
        await db.system.hall_bridge_duties.update(item.existingId, {
          holderPeerId: resolution.holderPeerId,
          localGroupLabel: resolution.localGroupLabel,
          rowVersion: item.existingRowVersion + 1,
          updatedAtIso: nowIso,
        });
        toPush.push({
          hallUid: item.existingHallUid ?? defaultHallUid,
          dutyKey: item.dutyKey,
        });
      } else {
        await db.system.hall_bridge_duties.update(item.existingId, {
          localGroupLabel: resolution.localGroupLabel,
        });
      }
    } else {
      await db.system.hall_bridge_duties.create({
        dutyKey: item.dutyKey,
        hallUid: defaultHallUid,
        weekStart: item.weekStart,
        duty: item.duty,
        holderPeerId: resolution.holderPeerId,
        localGroupLabel: resolution.localGroupLabel,
        rowVersion: 1,
        updatedAtIso: nowIso,
      });
      toPush.push({
        hallUid: defaultHallUid,
        dutyKey: item.dutyKey,
      });
    }
  }

  for (let i = 0; i < toPush.length; i += 1) {
    const pushItem = toPush[i];
    if (!pushItem) continue;
    try {
      await hallBridgePushJob.enqueue(
        { hallUid: pushItem.hallUid, dutyKey: pushItem.dutyKey },
        { key: `duty:${pushItem.dutyKey}` },
      );
    } catch {
      // Periodic sync cron remains the fallback if enqueue fails.
    }
  }

  const refreshedDuties = await db.system.hall_bridge_duties.list({
    orderBy: { weekStart: "asc" },
    limit: 300,
  });
  const thisWeek = mondayOfDate(new Date().toISOString().slice(0, 10));

  return mobileJson(
    200,
    buildHallDutyPlanResponse({
      canEdit: true,
      ownPeerId,
      ownCongName,
      participantGroupLabel: device.participantGroupLabel,
      from: thisWeek,
      thisWeek,
      weekCount: DEFAULT_HALL_DUTY_WEEKS,
      groups,
      congIndex,
      dutyRows: refreshedDuties,
    }),
  );
}

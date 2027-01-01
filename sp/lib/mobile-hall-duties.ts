import { isValidBridgeDate } from "./hall-bridge";

export const UNASSIGNED_OWN_GROUP_ID = 9999;
export const MAX_HALL_DUTY_WEEKS = 60;
export const DEFAULT_HALL_DUTY_WEEKS = 26;
export const MAX_HALL_CONGREGATIONS = 4;
const MAX_LABEL_CHARS = 120;

export interface HallDutyGroup {
  id: number;
  label: string;
}

export interface HallCongregationEntry {
  id: number;
  name: string;
  peerId: string;
}

export interface HallCongregationIndex {
  items: HallCongregationEntry[];
  byPeerId: Record<string, HallCongregationEntry>;
  byId: Record<string, HallCongregationEntry>;
}

export interface HallDutyAssigneePayload {
  groupId: number | null;
  shared: boolean;
  label: string;
  congregationId: number | null;
}

export interface HallDutyWeekPayload {
  weekStart: string;
  cleaning: HallDutyAssigneePayload | null;
  gardening: HallDutyAssigneePayload | null;
}

export interface HallDutyPlanPayload {
  canEdit: boolean;
  ownGroupId: number | null;
  from: string;
  thisWeek: string;
  weeks: HallDutyWeekPayload[];
  groups: HallDutyGroup[];
  congregations: { id: number; name: string }[];
  sharedCongregation: string;
}

export interface HallDutyRowLike {
  weekStart: string;
  duty: "cleaning" | "gardening";
  holderPeerId: string;
  localGroupLabel: string | null;
}

export interface HallPeerRowLike {
  peerId: string;
  displayName: string;
  revokedAt: string | null;
}

function parseIsoDateUtcMs(isoDate: string): number {
  const parts = isoDate.split("-");
  const y = Number(parts[0] ?? "1970");
  const m = Number(parts[1] ?? "1");
  const d = Number(parts[2] ?? "1");
  return Date.UTC(y, m - 1, d);
}

function formatIsoDateUtc(ms: number): string {
  const dt = new Date(ms);
  const y = String(dt.getUTCFullYear()).padStart(4, "0");
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function mondayOfDate(isoDate: string): string {
  if (!isValidBridgeDate(isoDate)) {
    return isoDate;
  }
  const ms = parseIsoDateUtcMs(isoDate);
  const day = new Date(ms).getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  return formatIsoDateUtc(ms + diff * 86400000);
}

export function addDaysIso(isoDate: string, days: number): string {
  const ms = parseIsoDateUtcMs(isoDate);
  return formatIsoDateUtc(ms + days * 86400000);
}

export function buildLocalGroups(rows: { groupLabel: string | null }[]): HallDutyGroup[] {
  const seenLower: Record<string, true> = {};
  const labels: string[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || !row.groupLabel) continue;
    const trimmed = row.groupLabel.trim().slice(0, MAX_LABEL_CHARS);
    if (trimmed === "") continue;
    const key = `g:${trimmed.toLowerCase()}`;
    if (!Object.hasOwn(seenLower, key)) {
      seenLower[key] = true;
      labels.push(trimmed);
    }
  }
  labels.sort((a: string, b: string): number => {
    const al = a.toLowerCase();
    const bl = b.toLowerCase();
    if (al < bl) return -1;
    if (al > bl) return 1;
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  });
  const out: HallDutyGroup[] = [];
  for (let i = 0; i < labels.length; i += 1) {
    const label = labels[i];
    if (label !== undefined) {
      out.push({ id: i + 1, label });
    }
  }
  return out;
}

export function buildHallCongregations(
  peerRows: HallPeerRowLike[],
  ownPeerId: string,
): HallCongregationIndex {
  const eligible: HallPeerRowLike[] = [];
  for (let i = 0; i < peerRows.length; i += 1) {
    const peer = peerRows[i];
    if (!peer || peer.revokedAt) continue;
    const peerId = peer.peerId.trim();
    if (peerId === "" || peerId === ownPeerId) continue;
    eligible.push(peer);
  }
  eligible.sort((a: HallPeerRowLike, b: HallPeerRowLike): number => {
    if (a.peerId < b.peerId) return -1;
    if (a.peerId > b.peerId) return 1;
    return 0;
  });

  const seenNames: Record<string, true> = {};
  const items: HallCongregationEntry[] = [];
  const byPeerId: Record<string, HallCongregationEntry> = {};
  const byId: Record<string, HallCongregationEntry> = {};

  for (let i = 0; i < eligible.length; i += 1) {
    if (items.length >= MAX_HALL_CONGREGATIONS) break;
    const peer = eligible[i];
    if (!peer) continue;
    const name = (peer.displayName.trim() !== "" ? peer.displayName.trim() : peer.peerId).slice(
      0,
      MAX_LABEL_CHARS,
    );
    const nameKey = `n:${name.toLowerCase()}`;
    if (Object.hasOwn(seenNames, nameKey)) continue;
    seenNames[nameKey] = true;
    const entry: HallCongregationEntry = {
      id: items.length + 1,
      name,
      peerId: peer.peerId.trim(),
    };
    items.push(entry);
    byPeerId[`p:${entry.peerId}`] = entry;
    byId[`c:${entry.id}`] = entry;
  }

  return { items, byPeerId, byId };
}

export function findCongregationByPeerId(
  index: HallCongregationIndex,
  peerId: string,
): HallCongregationEntry | null {
  const key = `p:${peerId.trim()}`;
  if (!Object.hasOwn(index.byPeerId, key)) {
    return null;
  }
  return index.byPeerId[key] ?? null;
}

export function findCongregationById(
  index: HallCongregationIndex,
  id: number,
): HallCongregationEntry | null {
  const key = `c:${id}`;
  if (!Object.hasOwn(index.byId, key)) {
    return null;
  }
  return index.byId[key] ?? null;
}

export function legacySharedLabel(congregations: { id: number; name: string }[]): string {
  if (congregations.length === 1) {
    const first = congregations[0];
    return first && first.name.trim() !== "" ? first.name.trim() : "Other congregation";
  }
  if (congregations.length > 1) {
    return "Another congregation (update the app)";
  }
  return "Other congregation";
}

function findGroupByLabel(groups: HallDutyGroup[], label: string): HallDutyGroup | null {
  const target = label.trim().toLowerCase();
  if (target === "") return null;
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i];
    if (group && group.label.trim().toLowerCase() === target) {
      return group;
    }
  }
  return null;
}

export function buildHallDutyPlanResponse(params: {
  canEdit: boolean;
  ownPeerId: string;
  ownCongName: string;
  participantGroupLabel: string | null;
  from: string;
  thisWeek: string;
  weekCount: number;
  groups: HallDutyGroup[];
  congIndex: HallCongregationIndex;
  dutyRows: HallDutyRowLike[];
}): HallDutyPlanPayload {
  const normalizedFrom = mondayOfDate(params.from);
  const normalizedThisWeek = mondayOfDate(params.thisWeek);
  const clampedWeeks =
    params.weekCount < 1
      ? 1
      : params.weekCount > MAX_HALL_DUTY_WEEKS
        ? MAX_HALL_DUTY_WEEKS
        : Math.floor(params.weekCount);

  const byWeek: Record<
    string,
    { cleaning: HallDutyAssigneePayload | null; gardening: HallDutyAssigneePayload | null }
  > = {};

  for (let i = 0; i < params.dutyRows.length; i += 1) {
    const row = params.dutyRows[i];
    if (!row) continue;
    const weekStart = mondayOfDate(row.weekStart);
    const weekKey = `w:${weekStart}`;
    const existingBucket = Object.hasOwn(byWeek, weekKey) ? byWeek[weekKey] : undefined;
    const bucket: {
      cleaning: HallDutyAssigneePayload | null;
      gardening: HallDutyAssigneePayload | null;
    } = existingBucket ? existingBucket : { cleaning: null, gardening: null };
    if (!existingBucket) {
      byWeek[weekKey] = bucket;
    }

    let resolvedAssignee: HallDutyAssigneePayload | null = null;
    if (row.holderPeerId === params.ownPeerId) {
      const rawLocal = (row.localGroupLabel ?? "").trim();
      const matchedGroup = rawLocal !== "" ? findGroupByLabel(params.groups, rawLocal) : null;
      if (matchedGroup) {
        resolvedAssignee = {
          groupId: matchedGroup.id,
          shared: false,
          label: matchedGroup.label,
          congregationId: null,
        };
      } else if (rawLocal !== "") {
        resolvedAssignee = {
          groupId: UNASSIGNED_OWN_GROUP_ID,
          shared: false,
          label: rawLocal.slice(0, MAX_LABEL_CHARS),
          congregationId: null,
        };
      } else {
        const fallbackLabel = `${params.ownCongName.trim() !== "" ? params.ownCongName.trim() : "Our congregation"} (unassigned)`;
        resolvedAssignee = {
          groupId: UNASSIGNED_OWN_GROUP_ID,
          shared: false,
          label: fallbackLabel.slice(0, MAX_LABEL_CHARS),
          congregationId: null,
        };
      }
    } else {
      const cong = findCongregationByPeerId(params.congIndex, row.holderPeerId);
      const label = (cong ? cong.name : row.holderPeerId).slice(0, MAX_LABEL_CHARS);
      resolvedAssignee = {
        groupId: null,
        shared: true,
        label,
        congregationId: cong ? cong.id : null,
      };
    }

    if (row.duty === "cleaning") {
      bucket.cleaning = resolvedAssignee;
    } else {
      bucket.gardening = resolvedAssignee;
    }
  }

  const weeks: HallDutyWeekPayload[] = [];
  for (let i = 0; i < clampedWeeks; i += 1) {
    const ws = addDaysIso(normalizedFrom, i * 7);
    const weekKey = `w:${ws}`;
    const bucket = Object.hasOwn(byWeek, weekKey) ? byWeek[weekKey] : undefined;
    weeks.push({
      weekStart: ws,
      cleaning: bucket ? bucket.cleaning : null,
      gardening: bucket ? bucket.gardening : null,
    });
  }

  const ownGroup =
    params.participantGroupLabel && params.participantGroupLabel.trim() !== ""
      ? findGroupByLabel(params.groups, params.participantGroupLabel)
      : null;

  const congregations: { id: number; name: string }[] = [];
  for (let i = 0; i < params.congIndex.items.length; i += 1) {
    const c = params.congIndex.items[i];
    if (c) {
      congregations.push({ id: c.id, name: c.name });
    }
  }

  return {
    canEdit: params.canEdit,
    ownGroupId: ownGroup ? ownGroup.id : null,
    from: normalizedFrom,
    thisWeek: normalizedThisWeek,
    weeks,
    groups: params.groups,
    congregations,
    sharedCongregation: legacySharedLabel(congregations),
  };
}

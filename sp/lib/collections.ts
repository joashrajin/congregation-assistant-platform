export type IdIndex<T> = Record<string, T>;
export type GroupedRecords<T> = Record<string, T[]>;
export type IdMembershipMap = Record<string, true>;

export interface IdRecord {
  id: number | string;
}

export interface WeekKeyedRecord {
  weekId: number | string;
}

export interface IndexedParticipant {
  id: number;
  participantUid: string;
  displayName: string;
}

export interface IndexedMeetingPart {
  id: number;
  partUid: string;
  weekId: number;
  section: string;
  partNumber: number;
  title: string;
  duration: number | null;
  partType: string;
  requiresAssistant: boolean;
  assignedParticipantId: number | null;
  assistantParticipantId: number | null;
}

export function indexById(items: readonly IdRecord[]): IdIndex<IdRecord> {
  const out: IdIndex<IdRecord> = {};
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item) {
      out[String(item.id)] = item;
    }
  }
  return out;
}

export function groupByKey(
  items: readonly unknown[],
  getKey: (item: unknown) => number | string,
): GroupedRecords<unknown> {
  const out: GroupedRecords<unknown> = {};
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item === undefined || item === null) continue;
    const key = String(getKey(item));
    if (!out[key]) {
      const bucket: unknown[] = [];
      out[key] = bucket;
    }
    out[key].push(item);
  }
  return out;
}

export function groupByWeekId(
  items: readonly WeekKeyedRecord[],
): GroupedRecords<WeekKeyedRecord> {
  const out: GroupedRecords<WeekKeyedRecord> = {};
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item) continue;
    const key = String(item.weekId);
    if (!out[key]) {
      const bucket: WeekKeyedRecord[] = [];
      out[key] = bucket;
    }
    out[key].push(item);
  }
  return out;
}

export function toIdMap(ids: readonly (number | string)[]): IdMembershipMap {
  const out: IdMembershipMap = {};
  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i];
    if (id !== undefined) {
      out[String(id)] = true;
    }
  }
  return out;
}

export function hasId(map: IdMembershipMap, id: number | string): boolean {
  return map[String(id)] === true;
}

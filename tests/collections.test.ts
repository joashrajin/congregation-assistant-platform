import { describe, expect, it } from "vitest";
import {
  groupByKey,
  groupByWeekId,
  hasId,
  indexById,
  toIdMap,
  type GroupedRecords,
  type IdIndex,
  type IdMembershipMap,
} from "../sp/lib/collections";
import { isValidIsoDate, roleLabelForRole } from "../sp/lib/mobile-auth";

describe("PHP-8-safe collections helpers", () => {
  it("indexes items by numeric and string IDs and handles empty inputs and duplicate keys", () => {
    expect(indexById([])).toEqual({});

    const people = [
      { id: 1, name: "Alice" },
      { id: 2, name: "Bob" },
      { id: "ext-3", name: "Charlie" },
    ];
    const byId = indexById(people) as IdIndex<(typeof people)[number]>;
    expect(byId[String(1)]).toEqual({ id: 1, name: "Alice" });
    expect(byId["2"]).toEqual({ id: 2, name: "Bob" });
    expect(byId["ext-3"]).toEqual({ id: "ext-3", name: "Charlie" });
    expect(byId[String(999)]).toBeUndefined();

    const withDuplicates = [
      { id: 10, name: "First" },
      { id: 10, name: "Second" },
    ];
    const dupIndex = indexById(withDuplicates) as IdIndex<(typeof withDuplicates)[number]>;
    expect(dupIndex["10"]).toEqual({ id: 10, name: "Second" });
  });

  it("groups items with groupByKey and groupByWeekId preserving order and handling empty and duplicate keys", () => {
    expect(groupByKey([], (p) => String(p))).toEqual({});
    expect(groupByWeekId([])).toEqual({});

    const parts = [
      { id: 1, weekId: 100, section: "treasures", partNumber: 1 },
      { id: 2, weekId: 200, section: "ministry", partNumber: 1 },
      { id: 3, weekId: 100, section: "ministry", partNumber: 2 },
      { id: 4, weekId: 100, section: "living", partNumber: 3 },
      { id: 5, weekId: 200, section: "treasures", partNumber: 2 },
    ];

    const byWeek = groupByWeekId(parts) as GroupedRecords<(typeof parts)[number]>;
    expect((byWeek["100"] ?? []).map((p) => p.id)).toEqual([1, 3, 4]);
    expect((byWeek["200"] ?? []).map((p) => p.id)).toEqual([2, 5]);
    expect(byWeek["300"] ?? []).toEqual([]);

    const bySection = groupByKey(
      parts,
      (p) => (p as (typeof parts)[number]).section,
    ) as GroupedRecords<(typeof parts)[number]>;
    expect((bySection["treasures"] ?? []).map((p) => p.id)).toEqual([1, 5]);
    expect((bySection["ministry"] ?? []).map((p) => p.id)).toEqual([2, 3]);
    expect((bySection["living"] ?? []).map((p) => p.id)).toEqual([4]);
  });

  it("supports Record<string, true> membership maps with empty inputs and duplicate IDs", () => {
    const emptyMap = toIdMap([]);
    expect(emptyMap).toEqual({});
    expect(hasId(emptyMap, 1)).toBe(false);
    expect(hasId(emptyMap, "toString")).toBe(false);

    const map = toIdMap([4, 7, 4, "9", "9"]);
    expect(hasId(map, 4)).toBe(true);
    expect(hasId(map, "4")).toBe(true);
    expect(hasId(map, 7)).toBe(true);
    expect(hasId(map, 9)).toBe(true);
    expect(hasId(map, 8)).toBe(false);
  });
});

describe("handler output equivalence regression tests", () => {
  interface MockWeek {
    id: number;
    weekUid: string;
    meetingDate: string;
    cancelled: boolean;
    circuitVisit: boolean;
    rescheduled: boolean;
    archived: boolean;
  }

  interface MockPart {
    id: number;
    partUid: string;
    weekId: number;
    section: string;
    partNumber: number;
    title: string;
    partType: string;
    requiresAssistant: boolean;
    assignedParticipantId: number | null;
    assistantParticipantId: number | null;
  }

  interface MockParticipant {
    id: number;
    participantUid: string;
    displayName: string;
  }

  const weeks: MockWeek[] = [
    {
      id: 1,
      weekUid: "w-1",
      meetingDate: "2026-05-20",
      cancelled: false,
      circuitVisit: false,
      rescheduled: false,
      archived: false,
    },
    {
      id: 2,
      weekUid: "w-2",
      meetingDate: "2026-05-28",
      cancelled: false,
      circuitVisit: false,
      rescheduled: false,
      archived: false,
    },
    {
      id: 3,
      weekUid: "w-3",
      meetingDate: "2026-06-01",
      cancelled: true,
      circuitVisit: false,
      rescheduled: false,
      archived: false,
    },
    {
      id: 4,
      weekUid: "w-4",
      meetingDate: "2026-06-04",
      cancelled: false,
      circuitVisit: true,
      rescheduled: false,
      archived: false,
    },
    {
      id: 5,
      weekUid: "w-5",
      meetingDate: "invalid-date",
      cancelled: false,
      circuitVisit: false,
      rescheduled: false,
      archived: false,
    },
  ];

  const participants: MockParticipant[] = [
    { id: 10, participantUid: "u-10", displayName: "Alice" },
    { id: 20, participantUid: "u-20", displayName: "Bob" },
    { id: 30, participantUid: "u-30", displayName: "Charlie" },
    { id: 40, participantUid: "u-40", displayName: "Dana" },
  ];

  const parts: MockPart[] = [
    {
      id: 101,
      partUid: "p-101",
      weekId: 2,
      section: "treasures",
      partNumber: 1,
      title: "Opening",
      partType: "chairman",
      requiresAssistant: false,
      assignedParticipantId: 10,
      assistantParticipantId: null,
    },
    {
      id: 102,
      partUid: "p-102",
      weekId: 2,
      section: "ministry",
      partNumber: 2,
      title: "Initial Call",
      partType: "student",
      requiresAssistant: true,
      assignedParticipantId: 20,
      assistantParticipantId: 30,
    },
    {
      id: 103,
      partUid: "p-103",
      weekId: 3,
      section: "treasures",
      partNumber: 1,
      title: "Cancelled Week Part",
      partType: "talk",
      requiresAssistant: false,
      assignedParticipantId: 40,
      assistantParticipantId: null,
    },
    {
      id: 104,
      partUid: "p-104",
      weekId: 4,
      section: "treasures",
      partNumber: 1,
      title: "Chairman",
      partType: "chairman",
      requiresAssistant: false,
      assignedParticipantId: 10,
      assistantParticipantId: null,
    },
    {
      id: 105,
      partUid: "p-105",
      weekId: 4,
      section: "ministry",
      partNumber: 2,
      title: "Return Visit",
      partType: "student",
      requiresAssistant: true,
      assignedParticipantId: 20,
      assistantParticipantId: 999,
    },
  ];

  it("matches baseline schedule and assignments payloads identically", () => {
    const fromDate = "2026-05-25";
    const toDate = "2026-06-30";

    const baselineSchedule = () => {
      const lookupParticipant = (participantId: number) => {
        for (let i = 0; i < participants.length; i += 1) {
          const p = participants[i];
          if (p && p.id === participantId) {
            return { uid: p.participantUid, name: p.displayName };
          }
        }
        return null;
      };
      const out: unknown[] = [];
      for (let i = 0; i < weeks.length; i += 1) {
        const week = weeks[i];
        if (!week || week.meetingDate < fromDate || week.meetingDate > toDate) continue;
        const partsOut: unknown[] = [];
        for (let j = 0; j < parts.length; j += 1) {
          const part = parts[j];
          if (!part || part.weekId !== week.id) continue;
          const primary =
            part.assignedParticipantId !== null
              ? lookupParticipant(part.assignedParticipantId)
              : null;
          const assistant =
            part.assistantParticipantId !== null
              ? lookupParticipant(part.assistantParticipantId)
              : null;
          partsOut.push({
            id: part.partUid,
            primary: primary ? { participantId: primary.uid, displayName: primary.name } : null,
            assistant: assistant
              ? { participantId: assistant.uid, displayName: assistant.name }
              : null,
          });
        }
        out.push({ id: week.weekUid, parts: partsOut });
      }
      return out;
    };

    const indexedSchedule = () => {
      const participantsById = indexById(participants) as IdIndex<MockParticipant>;
      const partsByWeekId = groupByWeekId(parts) as GroupedRecords<MockPart>;
      const emptyParts: MockPart[] = [];
      const out: unknown[] = [];
      for (let i = 0; i < weeks.length; i += 1) {
        const week = weeks[i];
        if (!week || week.meetingDate < fromDate || week.meetingDate > toDate) continue;
        const partsOut: unknown[] = [];
        const weekParts = partsByWeekId[String(week.id)] ?? emptyParts;
        for (let j = 0; j < weekParts.length; j += 1) {
          const part = weekParts[j];
          if (!part) continue;
          const primary =
            part.assignedParticipantId !== null
              ? (participantsById[String(part.assignedParticipantId)] ?? null)
              : null;
          const assistant =
            part.assistantParticipantId !== null
              ? (participantsById[String(part.assistantParticipantId)] ?? null)
              : null;
          partsOut.push({
            id: part.partUid,
            primary: primary
              ? { participantId: primary.participantUid, displayName: primary.displayName }
              : null,
            assistant: assistant
              ? { participantId: assistant.participantUid, displayName: assistant.displayName }
              : null,
          });
        }
        out.push({ id: week.weekUid, parts: partsOut });
      }
      return out;
    };

    expect(indexedSchedule()).toEqual(baselineSchedule());

    const participantRowId = 20;
    const baselineAssignments = () => {
      const out: unknown[] = [];
      for (let i = 0; i < weeks.length; i += 1) {
        const week = weeks[i];
        if (!week || week.meetingDate < fromDate || week.meetingDate > toDate) continue;
        for (let j = 0; j < parts.length; j += 1) {
          const part = parts[j];
          if (!part || part.weekId !== week.id) continue;
          if (part.assignedParticipantId === participantRowId) {
            const role = part.partType === "chairman" ? "chairman" : "assignee";
            out.push({ weekId: week.weekUid, partId: part.partUid, roleLabel: roleLabelForRole(role) });
          }
          if (part.assistantParticipantId === participantRowId) {
            out.push({ weekId: week.weekUid, partId: part.partUid, roleLabel: roleLabelForRole("assistant") });
          }
        }
      }
      return out;
    };

    const indexedAssignments = () => {
      const partsByWeekId = groupByWeekId(parts) as GroupedRecords<MockPart>;
      const emptyParts: MockPart[] = [];
      const out: unknown[] = [];
      for (let i = 0; i < weeks.length; i += 1) {
        const week = weeks[i];
        if (!week || week.meetingDate < fromDate || week.meetingDate > toDate) continue;
        const weekParts = partsByWeekId[String(week.id)] ?? emptyParts;
        for (let j = 0; j < weekParts.length; j += 1) {
          const part = weekParts[j];
          if (!part) continue;
          if (part.assignedParticipantId === participantRowId) {
            const role = part.partType === "chairman" ? "chairman" : "assignee";
            out.push({ weekId: week.weekUid, partId: part.partUid, roleLabel: roleLabelForRole(role) });
          }
          if (part.assistantParticipantId === participantRowId) {
            out.push({ weekId: week.weekUid, partId: part.partUid, roleLabel: roleLabelForRole("assistant") });
          }
        }
      }
      return out;
    };

    expect(indexedAssignments()).toEqual(baselineAssignments());
  });

  it("matches baseline candidates lookback window and conflict sets identically", () => {
    const targetWeek = weeks[3]!;
    const targetPart = parts[4]!;

    for (const roleParam of ["assignee", "assistant"] as const) {
      for (const includeSameWeekConflicts of [false, true]) {
        const baselineCandidates = () => {
          const targetMs = Date.parse(`${targetWeek.meetingDate}T00:00:00.000Z`);
          const prevWindowStartMs = targetMs - 10 * 24 * 60 * 60 * 1000;
          const prevWeekIds: number[] = [];
          for (let i = 0; i < weeks.length; i += 1) {
            const w = weeks[i];
            if (!w || w.id === targetWeek.id || w.cancelled) continue;
            const ms = Date.parse(`${w.meetingDate}T00:00:00.000Z`);
            if (Number.isFinite(ms) && ms >= prevWindowStartMs && ms < targetMs) {
              prevWeekIds.push(w.id);
            }
          }
          const workedPrevIds: number[] = [];
          const sameWeekConflictIds: number[] = [];
          const editingAssistant = roleParam === "assistant";
          for (let i = 0; i < parts.length; i += 1) {
            const p = parts[i];
            if (!p) continue;
            if (prevWeekIds.includes(p.weekId)) {
              if (p.assignedParticipantId !== null && !workedPrevIds.includes(p.assignedParticipantId)) {
                workedPrevIds.push(p.assignedParticipantId);
              }
              if (p.assistantParticipantId !== null && !workedPrevIds.includes(p.assistantParticipantId)) {
                workedPrevIds.push(p.assistantParticipantId);
              }
            }
            if (p.weekId === targetWeek.id) {
              const skipPrimary = p.id === targetPart.id && !editingAssistant;
              const skipAssistant = p.id === targetPart.id && editingAssistant;
              if (!skipPrimary && p.assignedParticipantId !== null && !sameWeekConflictIds.includes(p.assignedParticipantId)) {
                sameWeekConflictIds.push(p.assignedParticipantId);
              }
              if (!skipAssistant && p.assistantParticipantId !== null && !sameWeekConflictIds.includes(p.assistantParticipantId)) {
                sameWeekConflictIds.push(p.assistantParticipantId);
              }
            }
          }
          const out: unknown[] = [];
          for (let i = 0; i < participants.length; i += 1) {
            const person = participants[i];
            if (!person) continue;
            const hasConflict = sameWeekConflictIds.includes(person.id);
            if (hasConflict && !includeSameWeekConflicts) continue;
            out.push({
              id: person.participantUid,
              workedPreviousWeek: workedPrevIds.includes(person.id),
              sameWeekConflict: hasConflict,
            });
          }
          return out;
        };

        const indexedCandidates = () => {
          const targetDate = targetWeek.meetingDate;
          const targetMs = isValidIsoDate(targetDate)
            ? Date.parse(`${targetDate}T00:00:00.000Z`)
            : NaN;
          const prevWindowStartDate = Number.isFinite(targetMs)
            ? new Date(targetMs - 10 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
            : "";

          const prevWeekIds: IdMembershipMap = {};
          if (prevWindowStartDate !== "") {
            for (let i = 0; i < weeks.length; i += 1) {
              const w = weeks[i];
              if (!w || w.id === targetWeek.id || w.cancelled) continue;
              if (
                w.meetingDate >= prevWindowStartDate &&
                w.meetingDate < targetDate &&
                isValidIsoDate(w.meetingDate)
              ) {
                prevWeekIds[String(w.id)] = true;
              }
            }
          }

          const workedPrevIds: IdMembershipMap = {};
          const sameWeekConflictIds: IdMembershipMap = {};
          const editingAssistant = roleParam === "assistant";
          for (let i = 0; i < parts.length; i += 1) {
            const p = parts[i];
            if (!p) continue;
            if (hasId(prevWeekIds, p.weekId)) {
              if (p.assignedParticipantId !== null) {
                workedPrevIds[String(p.assignedParticipantId)] = true;
              }
              if (p.assistantParticipantId !== null) {
                workedPrevIds[String(p.assistantParticipantId)] = true;
              }
            }
            if (p.weekId === targetWeek.id) {
              const skipPrimary = p.id === targetPart.id && !editingAssistant;
              const skipAssistant = p.id === targetPart.id && editingAssistant;
              if (!skipPrimary && p.assignedParticipantId !== null) {
                sameWeekConflictIds[String(p.assignedParticipantId)] = true;
              }
              if (!skipAssistant && p.assistantParticipantId !== null) {
                sameWeekConflictIds[String(p.assistantParticipantId)] = true;
              }
            }
          }

          const out: unknown[] = [];
          for (let i = 0; i < participants.length; i += 1) {
            const person = participants[i];
            if (!person) continue;
            const hasConflict = hasId(sameWeekConflictIds, person.id);
            if (hasConflict && !includeSameWeekConflicts) continue;
            out.push({
              id: person.participantUid,
              workedPreviousWeek: hasId(workedPrevIds, person.id),
              sameWeekConflict: hasConflict,
            });
          }
          return out;
        };

        expect(indexedCandidates()).toEqual(baselineCandidates());
      }
    }
  });

  it("preserves exact fallback labels for devices and workspace pages", () => {
    const byId = indexById(participants) as IdIndex<MockParticipant>;

    // Mobile devices route fallback: null
    expect(byId[String(10)]?.displayName ?? null).toBe("Alice");
    expect(byId[String(999)]?.displayName ?? null).toBeNull();

    // Workspace schedule fallback: "Assigned"
    const scheduleLookup = (id: number) => byId[String(id)]?.displayName ?? "Assigned";
    expect(scheduleLookup(20)).toBe("Bob");
    expect(scheduleLookup(999)).toBe("Assigned");

    // Workspace devices fallback: `Participant #${id}`
    const devicesLookup = (id: number) => byId[String(id)]?.displayName ?? `Participant #${id}`;
    expect(devicesLookup(30)).toBe("Charlie");
    expect(devicesLookup(999)).toBe("Participant #999");
  });
});

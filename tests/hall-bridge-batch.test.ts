import type { SystemDb } from "spacepress/server";
import { describe, expect, it } from "vitest";
import { applyBridgeBatch } from "../sp/lib/hall-bridge-batch";
import { applyBridgeBatchToDb } from "../sp/lib/hall-bridge-client";

type Row = Record<string, unknown> & { id: number };

interface ListOpts {
  where?: Record<string, unknown>;
  limit?: number;
}

function createInMemoryBatchDb(seed?: {
  hall_bridge_duties?: Row[];
  hall_bridge_cards?: Row[];
  hall_bridge_assignments?: Row[];
}) {
  const tables: Record<string, Row[]> = {
    hall_bridge_duties: [...(seed?.hall_bridge_duties ?? [])].map((r) => ({ ...r })),
    hall_bridge_cards: [...(seed?.hall_bridge_cards ?? [])].map((r) => ({ ...r })),
    hall_bridge_assignments: [...(seed?.hall_bridge_assignments ?? [])].map((r) => ({ ...r })),
  };
  let nextId = 100;

  function makeTable(name: string) {
    return {
      list: async (opts?: ListOpts) => {
        const where = opts?.where;
        let rows = (tables[name] ?? []).filter((row) => {
          if (!where) return true;
          for (const [key, expected] of Object.entries(where)) {
            if (row[key] !== expected) return false;
          }
          return true;
        });
        if (opts?.limit !== undefined) {
          rows = rows.slice(0, opts.limit);
        }
        return rows.map((row) => ({ ...row }));
      },
      create: async (data: Record<string, unknown>) => {
        const row: Row = { id: ++nextId, ...data };
        tables[name]?.push(row);
        return { ...row };
      },
      update: async (id: number, patch: Record<string, unknown>) => {
        const list = tables[name] ?? [];
        const idx = list.findIndex((row) => row.id === id);
        if (idx === -1) {
          throw new Error(`Row ${id} not found in ${name}`);
        }
        const next: Row = { ...list[idx], ...patch, id };
        list[idx] = next;
        return { ...next };
      },
    };
  }

  const systemDb = {
    hall_bridge_duties: makeTable("hall_bridge_duties"),
    hall_bridge_cards: makeTable("hall_bridge_cards"),
    hall_bridge_assignments: makeTable("hall_bridge_assignments"),
  } as unknown as SystemDb;

  return { systemDb, tables };
}

describe("sp/lib/hall-bridge-batch", () => {
  it("creates valid duties, cards, and assignments with defaults, truncation, and PII-free checklists", async () => {
    const { systemDb, tables } = createInMemoryBatchDb();
    const longNotes = "x".repeat(4100);

    const result = await applyBridgeBatch(
      systemDb,
      "hall_mhill_001",
      {
        hallDuties: [
          {
            weekStart: "2026-11-02",
            duty: "cleaning",
            holderPeerId: "mhill",
            rowVersion: 1,
            updatedAt: "2026-11-01T08:00:00.000Z",
          },
          {
            weekStart: "2026-11-02",
            duty: "gardening",
            holderPeerId: "ptn-south",
            rowVersion: 2,
            updatedAt: "2026-11-01T09:00:00.000Z",
          },
        ],
        maintenanceCards: [
          {
            bridgeCardId: "card_tic_01",
            code: "TIC-01",
            title: "Check emergency lighting",
            defaultHolderPeerId: "mhill",
            rowVersion: 1,
            updatedAt: "2026-11-01T08:00:00.000Z",
          },
        ],
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asg_2026_11_01",
            bridgeCardId: "card_tic_01",
            code: "TIC-01",
            scheduledMonth: "2026-11",
            dueDate: "2026-11-15",
            holderPeerId: "ptn-south",
            previousHolderPeerId: "mhill",
            status: "in_progress",
            checklistState: {
              step1: {
                status: "done",
                updatedAt: "2026-11-01T10:00:00.000Z",
                participantId: 42,
                completedByName: "Leaked Name",
              },
            },
            durationMinutes: 35.9,
            volunteerCount: 3.2,
            repairNotes: longNotes,
            rowVersion: 1,
            updatedAt: "2026-11-01T10:00:00.000Z",
          },
        ],
      },
      { mode: "pull" },
    );

    expect(result).toEqual({ applied: 4, skipped: 0, conflicts: [] });
    expect(tables.hall_bridge_duties).toHaveLength(2);
    expect(tables.hall_bridge_duties[0]).toMatchObject({
      dutyKey: "2026-11-02:cleaning",
      hallUid: "hall_mhill_001",
      duty: "cleaning",
      holderPeerId: "mhill",
      rowVersion: 1,
    });
    expect(tables.hall_bridge_cards).toHaveLength(1);
    expect(tables.hall_bridge_cards[0]).toMatchObject({
      bridgeCardId: "card_tic_01",
      category: "general",
      frequencyMonths: 12,
      scheduledMonthsJson: "[]",
      isHighRisk: false,
      remindersJson: "[]",
      checklistJson: "[]",
      active: true,
      sortOrder: 0,
    });
    expect(tables.hall_bridge_assignments).toHaveLength(1);
    const createdAsg = tables.hall_bridge_assignments[0]!;
    expect(createdAsg.durationMinutes).toBe(35);
    expect(createdAsg.volunteerCount).toBe(3);
    expect((createdAsg.repairNotes as string).length).toBe(4000);
    expect(JSON.parse(createdAsg.checklistStateJson as string)).toEqual({
      step1: { status: "done", updatedAt: "2026-11-01T10:00:00.000Z" },
    });
  });

  it("normalizes non-array payload fields and skips non-object or invalid rows", async () => {
    const { systemDb, tables } = createInMemoryBatchDb();

    const nonArrayRes = await applyBridgeBatch(
      systemDb,
      "hall_mhill_001",
      {
        hallDuties: "not-an-array",
        maintenanceCards: 123,
        maintenanceAssignments: { invalid: true },
      },
      { mode: "push" },
    );
    expect(nonArrayRes).toEqual({ applied: 0, skipped: 0, conflicts: [] });

    const invalidRowsRes = await applyBridgeBatch(
      systemDb,
      "hall_mhill_001",
      {
        hallDuties: [
          null,
          "bad",
          [],
          { weekStart: "bad-date", duty: "cleaning", holderPeerId: "mhill" },
          { weekStart: "2026-11-02", duty: "invalid", holderPeerId: "mhill" },
          { weekStart: "2026-11-02", duty: "cleaning", holderPeerId: "BAD PEER" },
        ],
        maintenanceCards: [
          null,
          ["nested"],
          { bridgeCardId: "x", code: "TIC-01", title: "Too short id", defaultHolderPeerId: "mhill" },
          { bridgeCardId: "card_01", code: "", title: "Missing code", defaultHolderPeerId: "mhill" },
        ],
        maintenanceAssignments: [
          42,
          {
            bridgeAssignmentId: "asg_01",
            bridgeCardId: "card_01",
            code: "TIC-01",
            scheduledMonth: "2026-13",
            holderPeerId: "mhill",
            status: "assigned",
          },
          {
            bridgeAssignmentId: "asg_02",
            bridgeCardId: "card_01",
            code: "TIC-01",
            scheduledMonth: "2026-11",
            holderPeerId: "mhill",
            status: "unknown_status",
          },
        ],
      },
      { mode: "pull" },
    );

    expect(invalidRowsRes).toEqual({ applied: 0, skipped: 13, conflicts: [] });
    expect(tables.hall_bridge_duties).toHaveLength(0);
    expect(tables.hall_bridge_cards).toHaveLength(0);
    expect(tables.hall_bridge_assignments).toHaveLength(0);
  });

  it("defaults missing rowVersion to 1 and missing updatedAt to ISO timestamp in pull mode", async () => {
    const { systemDb, tables } = createInMemoryBatchDb();

    const result = await applyBridgeBatch(
      systemDb,
      "hall_mhill_001",
      {
        hallDuties: [{ weekStart: "2026-11-09", duty: "cleaning", holderPeerId: "mhill" }],
        maintenanceCards: [
          {
            bridgeCardId: "card_pull_default",
            code: "TIC-02",
            title: "Inspect gutters",
            defaultHolderPeerId: "mhill",
          },
        ],
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asg_pull_default",
            bridgeCardId: "card_pull_default",
            code: "TIC-02",
            scheduledMonth: "2026-11",
            holderPeerId: "mhill",
            status: "assigned",
          },
        ],
      },
      { mode: "pull" },
    );

    expect(result).toEqual({ applied: 3, skipped: 0, conflicts: [] });
    expect(tables.hall_bridge_duties[0]?.rowVersion).toBe(1);
    expect(String(tables.hall_bridge_duties[0]?.updatedAtIso)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(tables.hall_bridge_cards[0]?.rowVersion).toBe(1);
    expect(String(tables.hall_bridge_cards[0]?.updatedAtIso)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(tables.hall_bridge_assignments[0]?.rowVersion).toBe(1);
    expect(String(tables.hall_bridge_assignments[0]?.updatedAtIso)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("enforces strict rowVersion >= 1 and non-empty updatedAt in push mode", async () => {
    const { systemDb, tables } = createInMemoryBatchDb();

    const result = await applyBridgeBatch(
      systemDb,
      "hall_mhill_001",
      {
        hallDuties: [
          { weekStart: "2026-11-09", duty: "cleaning", holderPeerId: "mhill" },
          {
            weekStart: "2026-11-09",
            duty: "cleaning",
            holderPeerId: "mhill",
            rowVersion: 0,
            updatedAt: "2026-11-01T00:00:00.000Z",
          },
          {
            weekStart: "2026-11-09",
            duty: "cleaning",
            holderPeerId: "mhill",
            rowVersion: 1,
            updatedAt: "   ",
          },
        ],
        maintenanceCards: [
          {
            bridgeCardId: "card_strict_01",
            code: "TIC-03",
            title: "No version",
            defaultHolderPeerId: "mhill",
            updatedAt: "2026-11-01T00:00:00.000Z",
          },
          {
            bridgeCardId: "card_strict_02",
            code: "TIC-04",
            title: "No updatedAt",
            defaultHolderPeerId: "mhill",
            rowVersion: 1,
          },
        ],
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asg_strict_01",
            bridgeCardId: "card_strict_01",
            code: "TIC-03",
            scheduledMonth: "2026-11",
            holderPeerId: "mhill",
            status: "assigned",
            rowVersion: 0,
            updatedAt: "2026-11-01T00:00:00.000Z",
          },
          {
            bridgeAssignmentId: "asg_strict_02",
            bridgeCardId: "card_strict_01",
            code: "TIC-03",
            scheduledMonth: "2026-11",
            holderPeerId: "mhill",
            status: "assigned",
            rowVersion: 1,
            updatedAt: "",
          },
        ],
      },
      { mode: "push" },
    );

    expect(result).toEqual({ applied: 0, skipped: 7, conflicts: [] });
    expect(tables.hall_bridge_duties).toHaveLength(0);
    expect(tables.hall_bridge_cards).toHaveLength(0);
    expect(tables.hall_bridge_assignments).toHaveLength(0);
  });

  it("handles pull mode stale skips and equal-version duty tie-breaking", async () => {
    const { systemDb, tables } = createInMemoryBatchDb({
      hall_bridge_duties: [
        {
          id: 1,
          dutyKey: "2026-11-16:cleaning",
          hallUid: "hall_mhill_001",
          weekStart: "2026-11-16",
          duty: "cleaning",
          holderPeerId: "mhill",
          rowVersion: 2,
          updatedAtIso: "2026-11-10T10:00:00.000Z",
        },
      ],
      hall_bridge_cards: [
        {
          id: 2,
          bridgeCardId: "card_tie_01",
          hallUid: "hall_mhill_001",
          code: "TIC-10",
          title: "Original title",
          category: "general",
          frequencyMonths: 12,
          scheduledMonthsJson: "[1]",
          isHighRisk: false,
          defaultHolderPeerId: "mhill",
          remindersJson: "[]",
          checklistJson: "[]",
          active: true,
          sortOrder: 0,
          rowVersion: 2,
          updatedAtIso: "2026-11-10T10:00:00.000Z",
        },
      ],
      hall_bridge_assignments: [
        {
          id: 3,
          bridgeAssignmentId: "asg_tie_01",
          hallUid: "hall_mhill_001",
          bridgeCardId: "card_tie_01",
          code: "TIC-10",
          scheduledMonth: "2026-11",
          dueDate: null,
          holderPeerId: "mhill",
          previousHolderPeerId: null,
          status: "assigned",
          checklistStateJson: "{}",
          completedDate: null,
          durationMinutes: null,
          volunteerCount: null,
          repairNotes: "",
          completedAtIso: null,
          recordedAtIso: null,
          rowVersion: 2,
          updatedAtIso: "2026-11-10T10:00:00.000Z",
        },
      ],
    });

    // Stale lower-version rows across all three tables silently skip in pull mode
    const staleRes = await applyBridgeBatch(
      systemDb,
      "hall_mhill_001",
      {
        hallDuties: [
          {
            weekStart: "2026-11-16",
            duty: "cleaning",
            holderPeerId: "ptn-south",
            rowVersion: 1,
            updatedAt: "2026-11-11T00:00:00.000Z",
          },
        ],
        maintenanceCards: [
          {
            bridgeCardId: "card_tie_01",
            code: "TIC-10",
            title: "Stale card",
            defaultHolderPeerId: "mhill",
            rowVersion: 1,
            updatedAt: "2026-11-11T00:00:00.000Z",
          },
        ],
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asg_tie_01",
            bridgeCardId: "card_tie_01",
            code: "TIC-10",
            scheduledMonth: "2026-11",
            holderPeerId: "ptn-south",
            status: "completed",
            rowVersion: 1,
            updatedAt: "2026-11-11T00:00:00.000Z",
          },
        ],
      },
      { mode: "pull" },
    );
    expect(staleRes).toEqual({ applied: 0, skipped: 3, conflicts: [] });

    // Equal-version duty with same holder and equal/older updatedAt skips; cards & assignments skip on equal version
    const equalSameHolderSkip = await applyBridgeBatch(
      systemDb,
      "hall_mhill_001",
      {
        hallDuties: [
          {
            weekStart: "2026-11-16",
            duty: "cleaning",
            holderPeerId: "mhill",
            rowVersion: 2,
            updatedAt: "2026-11-10T10:00:00.000Z",
          },
        ],
        maintenanceCards: [
          {
            bridgeCardId: "card_tie_01",
            code: "TIC-10",
            title: "Equal version card",
            defaultHolderPeerId: "mhill",
            rowVersion: 2,
            updatedAt: "2026-11-12T00:00:00.000Z",
          },
        ],
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asg_tie_01",
            bridgeCardId: "card_tie_01",
            code: "TIC-10",
            scheduledMonth: "2026-11",
            holderPeerId: "ptn-south",
            status: "completed",
            rowVersion: 2,
            updatedAt: "2026-11-12T00:00:00.000Z",
          },
        ],
      },
      { mode: "pull" },
    );
    expect(equalSameHolderSkip).toEqual({ applied: 0, skipped: 3, conflicts: [] });

    // Equal-version duty with same holder and NEWER updatedAt applies
    const equalNewerTime = await applyBridgeBatch(
      systemDb,
      "hall_mhill_001",
      {
        hallDuties: [
          {
            weekStart: "2026-11-16",
            duty: "cleaning",
            holderPeerId: "mhill",
            rowVersion: 2,
            updatedAt: "2026-11-10T12:00:00.000Z",
          },
        ],
      },
      { mode: "pull" },
    );
    expect(equalNewerTime).toEqual({ applied: 1, skipped: 0, conflicts: [] });
    expect(tables.hall_bridge_duties[0]?.updatedAtIso).toBe("2026-11-10T12:00:00.000Z");

    // Equal-version duty with DIFFERENT holder applies even if updatedAt is older
    const equalDifferentHolder = await applyBridgeBatch(
      systemDb,
      "hall_mhill_001",
      {
        hallDuties: [
          {
            weekStart: "2026-11-16",
            duty: "cleaning",
            holderPeerId: "ptn-south",
            rowVersion: 2,
            updatedAt: "2026-11-09T00:00:00.000Z",
          },
        ],
      },
      { mode: "pull" },
    );
    expect(equalDifferentHolder).toEqual({ applied: 1, skipped: 0, conflicts: [] });
    expect(tables.hall_bridge_duties[0]?.holderPeerId).toBe("ptn-south");
  });

  it("handles push mode unconditional equal-version skips and serialized lower-version conflicts", async () => {
    const { systemDb, tables } = createInMemoryBatchDb({
      hall_bridge_duties: [
        {
          id: 10,
          dutyKey: "2026-11-23:gardening",
          hallUid: "hall_mhill_001",
          weekStart: "2026-11-23",
          duty: "gardening",
          holderPeerId: "mhill",
          rowVersion: 3,
          updatedAtIso: "2026-11-20T08:00:00.000Z",
        },
      ],
      hall_bridge_cards: [
        {
          id: 11,
          bridgeCardId: "card_push_01",
          hallUid: "hall_mhill_001",
          code: "TIC-20",
          title: "Boiler check",
          category: "hvac",
          frequencyMonths: 6,
          scheduledMonthsJson: "[3,9]",
          isHighRisk: true,
          defaultHolderPeerId: "mhill",
          remindersJson: '["Wear PPE"]',
          checklistJson: '[{"id":"a"}]',
          active: true,
          sortOrder: 4,
          rowVersion: 3,
          updatedAtIso: "2026-11-20T08:00:00.000Z",
        },
      ],
      hall_bridge_assignments: [
        {
          id: 12,
          bridgeAssignmentId: "asg_push_01",
          hallUid: "hall_mhill_001",
          bridgeCardId: "card_push_01",
          code: "TIC-20",
          scheduledMonth: "2026-11",
          dueDate: "2026-11-28",
          holderPeerId: "mhill",
          previousHolderPeerId: "ptn-south",
          status: "in_progress",
          checklistStateJson: '{"c1":{"status":"done","updatedAt":"2026-11-20T08:00:00.000Z"}}',
          completedDate: null,
          durationMinutes: 20,
          volunteerCount: 2,
          repairNotes: "Checked valves",
          completedAtIso: null,
          recordedAtIso: null,
          rowVersion: 3,
          updatedAtIso: "2026-11-20T08:00:00.000Z",
        },
      ],
    });

    // Equal-version rows skip unconditionally in push mode (including duty with different holder & newer timestamp)
    const equalPush = await applyBridgeBatch(
      systemDb,
      "hall_mhill_001",
      {
        hallDuties: [
          {
            weekStart: "2026-11-23",
            duty: "gardening",
            holderPeerId: "ptn-south",
            rowVersion: 3,
            updatedAt: "2026-11-21T12:00:00.000Z",
          },
        ],
        maintenanceCards: [
          {
            bridgeCardId: "card_push_01",
            code: "TIC-20",
            title: "Updated title",
            defaultHolderPeerId: "ptn-south",
            rowVersion: 3,
            updatedAt: "2026-11-21T12:00:00.000Z",
          },
        ],
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asg_push_01",
            bridgeCardId: "card_push_01",
            code: "TIC-20",
            scheduledMonth: "2026-11",
            holderPeerId: "ptn-south",
            status: "completed",
            rowVersion: 3,
            updatedAt: "2026-11-21T12:00:00.000Z",
          },
        ],
      },
      { mode: "push" },
    );
    expect(equalPush).toEqual({ applied: 0, skipped: 3, conflicts: [] });
    expect(tables.hall_bridge_duties[0]?.holderPeerId).toBe("mhill");

    // Lower-version rows record serialized conflicts across all three tables
    const conflictPush = await applyBridgeBatch(
      systemDb,
      "hall_mhill_001",
      {
        hallDuties: [
          {
            weekStart: "2026-11-23",
            duty: "gardening",
            holderPeerId: "ptn-south",
            rowVersion: 2,
            updatedAt: "2026-11-21T12:00:00.000Z",
          },
        ],
        maintenanceCards: [
          {
            bridgeCardId: "card_push_01",
            code: "TIC-20",
            title: "Stale title",
            defaultHolderPeerId: "ptn-south",
            rowVersion: 2,
            updatedAt: "2026-11-21T12:00:00.000Z",
          },
        ],
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asg_push_01",
            bridgeCardId: "card_push_01",
            code: "TIC-20",
            scheduledMonth: "2026-11",
            holderPeerId: "ptn-south",
            status: "completed",
            rowVersion: 2,
            updatedAt: "2026-11-21T12:00:00.000Z",
          },
        ],
      },
      { mode: "push" },
    );

    expect(conflictPush.applied).toBe(0);
    expect(conflictPush.skipped).toBe(0);
    expect(conflictPush.conflicts).toEqual([
      {
        resource: "hallDuties",
        key: "2026-11-23:gardening",
        current: {
          weekStart: "2026-11-23",
          duty: "gardening",
          holderPeerId: "mhill",
          rowVersion: 3,
          updatedAt: "2026-11-20T08:00:00.000Z",
        },
      },
      {
        resource: "maintenanceCards",
        key: "card_push_01",
        current: {
          bridgeCardId: "card_push_01",
          code: "TIC-20",
          title: "Boiler check",
          category: "hvac",
          frequencyMonths: 6,
          scheduledMonths: [3, 9],
          isHighRisk: true,
          defaultHolderPeerId: "mhill",
          reminders: ["Wear PPE"],
          checklist: [{ id: "a" }],
          active: true,
          sortOrder: 4,
          rowVersion: 3,
          updatedAt: "2026-11-20T08:00:00.000Z",
        },
      },
      {
        resource: "maintenanceAssignments",
        key: "asg_push_01",
        current: {
          bridgeAssignmentId: "asg_push_01",
          bridgeCardId: "card_push_01",
          code: "TIC-20",
          scheduledMonth: "2026-11",
          dueDate: "2026-11-28",
          holderPeerId: "mhill",
          previousHolderPeerId: "ptn-south",
          status: "in_progress",
          checklistState: {
            c1: { status: "done", updatedAt: "2026-11-20T08:00:00.000Z" },
          },
          completedDate: null,
          durationMinutes: 20,
          volunteerCount: 2,
          repairNotes: "Checked valves",
          completedAt: null,
          recordedAt: null,
          rowVersion: 3,
          updatedAt: "2026-11-20T08:00:00.000Z",
        },
      },
    ]);
  });

  it("merges checklist states, handles malformed existing JSON, and preserves previousHolderPeerId", async () => {
    const { systemDb, tables } = createInMemoryBatchDb({
      hall_bridge_assignments: [
        {
          id: 20,
          bridgeAssignmentId: "asg_merge_01",
          hallUid: "hall_mhill_001",
          bridgeCardId: "card_01",
          code: "TIC-30",
          scheduledMonth: "2026-11",
          dueDate: null,
          holderPeerId: "mhill",
          previousHolderPeerId: "westside",
          status: "in_progress",
          checklistStateJson: JSON.stringify({
            keepNewer: { status: "done", updatedAt: "2026-11-10T12:00:00.000Z", participantId: 9 },
            tieRank: { status: "na", updatedAt: "2026-11-10T12:00:00.000Z" },
            onlyExisting: { status: "done", updatedAt: "2026-11-09T12:00:00.000Z" },
          }),
          completedDate: null,
          durationMinutes: null,
          volunteerCount: null,
          repairNotes: "",
          completedAtIso: null,
          recordedAtIso: null,
          rowVersion: 1,
          updatedAtIso: "2026-11-10T12:00:00.000Z",
        },
        {
          id: 21,
          bridgeAssignmentId: "asg_corrupt_json",
          hallUid: "hall_mhill_001",
          bridgeCardId: "card_01",
          code: "TIC-31",
          scheduledMonth: "2026-11",
          dueDate: null,
          holderPeerId: "mhill",
          previousHolderPeerId: "eastside",
          status: "assigned",
          checklistStateJson: "{not-valid-json",
          completedDate: null,
          durationMinutes: null,
          volunteerCount: null,
          repairNotes: "",
          completedAtIso: null,
          recordedAtIso: null,
          rowVersion: 1,
          updatedAtIso: "2026-11-10T12:00:00.000Z",
        },
      ],
    });

    // Update 1: holder changes without explicit previousHolderPeerId -> falls back to existing.holderPeerId
    // Update 2: malformed existing JSON falls back to {} and same holder preserves existing.previousHolderPeerId
    const update1 = await applyBridgeBatch(
      systemDb,
      "hall_mhill_001",
      {
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asg_merge_01",
            bridgeCardId: "card_01",
            code: "TIC-30",
            scheduledMonth: "2026-11",
            holderPeerId: "ptn-south",
            status: "completed",
            checklistState: {
              keepNewer: { status: "na", updatedAt: "2026-11-10T08:00:00.000Z" },
              tieRank: { status: "done", updatedAt: "2026-11-10T12:00:00.000Z", helperIds: [1] },
              addedItem: { status: "na", updatedAt: "2026-11-11T00:00:00.000Z" },
            },
            completedDate: "2026-11-11",
            completedAt: "2026-11-11T01:00:00.000Z",
            rowVersion: 2,
            updatedAt: "2026-11-11T01:00:00.000Z",
          },
          {
            bridgeAssignmentId: "asg_corrupt_json",
            bridgeCardId: "card_01",
            code: "TIC-31",
            scheduledMonth: "2026-11",
            holderPeerId: "mhill",
            status: "in_progress",
            checklistState: {
              fresh: { status: "done", updatedAt: "2026-11-11T02:00:00.000Z" },
            },
            rowVersion: 2,
            updatedAt: "2026-11-11T02:00:00.000Z",
          },
        ],
      },
      { mode: "push" },
    );

    expect(update1).toEqual({ applied: 2, skipped: 0, conflicts: [] });

    const mergedRow = tables.hall_bridge_assignments[0]!;
    expect(mergedRow.holderPeerId).toBe("ptn-south");
    expect(mergedRow.previousHolderPeerId).toBe("mhill");
    expect(JSON.parse(mergedRow.checklistStateJson as string)).toEqual({
      keepNewer: { status: "done", updatedAt: "2026-11-10T12:00:00.000Z" },
      tieRank: { status: "done", updatedAt: "2026-11-10T12:00:00.000Z" },
      onlyExisting: { status: "done", updatedAt: "2026-11-09T12:00:00.000Z" },
      addedItem: { status: "na", updatedAt: "2026-11-11T00:00:00.000Z" },
    });

    const corruptRecoveredRow = tables.hall_bridge_assignments[1]!;
    expect(corruptRecoveredRow.previousHolderPeerId).toBe("eastside");
    expect(JSON.parse(corruptRecoveredRow.checklistStateJson as string)).toEqual({
      fresh: { status: "done", updatedAt: "2026-11-11T02:00:00.000Z" },
    });

    // Update 3: explicit valid previousHolderPeerId overrides fallback
    const update3 = await applyBridgeBatch(
      systemDb,
      "hall_mhill_001",
      {
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asg_merge_01",
            bridgeCardId: "card_01",
            code: "TIC-30",
            scheduledMonth: "2026-11",
            holderPeerId: "westside",
            previousHolderPeerId: "eastside",
            status: "recorded",
            recordedAt: "2026-11-12T00:00:00.000Z",
            rowVersion: 3,
            updatedAt: "2026-11-12T00:00:00.000Z",
          },
        ],
      },
      { mode: "pull" },
    );
    expect(update3).toEqual({ applied: 1, skipped: 0, conflicts: [] });
    expect(tables.hall_bridge_assignments[0]?.previousHolderPeerId).toBe("eastside");
    expect(tables.hall_bridge_assignments[0]?.status).toBe("recorded");
  });

  it("delegates applyBridgeBatchToDb in pull mode by default and push mode with trackConflicts", async () => {
    const { systemDb } = createInMemoryBatchDb({
      hall_bridge_duties: [
        {
          id: 30,
          dutyKey: "2026-12-07:cleaning",
          hallUid: "hall_mhill_001",
          weekStart: "2026-12-07",
          duty: "cleaning",
          holderPeerId: "mhill",
          rowVersion: 4,
          updatedAtIso: "2026-12-01T00:00:00.000Z",
        },
      ],
    });

    const pullResult = await applyBridgeBatchToDb(systemDb, "hall_mhill_001", {
      hallDuties: [
        {
          weekStart: "2026-12-07",
          duty: "cleaning",
          holderPeerId: "ptn-south",
          rowVersion: 2,
          updatedAt: "2026-12-02T00:00:00.000Z",
        },
      ],
    });
    expect(pullResult).toEqual({ applied: 0, skipped: 1, conflicts: [] });

    const pushResult = await applyBridgeBatchToDb(
      systemDb,
      "hall_mhill_001",
      {
        hallDuties: [
          {
            weekStart: "2026-12-07",
            duty: "cleaning",
            holderPeerId: "ptn-south",
            rowVersion: 2,
            updatedAt: "2026-12-02T00:00:00.000Z",
          },
        ],
      },
      { trackConflicts: true },
    );
    expect(pushResult.applied).toBe(0);
    expect(pushResult.skipped).toBe(0);
    expect(pushResult.conflicts).toHaveLength(1);
    expect(pushResult.conflicts[0]?.resource).toBe("hallDuties");
  });
});

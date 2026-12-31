import type { SystemDb } from "spacepress/server";
import { describe, expect, it } from "vitest";
import {
  applyBridgeBatchToDb,
  buildSignedBridgeHeaders,
  extractBridgePath,
  parseHallRotaLink,
  parsePairingPayload,
  slugifyPeerId,
} from "../sp/lib/hall-bridge-client";
import { verifyBridgeSignature } from "../sp/lib/hall-bridge";

describe("sp/lib/hall-bridge-client", () => {
  it("slugifies congregation display names safely", () => {
    expect(slugifyPeerId("Ptn South")).toBe("ptn-south");
    expect(slugifyPeerId("  Mhill (Main Hall)! ")).toBe("mhill-main-hall");
    expect(slugifyPeerId("A")).toBe("congregation");
  });

  it("validates pairing JSON strictly and requires https://", () => {
    const valid = parsePairingPayload(
      JSON.stringify({
        hostBaseUrl: "https://mhill.example.org/wp-json/clm-hall-bridge/v1/",
        hostPeerId: "Mhill",
        hallUid: "hall_mhill_001",
        hallName: "Mhill Kingdom Hall",
        token: "abcdefghijklmnopqrstuvwxyz012345",
      }),
    );
    expect(valid).toEqual({
      hostBaseUrl: "https://mhill.example.org/wp-json/clm-hall-bridge/v1",
      hostPeerId: "mhill",
      hallUid: "hall_mhill_001",
      hallName: "Mhill Kingdom Hall",
      token: "abcdefghijklmnopqrstuvwxyz012345",
    });

    expect(
      parsePairingPayload(
        JSON.stringify({
          hostBaseUrl: "http://insecure.example.org/clm-hall-bridge/v1",
          hostPeerId: "mhill",
          hallUid: "hall_mhill_001",
          token: "abcdefghijklmnopqrstuvwxyz012345",
        }),
      ),
    ).toBeNull();
    expect(parsePairingPayload("not-json")).toBeNull();
  });

  it("parses legacy WordPress Hall_Rota_Link URLs with #k= fragment", () => {
    const key = "A".repeat(43);
    const parsed = parseHallRotaLink(`https://mhill.example.org/clm/hall-rota/#k=${key}`);
    expect(parsed).toEqual({
      origin: "https://mhill.example.org",
      endpointUrl: "https://mhill.example.org/wp-json/clm-mobile/v1/hall-rota",
      key,
    });

    expect(parseHallRotaLink(`http://mhill.example.org/clm/hall-rota/#k=${key}`)).toBeNull();
    expect(parseHallRotaLink("https://mhill.example.org/clm/hall-rota/#k=too-short")).toBeNull();
  });

  it("extracts bridge paths and builds verifiable CLM-HALL-BRIDGE-V1 headers", () => {
    const path = extractBridgePath(
      "https://mhill.example.org/wp-json/clm-hall-bridge/v1/",
      "/changes",
    );
    expect(path).toBe("/wp-json/clm-hall-bridge/v1/changes");

    const headers = buildSignedBridgeHeaders({
      secret: "shared-secret-value",
      peerId: "ptn-south",
      method: "GET",
      pathAndQuery: `${path}?since=2026-12-28T00%3A00%3A00Z`,
      rawBody: "",
      timestampSec: 1766935800,
      nonce: "nonce-1234567890abcdef",
    });

    expect(headers["x-clm-bridge-version"]).toBe("1");
    expect(headers["x-clm-bridge-peer"]).toBe("ptn-south");
    expect(
      verifyBridgeSignature(
        "shared-secret-value",
        "GET",
        `${path}?since=2026-12-28T00%3A00%3A00Z`,
        headers["x-clm-bridge-timestamp"] ?? "",
        headers["x-clm-bridge-nonce"] ?? "",
        "",
        headers["x-clm-bridge-signature"] ?? "",
      ),
    ).toBe(true);
  });

  it("applies bridge batches with version checks, conflict order, shared payloads, and checklist merge", async () => {
    type Row = Record<string, unknown> & { id: number };
    const createTable = () => {
      const rows: Row[] = [];
      let nextId = 1;
      return {
        rows,
        async list(opts?: { where?: Record<string, unknown>; limit?: number }) {
          const where = opts?.where ?? {};
          const filtered = rows.filter((row) =>
            Object.entries(where).every(([k, v]) => row[k] === v),
          );
          return typeof opts?.limit === "number" ? filtered.slice(0, opts.limit) : filtered;
        },
        async create(data: Record<string, unknown>) {
          const row: Row = { id: nextId++, ...data };
          rows.push(row);
          return row;
        },
        async update(id: number, data: Record<string, unknown>) {
          const idx = rows.findIndex((row) => row.id === id);
          if (idx >= 0) {
            rows[idx] = { ...rows[idx], ...data } as Row;
          }
          return rows[idx];
        },
      };
    };

    const duties = createTable();
    const cards = createTable();
    const assignments = createTable();
    const mockDb = {
      hall_bridge_duties: duties,
      hall_bridge_cards: cards,
      hall_bridge_assignments: assignments,
    } as unknown as SystemDb;

    // 1. Create path + non-object / invalid entry skipping
    const created = await applyBridgeBatchToDb(
      mockDb,
      "hall_mhill_001",
      {
        hallDuties: [
          null,
          ["bad-array"],
          {
            weekStart: "2026-12-28",
            duty: "cleaning",
            holderPeerId: "mhill",
            rowVersion: 2,
            updatedAt: "2026-12-28T10:00:00Z",
          },
        ],
        maintenanceCards: [
          "not-an-object",
          {
            bridgeCardId: "card_hvac_01",
            code: "TIC-101",
            title: "HVAC Filter Inspection",
            category: "mechanical",
            frequencyMonths: 3,
            scheduledMonths: [1, 4, 7, 10],
            isHighRisk: true,
            defaultHolderPeerId: "mhill",
            reminders: ["Turn off breaker"],
            checklist: [{ heading: "Filters", items: [{ id: "i1", text: "Check filter" }] }],
            active: true,
            sortOrder: 5,
            rowVersion: 2,
            updatedAt: "2026-12-28T10:00:00Z",
          },
        ],
        maintenanceAssignments: [
          42,
          {
            bridgeAssignmentId: "asg_hvac_2026_12",
            bridgeCardId: "card_hvac_01",
            code: "TIC-101",
            scheduledMonth: "2026-12",
            dueDate: "2026-12-30",
            holderPeerId: "mhill",
            previousHolderPeerId: null,
            status: "assigned",
            checklistState: {
              i1: {
                status: "na",
                updatedAt: "2026-12-28T10:00:00Z",
                participantId: "secret-should-strip",
              },
            },
            completedDate: null,
            durationMinutes: null,
            volunteerCount: null,
            repairNotes: "",
            completedAt: null,
            recordedAt: null,
            rowVersion: 2,
            updatedAt: "2026-12-28T10:00:00Z",
          },
        ],
      },
      { trackConflicts: true },
    );

    expect(created).toEqual({ applied: 3, skipped: 4, conflicts: [] });
    expect(cards.rows[0]).toMatchObject({
      bridgeCardId: "card_hvac_01",
      hallUid: "hall_mhill_001",
      code: "TIC-101",
      title: "HVAC Filter Inspection",
      category: "mechanical",
      frequencyMonths: 3,
      scheduledMonthsJson: "[1,4,7,10]",
      isHighRisk: true,
      defaultHolderPeerId: "mhill",
      remindersJson: '["Turn off breaker"]',
      active: true,
      sortOrder: 5,
      rowVersion: 2,
      updatedAtIso: "2026-12-28T10:00:00Z",
    });
    expect(assignments.rows[0]?.checklistStateJson).toBe(
      JSON.stringify({ i1: { status: "na", updatedAt: "2026-12-28T10:00:00Z" } }),
    );

    // 2. Equal version skips and stale version conflicts in strict resource order
    const conflicted = await applyBridgeBatchToDb(
      mockDb,
      "hall_mhill_001",
      {
        hallDuties: [
          {
            weekStart: "2026-12-28",
            duty: "cleaning",
            holderPeerId: "ptn-south",
            rowVersion: 1,
            updatedAt: "2026-12-28T09:00:00Z",
          },
        ],
        maintenanceCards: [
          {
            bridgeCardId: "card_hvac_01",
            code: "TIC-101",
            title: "Stale Card",
            defaultHolderPeerId: "mhill",
            rowVersion: 1,
            updatedAt: "2026-12-28T09:00:00Z",
          },
          {
            bridgeCardId: "card_hvac_01",
            code: "TIC-101",
            title: "Same Version Card",
            defaultHolderPeerId: "mhill",
            rowVersion: 2,
            updatedAt: "2026-12-28T10:00:00Z",
          },
        ],
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asg_hvac_2026_12",
            bridgeCardId: "card_hvac_01",
            code: "TIC-101",
            scheduledMonth: "2026-12",
            holderPeerId: "ptn-south",
            status: "in_progress",
            rowVersion: 1,
            updatedAt: "2026-12-28T09:00:00Z",
          },
        ],
      },
      { trackConflicts: true },
    );

    expect(conflicted.applied).toBe(0);
    expect(conflicted.skipped).toBe(1);
    expect(conflicted.conflicts.map((c) => `${c.resource}:${c.key}`)).toEqual([
      "hallDuties:2026-12-28:cleaning",
      "maintenanceCards:card_hvac_01",
      "maintenanceAssignments:asg_hvac_2026_12",
    ]);

    // 3. Assignment update preserves previousHolderPeerId fallback and merges checklistState
    const updated = await applyBridgeBatchToDb(
      mockDb,
      "hall_mhill_001",
      {
        maintenanceCards: [
          {
            bridgeCardId: "card_hvac_01",
            code: "TIC-101",
            title: "HVAC Filter Inspection v3",
            category: "mechanical",
            frequencyMonths: 6,
            scheduledMonths: [1, 7],
            isHighRisk: false,
            defaultHolderPeerId: "ptn-south",
            reminders: [],
            checklist: [],
            active: true,
            sortOrder: 2,
            rowVersion: 3,
            updatedAt: "2026-12-29T10:00:00Z",
          },
        ],
        maintenanceAssignments: [
          {
            bridgeAssignmentId: "asg_hvac_2026_12",
            bridgeCardId: "card_hvac_01",
            code: "TIC-101",
            scheduledMonth: "2026-12",
            dueDate: "2026-12-31",
            holderPeerId: "ptn-south",
            previousHolderPeerId: null,
            status: "completed",
            checklistState: {
              i1: { status: "done", updatedAt: "2026-12-28T10:00:00Z" },
              i2: { status: "done", updatedAt: "2026-12-29T10:00:00Z" },
            },
            completedDate: "2026-12-29",
            durationMinutes: 45,
            volunteerCount: 2,
            repairNotes: "Replaced filter",
            completedAt: "2026-12-29T11:00:00Z",
            recordedAt: null,
            rowVersion: 3,
            updatedAt: "2026-12-29T11:00:00Z",
          },
        ],
      },
      { trackConflicts: true },
    );

    expect(updated).toEqual({ applied: 2, skipped: 0, conflicts: [] });
    expect(cards.rows[0]).toMatchObject({
      title: "HVAC Filter Inspection v3",
      frequencyMonths: 6,
      defaultHolderPeerId: "ptn-south",
      rowVersion: 3,
    });
    expect(assignments.rows[0]).toMatchObject({
      holderPeerId: "ptn-south",
      previousHolderPeerId: "mhill",
      status: "completed",
      completedDate: "2026-12-29",
      durationMinutes: 45,
      volunteerCount: 2,
      repairNotes: "Replaced filter",
      rowVersion: 3,
    });
    expect(JSON.parse(String(assignments.rows[0]?.checklistStateJson))).toEqual({
      i1: { status: "done", updatedAt: "2026-12-28T10:00:00Z" },
      i2: { status: "done", updatedAt: "2026-12-29T10:00:00Z" },
    });

    // 4. Pull mode (trackConflicts: false) allows same-version duty update on newer timestamp / holder change
    const pullRes = await applyBridgeBatchToDb(mockDb, "hall_mhill_001", {
      hallDuties: [
        {
          weekStart: "2026-12-28",
          duty: "cleaning",
          holderPeerId: "ptn-south",
          rowVersion: 2,
          updatedAt: "2026-12-28T12:00:00Z",
        },
      ],
      maintenanceCards: [
        {
          bridgeCardId: "card_hvac_01",
          code: "TIC-101",
          title: "Should Skip Same Version",
          defaultHolderPeerId: "ptn-south",
          rowVersion: 3,
          updatedAt: "2026-12-29T12:00:00Z",
        },
      ],
    });
    expect(pullRes).toEqual({ applied: 1, skipped: 1, conflicts: [] });
    expect(duties.rows[0]?.holderPeerId).toBe("ptn-south");
  });
});

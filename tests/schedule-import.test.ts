import { describe, expect, it, vi } from "vitest";
import {
  MAX_IMPORT_PARTS_PER_WEEK,
  MAX_IMPORT_WEEKS,
  buildSchedulePartUid,
  buildScheduleWeekUid,
  isStrictIsoDate,
  parseScheduleImportJson,
} from "../sp/lib/schedule-import";

vi.mock("spacepress", () => ({
  mutation: (_opts: unknown, handler: unknown) => handler,
}));

vi.mock("spacepress/server", () => ({
  HttpError: class HttpError extends Error {
    status: number;
    code: string;
    field?: string;
    constructor(status: number, code: string, message: string, field?: string) {
      super(message);
      this.status = status;
      this.code = code;
      this.field = field;
    }
  },
}));

import { applyScheduleImport, previewScheduleImport } from "../sp/schedule-import-actions";

interface FakeWeekRow {
  id: number;
  weekUid: string;
  weekDate: string;
  bibleReading: string | null;
  meetingDate: string;
  weekendDate: string;
  scheduleMonth: string;
  cancelled: boolean;
  circuitVisit: boolean;
  rescheduled: boolean;
  archived: boolean;
  rowVersion: string;
  createdAt: string;
}

interface FakePartRow {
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
  createdAt: string;
}

interface FakeAuditRow {
  id: number;
  action: string;
  targetType: string;
  actorUserId: number;
  outcome: string;
  summary: string;
  createdAt: string;
}

function makeFakeDb() {
  const weeks: FakeWeekRow[] = [];
  const parts: FakePartRow[] = [];
  const audits: FakeAuditRow[] = [];
  let nextWeekId = 1;
  let nextPartId = 1;
  let nextAuditId = 1;

  return {
    weeks,
    parts,
    audits,
    db: {
      system: {
        meeting_weeks: {
          async list(opts: { where?: { weekUid?: { in?: string[] } } }) {
            const ids = opts.where?.weekUid?.in;
            if (!ids) return [...weeks];
            return weeks.filter((w) => ids.includes(w.weekUid));
          },
          async create(row: Omit<FakeWeekRow, "id">) {
            const created = { ...row, id: nextWeekId };
            nextWeekId += 1;
            weeks.push(created);
            return created;
          },
          async update(id: number, patch: Partial<FakeWeekRow>) {
            const idx = weeks.findIndex((w) => w.id === id);
            if (idx >= 0 && weeks[idx]) {
              weeks[idx] = { ...weeks[idx], ...patch };
              return weeks[idx];
            }
            return null;
          },
        },
        meeting_parts: {
          async list(opts: { where?: { partUid?: { in?: string[] } } }) {
            const ids = opts.where?.partUid?.in;
            if (!ids) return [...parts];
            return parts.filter((p) => ids.includes(p.partUid));
          },
          async create(row: Omit<FakePartRow, "id">) {
            const created = { ...row, id: nextPartId };
            nextPartId += 1;
            parts.push(created);
            return created;
          },
          async update(id: number, patch: Partial<FakePartRow>) {
            const idx = parts.findIndex((p) => p.id === id);
            if (idx >= 0 && parts[idx]) {
              parts[idx] = { ...parts[idx], ...patch };
              return parts[idx];
            }
            return null;
          },
        },
        audit_events: {
          async create(row: Omit<FakeAuditRow, "id">) {
            const created = { ...row, id: nextAuditId };
            nextAuditId += 1;
            audits.push(created);
            return created;
          },
        },
      },
    },
  };
}

const SAMPLE_PAYLOAD = JSON.stringify({
  weeks: [
    {
      weekDate: "JANUARY 4-10",
      meetingDate: "2027-01-07",
      weekendDate: "2027-01-10",
      bibleReading: "Genesis 1-2",
      parts: [
        { section: "treasures", partNumber: 1, title: "Treasures Talk", duration: 10 },
        {
          section: "ministry",
          partNumber: 2,
          title: "Starting a Conversation",
          duration: 3,
          requiresAssistant: true,
        },
      ],
    },
  ],
});

describe("schedule-import parser & validator", () => {
  it("validates strict ISO calendar dates", () => {
    expect(isStrictIsoDate("2027-01-07")).toBe(true);
    expect(isStrictIsoDate("2026-02-30")).toBe(false);
    expect(isStrictIsoDate("2026-13-01")).toBe(false);
    expect(isStrictIsoDate("01/07/2027")).toBe(false);
  });

  it("generates deterministic week and part UIDs", () => {
    const w1 = buildScheduleWeekUid("2027-01-07");
    const w2 = buildScheduleWeekUid("2027-01-07");
    const w3 = buildScheduleWeekUid("2027-01-14");
    expect(w1).toBe(w2);
    expect(w1).not.toBe(w3);
    expect(w1.startsWith("wk_")).toBe(true);

    const p1 = buildSchedulePartUid(w1, "treasures", 1);
    const p2 = buildSchedulePartUid(w1, "treasures", 1);
    const p3 = buildSchedulePartUid(w1, "ministry", 1);
    expect(p1).toBe(p2);
    expect(p1).not.toBe(p3);
    expect(p1.startsWith("pt_")).toBe(true);
  });

  it("defaults weekendDate and scheduleMonth when omitted", () => {
    const res = parseScheduleImportJson(
      JSON.stringify({
        weeks: [
          {
            weekDate: "JANUARY 4-10",
            meetingDate: "2027-01-07",
            parts: [{ section: "living", partNumber: 5, title: "Local Needs" }],
          },
        ],
      }),
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.weeks[0]?.weekendDate).toBe("2027-01-10");
      expect(res.data.weeks[0]?.scheduleMonth).toBe("2027-01");
      expect(res.data.weeks[0]?.parts[0]?.partType).toBe("standard");
      expect(res.data.weeks[0]?.parts[0]?.requiresAssistant).toBe(false);
    }
  });

  it("enforces max weeks cap", () => {
    const tooManyWeeks = Array.from({ length: MAX_IMPORT_WEEKS + 1 }, (_, i) => {
      const month = String(Math.floor(i / 28) + 1).padStart(2, "0");
      const day = String((i % 28) + 1).padStart(2, "0");
      return {
        weekDate: `Week ${String(i + 1)}`,
        meetingDate: `2027-${month}-${day}`,
        parts: [],
      };
    });
    const res = parseScheduleImportJson(JSON.stringify({ weeks: tooManyWeeks }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain(String(MAX_IMPORT_WEEKS));
  });

  it("enforces max parts per week cap", () => {
    const tooManyParts = Array.from({ length: MAX_IMPORT_PARTS_PER_WEEK + 1 }, (_, i) => ({
      section: "ministry",
      partNumber: i + 1,
      title: `Part ${String(i + 1)}`,
    }));
    const res = parseScheduleImportJson(
      JSON.stringify({
        weeks: [
          {
            weekDate: "JANUARY 4-10",
            meetingDate: "2027-01-07",
            parts: tooManyParts,
          },
        ],
      }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain(String(MAX_IMPORT_PARTS_PER_WEEK));
  });

  it("rejects duplicate meeting dates and duplicate part numbers in the same section", () => {
    const dupWeek = parseScheduleImportJson(
      JSON.stringify({
        weeks: [
          { weekDate: "Week A", meetingDate: "2027-01-07", parts: [] },
          { weekDate: "Week B", meetingDate: "2027-01-07", parts: [] },
        ],
      }),
    );
    expect(dupWeek.ok).toBe(false);

    const dupPart = parseScheduleImportJson(
      JSON.stringify({
        weeks: [
          {
            weekDate: "Week A",
            meetingDate: "2027-01-07",
            parts: [
              { section: "treasures", partNumber: 1, title: "Talk 1" },
              { section: "treasures", partNumber: 1, title: "Talk 2" },
            ],
          },
        ],
      }),
    );
    expect(dupPart.ok).toBe(false);
  });
});

describe("schedule-import actions", () => {
  it("rejects unauthenticated callers", async () => {
    const fake = makeFakeDb();
    const previewFn = previewScheduleImport as unknown as (
      ctx: { db: unknown; user: null },
      input: { scheduleJson: string },
    ) => Promise<unknown>;
    await expect(
      previewFn({ db: fake.db, user: null }, { scheduleJson: SAMPLE_PAYLOAD }),
    ).rejects.toThrow(/Sign in as an administrator/);
  });

  it("performs dry-run preview without modifying the database", async () => {
    const fake = makeFakeDb();
    const previewFn = previewScheduleImport as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: { scheduleJson: string },
    ) => Promise<{
      weeksToCreate: number;
      weeksToUpdate: number;
      partsToCreate: number;
      partsToUpdate: number;
    }>;

    const preview = await previewFn(
      { db: fake.db, user: { id: 7 } },
      { scheduleJson: SAMPLE_PAYLOAD },
    );

    expect(preview.weeksToCreate).toBe(1);
    expect(preview.weeksToUpdate).toBe(0);
    expect(preview.partsToCreate).toBe(2);
    expect(preview.partsToUpdate).toBe(0);
    expect(fake.weeks).toHaveLength(0);
    expect(fake.parts).toHaveLength(0);
    expect(fake.audits).toHaveLength(0);
  });

  it("requires confirmation before applying import", async () => {
    const fake = makeFakeDb();
    const applyFn = applyScheduleImport as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: { scheduleJson: string; confirmImport?: string },
    ) => Promise<unknown>;

    await expect(
      applyFn({ db: fake.db, user: { id: 7 } }, { scheduleJson: SAMPLE_PAYLOAD }),
    ).rejects.toThrow(/Confirm that you reviewed/);
  });

  it("idempotently upserts weeks and parts while preserving existing assignments and logging audit events", async () => {
    const fake = makeFakeDb();
    const previewFn = previewScheduleImport as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: { scheduleJson: string },
    ) => Promise<{
      weeksToCreate: number;
      weeksToUpdate: number;
      partsToCreate: number;
      partsToUpdate: number;
    }>;
    const applyFn = applyScheduleImport as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: { scheduleJson: string; confirmImport?: string },
    ) => Promise<{
      weeksCreated: number;
      weeksUpdated: number;
      partsCreated: number;
      partsUpdated: number;
    }>;

    const firstApply = await applyFn(
      { db: fake.db, user: { id: 7 } },
      { scheduleJson: SAMPLE_PAYLOAD, confirmImport: "on" },
    );
    expect(firstApply.weeksCreated).toBe(1);
    expect(firstApply.weeksUpdated).toBe(0);
    expect(firstApply.partsCreated).toBe(2);
    expect(firstApply.partsUpdated).toBe(0);

    // Simulate an admin assigning participants to the imported part.
    const ministryPart = fake.parts[1];
    expect(ministryPart).toBeDefined();
    if (ministryPart) {
      ministryPart.assignedParticipantId = 42;
      ministryPart.assistantParticipantId = 43;
    }

    const updatedPayload = JSON.stringify({
      weeks: [
        {
          weekDate: "JANUARY 4-10 (UPDATED)",
          meetingDate: "2027-01-07",
          weekendDate: "2027-01-10",
          bibleReading: "Genesis 1-3",
          parts: [
            { section: "treasures", partNumber: 1, title: "Treasures Talk Updated", duration: 10 },
            {
              section: "ministry",
              partNumber: 2,
              title: "Starting a Conversation",
              duration: 4,
              requiresAssistant: true,
            },
          ],
        },
      ],
    });

    const secondPreview = await previewFn(
      { db: fake.db, user: { id: 7 } },
      { scheduleJson: updatedPayload },
    );
    expect(secondPreview.weeksToCreate).toBe(0);
    expect(secondPreview.weeksToUpdate).toBe(1);
    expect(secondPreview.partsToCreate).toBe(0);
    expect(secondPreview.partsToUpdate).toBe(2);

    const secondApply = await applyFn(
      { db: fake.db, user: { id: 7 } },
      { scheduleJson: updatedPayload, confirmImport: "on" },
    );
    expect(secondApply.weeksCreated).toBe(0);
    expect(secondApply.weeksUpdated).toBe(1);
    expect(secondApply.partsCreated).toBe(0);
    expect(secondApply.partsUpdated).toBe(2);
    expect(fake.weeks).toHaveLength(1);
    expect(fake.parts).toHaveLength(2);
    expect(fake.weeks[0]?.weekDate).toBe("JANUARY 4-10 (UPDATED)");
    expect(fake.parts[1]?.duration).toBe(4);
    expect(fake.parts[1]?.assignedParticipantId).toBe(42);
    expect(fake.parts[1]?.assistantParticipantId).toBe(43);

    expect(fake.audits).toHaveLength(2);
    expect(fake.audits[1]?.action).toBe("schedule.bulk_imported");
    expect(fake.audits[1]?.summary).toContain("0 created/1 updated weeks");
    expect(fake.audits[1]?.summary).not.toContain("Genesis");
  });
});

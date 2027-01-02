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

import {
  UID_CHUNK_SIZE,
  WRITE_CHUNK_SIZE,
  applyScheduleImport,
  previewScheduleImport,
} from "../sp/schedule-import-actions";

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
    await expect(previewFn({ db: fake.db, user: null }, { scheduleJson: SAMPLE_PAYLOAD })).rejects.toThrow(
      /Sign in as an administrator/,
    );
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

  it("batches 52-week annual imports into 250-item parallel lookups and two-phase 25-wide bounded writes", async () => {
    const fake = makeInstrumentedFakeDb();
    const previewFn = previewScheduleImport as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: { scheduleJson: string },
    ) => Promise<{
      weekCount: number;
      partCount: number;
      weeksToCreate: number;
      weeksToUpdate: number;
      partsToCreate: number;
      partsToUpdate: number;
    }>;
    const applyFn = applyScheduleImport as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: { scheduleJson: string; confirmImport?: string },
    ) => Promise<{
      totalWeeks: number;
      totalParts: number;
      weeksCreated: number;
      weeksUpdated: number;
      partsCreated: number;
      partsUpdated: number;
    }>;

    const annualPayload = buildSchedulePayload(52, 14, "v1");

    // Dry-run preview: 1 parallel lookup wave (1 week chunk of 52 + 3 part chunks of 250/250/228).
    const preview = await previewFn(
      { db: fake.db, user: { id: 7 } },
      { scheduleJson: annualPayload },
    );
    expect(preview.weekCount).toBe(52);
    expect(preview.partCount).toBe(728);
    expect(preview.weeksToCreate).toBe(52);
    expect(preview.partsToCreate).toBe(728);
    expect(fake.metrics.weekLookupChunkSizes).toEqual([52]);
    expect(fake.metrics.partLookupChunkSizes).toEqual([250, 250, 228]);
    expect(fake.metrics.sequentialWaves).toBe(1);

    // Initial apply: 1 lookup wave + 3 Phase 1 week waves (25, 25, 2) + 30 Phase 2 part waves + 1 audit = 35 waves.
    fake.resetMetrics();
    const firstApply = await applyFn(
      { db: fake.db, user: { id: 7 } },
      { scheduleJson: annualPayload, confirmImport: "on" },
    );
    expect(firstApply).toEqual({
      totalWeeks: 52,
      totalParts: 728,
      weeksCreated: 52,
      weeksUpdated: 0,
      partsCreated: 728,
      partsUpdated: 0,
    });
    expect(UID_CHUNK_SIZE).toBe(250);
    expect(WRITE_CHUNK_SIZE).toBe(25);
    expect(fake.metrics.weekLookupChunkSizes).toEqual([52]);
    expect(fake.metrics.partLookupChunkSizes).toEqual([250, 250, 228]);
    expect(fake.metrics.maxWritesInFlight).toBe(25);
    expect(fake.metrics.partWriteStartedWhileWeekInFlight).toBe(false);
    expect(fake.metrics.weekWritesCompletedBeforeFirstPartWrite).toBe(52);
    expect(fake.metrics.sequentialWaves).toBe(35);
    expect(fake.weeks).toHaveLength(52);
    expect(fake.parts).toHaveLength(728);

    // Assign participants to every part and verify re-import preserves assignments.
    for (let i = 0; i < fake.parts.length; i += 1) {
      const part = fake.parts[i];
      if (part) {
        part.assignedParticipantId = 1000 + i;
        part.assistantParticipantId = 2000 + i;
      }
    }

    fake.resetMetrics();
    const updatedPayload = buildSchedulePayload(52, 14, "v2");
    const secondApply = await applyFn(
      { db: fake.db, user: { id: 7 } },
      { scheduleJson: updatedPayload, confirmImport: "on" },
    );
    expect(secondApply).toEqual({
      totalWeeks: 52,
      totalParts: 728,
      weeksCreated: 0,
      weeksUpdated: 52,
      partsCreated: 0,
      partsUpdated: 728,
    });
    expect(fake.metrics.maxWritesInFlight).toBe(25);
    expect(fake.metrics.partWriteStartedWhileWeekInFlight).toBe(false);
    expect(fake.metrics.weekWritesCompletedBeforeFirstPartWrite).toBe(52);
    expect(fake.metrics.sequentialWaves).toBe(35);
    for (let i = 0; i < fake.parts.length; i += 1) {
      const part = fake.parts[i];
      expect(part?.title).toContain("v2");
      expect(part?.assignedParticipantId).toBe(1000 + i);
      expect(part?.assistantParticipantId).toBe(2000 + i);
    }
  });

  it("reduces max-cap 52-week / 1,560-part import to 68 sequential waves", async () => {
    const fake = makeInstrumentedFakeDb();
    const applyFn = applyScheduleImport as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: { scheduleJson: string; confirmImport?: string },
    ) => Promise<{
      totalWeeks: number;
      totalParts: number;
      weeksCreated: number;
      partsCreated: number;
    }>;

    const maxCapPayload = buildSchedulePayload(MAX_IMPORT_WEEKS, MAX_IMPORT_PARTS_PER_WEEK, "cap");
    const result = await applyFn(
      { db: fake.db, user: { id: 7 } },
      { scheduleJson: maxCapPayload, confirmImport: "on" },
    );

    expect(result.totalWeeks).toBe(52);
    expect(result.totalParts).toBe(1560);
    expect(result.weeksCreated).toBe(52);
    expect(result.partsCreated).toBe(1560);
    expect(fake.metrics.weekLookupChunkSizes).toEqual([52]);
    expect(fake.metrics.partLookupChunkSizes).toEqual([250, 250, 250, 250, 250, 250, 60]);
    expect(fake.metrics.maxWritesInFlight).toBe(25);
    expect(fake.metrics.partWriteStartedWhileWeekInFlight).toBe(false);
    expect(fake.metrics.weekWritesCompletedBeforeFirstPartWrite).toBe(52);
    // 1 lookup wave + 3 Phase 1 waves + 63 Phase 2 waves + 1 audit = 68 sequential waves (down from 1,679).
    expect(fake.metrics.sequentialWaves).toBe(68);
  });

  it("skips meeting_parts lookups and Phase 2 waves when imported weeks have zero parts", async () => {
    const fake = makeInstrumentedFakeDb();
    const previewFn = previewScheduleImport as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: { scheduleJson: string },
    ) => Promise<{ weekCount: number; partCount: number }>;
    const applyFn = applyScheduleImport as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: { scheduleJson: string; confirmImport?: string },
    ) => Promise<{ weeksCreated: number; partsCreated: number }>;

    const zeroPartPayload = buildSchedulePayload(3, 0, "empty");
    const preview = await previewFn(
      { db: fake.db, user: { id: 7 } },
      { scheduleJson: zeroPartPayload },
    );
    expect(preview.weekCount).toBe(3);
    expect(preview.partCount).toBe(0);
    expect(fake.metrics.weekLookupChunkSizes).toEqual([3]);
    expect(fake.metrics.partLookupChunkSizes).toEqual([]);

    fake.resetMetrics();
    const applied = await applyFn(
      { db: fake.db, user: { id: 7 } },
      { scheduleJson: zeroPartPayload, confirmImport: "on" },
    );
    expect(applied.weeksCreated).toBe(3);
    expect(applied.partsCreated).toBe(0);
    expect(fake.metrics.partLookupChunkSizes).toEqual([]);
    expect(fake.metrics.partWrites).toBe(0);
    // 1 lookup wave + 1 Phase 1 wave + 1 audit = 3 sequential waves.
    expect(fake.metrics.sequentialWaves).toBe(3);
  });

  it("rejects before creating an audit event when a write chunk fails", async () => {
    const fake = makeInstrumentedFakeDb({ failOnPartWriteNumber: 30 });
    const applyFn = applyScheduleImport as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: { scheduleJson: string; confirmImport?: string },
    ) => Promise<unknown>;

    const payload = buildSchedulePayload(4, 10, "fail-test");
    await expect(
      applyFn({ db: fake.db, user: { id: 7 } }, { scheduleJson: payload, confirmImport: "on" }),
    ).rejects.toThrow(/Simulated part write failure/);

    expect(fake.audits).toHaveLength(0);
  });

  it("maintains multi-chunk lookup parity between preview and apply for partial overlaps", async () => {
    const fake = makeInstrumentedFakeDb();
    const previewFn = previewScheduleImport as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: { scheduleJson: string },
    ) => Promise<{
      weekCount: number;
      partCount: number;
      weeksToCreate: number;
      weeksToUpdate: number;
      partsToCreate: number;
      partsToUpdate: number;
    }>;
    const applyFn = applyScheduleImport as unknown as (
      ctx: { db: unknown; user: { id: number } },
      input: { scheduleJson: string; confirmImport?: string },
    ) => Promise<{
      totalWeeks: number;
      totalParts: number;
      weeksCreated: number;
      weeksUpdated: number;
      partsCreated: number;
      partsUpdated: number;
    }>;

    // Seed 10 weeks x 15 parts = 150 existing parts (more than 25 parts).
    const initialPayload = buildSchedulePayload(10, 15, "seed");
    const seeded = await applyFn(
      { db: fake.db, user: { id: 7 } },
      { scheduleJson: initialPayload, confirmImport: "on" },
    );
    expect(seeded.weeksCreated).toBe(10);
    expect(seeded.partsCreated).toBe(150);

    // Assign a participant on an existing part to verify preservation during partial-overlap apply.
    const existingPart = fake.parts[0];
    expect(existingPart).toBeDefined();
    if (existingPart) {
      existingPart.assignedParticipantId = 77;
    }

    // Import 20 weeks x 15 parts = 300 parts (2 chunks: 250 + 50), overlapping the first 10 weeks.
    const expandedPayload = buildSchedulePayload(20, 15, "expanded");

    fake.resetMetrics();
    const preview = await previewFn(
      { db: fake.db, user: { id: 7 } },
      { scheduleJson: expandedPayload },
    );
    expect(preview).toEqual({
      weekCount: 20,
      partCount: 300,
      weeksToCreate: 10,
      weeksToUpdate: 10,
      partsToCreate: 150,
      partsToUpdate: 150,
      weeks: expect.any(Array),
    });
    expect(fake.metrics.weekLookupChunkSizes).toEqual([20]);
    expect(fake.metrics.weekLookupLimits).toEqual([20]);
    expect(fake.metrics.partLookupChunkSizes).toEqual([250, 50]);
    expect(fake.metrics.partLookupLimits).toEqual([250, 50]);
    expect(fake.metrics.sequentialWaves).toBe(1);

    fake.resetMetrics();
    const applied = await applyFn(
      { db: fake.db, user: { id: 7 } },
      { scheduleJson: expandedPayload, confirmImport: "on" },
    );
    expect(applied).toEqual({
      totalWeeks: preview.weekCount,
      totalParts: preview.partCount,
      weeksCreated: preview.weeksToCreate,
      weeksUpdated: preview.weeksToUpdate,
      partsCreated: preview.partsToCreate,
      partsUpdated: preview.partsToUpdate,
    });
    expect(fake.metrics.weekLookupChunkSizes).toEqual([20]);
    expect(fake.metrics.weekLookupLimits).toEqual([20]);
    expect(fake.metrics.partLookupChunkSizes).toEqual([250, 50]);
    expect(fake.metrics.partLookupLimits).toEqual([250, 50]);
    expect(fake.weeks).toHaveLength(20);
    expect(fake.parts).toHaveLength(300);
    expect(fake.parts[0]?.assignedParticipantId).toBe(77);
  });
});

function buildSchedulePayload(weekCount: number, partsPerWeek: number, label: string): string {
  const start = new Date("2027-01-07T00:00:00Z");
  const weeks = Array.from({ length: weekCount }, (_, weekIndex) => {
    const meetingDateObj = new Date(start.getTime() + weekIndex * 7 * 86400 * 1000);
    const meetingDate = meetingDateObj.toISOString().slice(0, 10);
    const parts = Array.from({ length: partsPerWeek }, (_, partIndex) => ({
      section: partIndex % 3 === 0 ? "treasures" : partIndex % 3 === 1 ? "ministry" : "living",
      partNumber: partIndex + 1,
      title: `Week ${String(weekIndex + 1)} Part ${String(partIndex + 1)} (${label})`,
      duration: 5,
    }));
    return {
      weekDate: `WEEK ${String(weekIndex + 1)} (${label})`,
      meetingDate,
      bibleReading: `Psalm ${String(weekIndex + 1)}`,
      parts,
    };
  });
  return JSON.stringify({ weeks });
}

function makeInstrumentedFakeDb(options?: { failOnPartWriteNumber?: number }) {
  const weeks: FakeWeekRow[] = [];
  const parts: FakePartRow[] = [];
  const audits: FakeAuditRow[] = [];
  let nextWeekId = 1;
  let nextPartId = 1;
  let nextAuditId = 1;

  let activeOps = 0;
  let writesInFlight = 0;
  let weekWritesInFlight = 0;
  let weekWritesCompleted = 0;
  let partWriteCounter = 0;

  const metrics = {
    sequentialWaves: 0,
    maxWritesInFlight: 0,
    weekLookupChunkSizes: [] as number[],
    weekLookupLimits: [] as (number | undefined)[],
    partLookupChunkSizes: [] as number[],
    partLookupLimits: [] as (number | undefined)[],
    partWrites: 0,
    partWriteStartedWhileWeekInFlight: false,
    weekWritesCompletedBeforeFirstPartWrite: null as number | null,
  };

  const resetMetrics = () => {
    metrics.sequentialWaves = 0;
    metrics.maxWritesInFlight = 0;
    metrics.weekLookupChunkSizes = [];
    metrics.weekLookupLimits = [];
    metrics.partLookupChunkSizes = [];
    metrics.partLookupLimits = [];
    metrics.partWrites = 0;
    metrics.partWriteStartedWhileWeekInFlight = false;
    metrics.weekWritesCompletedBeforeFirstPartWrite = null;
    weekWritesCompleted = 0;
    partWriteCounter = 0;
  };

  const runOp = async <T>(fn: () => T): Promise<T> => {
    if (activeOps === 0) {
      metrics.sequentialWaves += 1;
    }
    activeOps += 1;
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return fn();
    } finally {
      activeOps -= 1;
    }
  };

  const runWeekWrite = async <T>(fn: () => T): Promise<T> => {
    writesInFlight += 1;
    weekWritesInFlight += 1;
    if (writesInFlight > metrics.maxWritesInFlight) {
      metrics.maxWritesInFlight = writesInFlight;
    }
    try {
      const result = await runOp(fn);
      weekWritesCompleted += 1;
      return result;
    } finally {
      weekWritesInFlight -= 1;
      writesInFlight -= 1;
    }
  };

  const runPartWrite = async <T>(fn: () => T): Promise<T> => {
    if (metrics.weekWritesCompletedBeforeFirstPartWrite === null) {
      metrics.weekWritesCompletedBeforeFirstPartWrite = weekWritesCompleted;
    }
    if (weekWritesInFlight > 0) {
      metrics.partWriteStartedWhileWeekInFlight = true;
    }
    writesInFlight += 1;
    metrics.partWrites += 1;
    partWriteCounter += 1;
    const writeNumber = partWriteCounter;
    if (writesInFlight > metrics.maxWritesInFlight) {
      metrics.maxWritesInFlight = writesInFlight;
    }
    try {
      return await runOp(() => {
        if (options?.failOnPartWriteNumber === writeNumber) {
          throw new Error("Simulated part write failure");
        }
        return fn();
      });
    } finally {
      writesInFlight -= 1;
    }
  };

  return {
    weeks,
    parts,
    audits,
    metrics,
    resetMetrics,
    db: {
      system: {
        meeting_weeks: {
          async list(opts: { where?: { weekUid?: { in?: string[] } }; limit?: number }) {
            const ids = opts.where?.weekUid?.in;
            metrics.weekLookupChunkSizes.push(ids ? ids.length : 0);
            metrics.weekLookupLimits.push(opts.limit);
            return runOp(() => {
              if (!ids) return [...weeks];
              return weeks.filter((w) => ids.includes(w.weekUid));
            });
          },
          async create(row: Omit<FakeWeekRow, "id">) {
            return runWeekWrite(() => {
              const created = { ...row, id: nextWeekId };
              nextWeekId += 1;
              weeks.push(created);
              return created;
            });
          },
          async update(id: number, patch: Partial<FakeWeekRow>) {
            return runWeekWrite(() => {
              const idx = weeks.findIndex((w) => w.id === id);
              if (idx >= 0 && weeks[idx]) {
                weeks[idx] = { ...weeks[idx], ...patch };
                return weeks[idx];
              }
              return null;
            });
          },
        },
        meeting_parts: {
          async list(opts: { where?: { partUid?: { in?: string[] } }; limit?: number }) {
            const ids = opts.where?.partUid?.in;
            metrics.partLookupChunkSizes.push(ids ? ids.length : 0);
            metrics.partLookupLimits.push(opts.limit);
            return runOp(() => {
              if (!ids) return [...parts];
              return parts.filter((p) => ids.includes(p.partUid));
            });
          },
          async create(row: Omit<FakePartRow, "id">) {
            return runPartWrite(() => {
              const created = { ...row, id: nextPartId };
              nextPartId += 1;
              parts.push(created);
              return created;
            });
          },
          async update(id: number, patch: Partial<FakePartRow>) {
            return runPartWrite(() => {
              const idx = parts.findIndex((p) => p.id === id);
              if (idx >= 0 && parts[idx]) {
                parts[idx] = { ...parts[idx], ...patch };
                return parts[idx];
              }
              return null;
            });
          },
        },
        audit_events: {
          async create(row: Omit<FakeAuditRow, "id">) {
            return runOp(() => {
              const created = { ...row, id: nextAuditId };
              nextAuditId += 1;
              audits.push(created);
              return created;
            });
          },
        },
      },
    },
  };
}

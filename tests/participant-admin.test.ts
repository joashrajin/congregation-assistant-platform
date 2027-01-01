import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultPlanForParticipant } from "../sp/lib/mobile-auth";
import { deleteParticipant, updateParticipant } from "../sp/workspace-actions";

type Row = Record<string, unknown> & { id: number };
type Tables = Record<string, Row[]>;
type Action = (ctx: unknown, input: unknown) => Promise<Record<string, unknown>>;

const runUpdate = updateParticipant as unknown as Action;
const runDelete = deleteParticipant as unknown as Action;

/** Every column that references a participant, read from the schema: [table, column, required]. */
function participantReferences(): [string, string, boolean][] {
  const source = readFileSync(resolve(process.cwd(), "sp/schema.ts"), "utf8");
  const found: [string, string, boolean][] = [];
  for (const block of source.split(/^export const /m).slice(1)) {
    const table = /^\w+/.exec(block)?.[0] ?? "";
    for (const m of block.matchAll(/(\w+): f\.ref\(participants\)(\.optional\(\))?/g)) {
      found.push([table, m[1] ?? "", m[2] === undefined]);
    }
  }
  return found;
}

const REFERENCES = participantReferences();

/** A database that refuses to purge a participant somebody still references, as MySQL does. */
function createDb(seed: Tables) {
  const tables: Tables = structuredClone(seed);
  const table = (name: string) => {
    tables[name] ??= [];
    const rows = tables[name];
    return {
      get: async (id: number) => rows.find((r) => r.id === id) ?? null,
      list: async (q: { where?: Record<string, unknown>; limit?: number; offset?: number } = {}) => {
        const where = Object.entries(q.where ?? {});
        const start = q.offset ?? 0;
        return rows
          .filter((r) => where.every(([k, v]) => r[k] === v))
          .slice(start, start + (q.limit ?? rows.length));
      },
      create: async (data: Record<string, unknown>) => {
        const row = { id: 9000 + rows.length, ...data } as Row;
        rows.push(row);
        return row;
      },
      update: async (id: number, patch: Record<string, unknown>) => {
        const row = rows.find((r) => r.id === id);
        if (!row) throw new Error(`Missing ${name}#${id}`);
        return Object.assign(row, patch);
      },
      purge: async (id: number) => {
        if (name === "participants") {
          for (const [other, column, required] of REFERENCES) {
            if (required && (tables[other] ?? []).some((r) => r[column] === id)) {
              throw new Error(`Foreign key: ${other}.${column}`);
            }
          }
        }
        const index = rows.findIndex((r) => r.id === id);
        if (index < 0) throw new Error(`Missing ${name}#${id}`);
        rows.splice(index, 1);
      },
    };
  };
  return { tables, system: new Proxy({}, { get: (_t, name: string) => table(name) }) };
}

const ctx = (db: unknown) => ({ db, user: { id: 1, role: "admin" } });

const person = (id: number, roleKind = "publisher"): Row => ({
  id,
  participantUid: `person-uid-${id}`,
  displayName: `Person ${id}`,
  groupLabel: "Group 1",
  roleKind,
  active: true,
});

function device(id: number, participantId: number, roleKind: string, platform: "android" | "web"): Row {
  const plan = defaultPlanForParticipant(roleKind, platform);
  return {
    id,
    deviceUid: `device-uid-${id}`,
    participantId,
    platform,
    mode: plan.mode,
    scopesJson: JSON.stringify(plan.scopes),
    revokedAt: null,
  };
}

function grant(id: number, participantId: number, roleKind: string): Row {
  const plan = defaultPlanForParticipant(roleKind, "android");
  return {
    id,
    participantId,
    clientType: "android",
    mode: plan.mode,
    scopesJson: JSON.stringify(plan.scopes),
    consumedAt: null,
    revokedAt: null,
  };
}

describe("updateParticipant", () => {
  const edit = { participantId: 1, displayName: " Alex Rivera ", groupLabel: "", roleKind: "elder" };

  it("saves the name, group and role, and keeps names out of the audit log", async () => {
    const db = createDb({ participants: [person(1)] });
    await runUpdate(ctx(db), edit);
    expect(db.tables.participants?.[0]).toMatchObject({
      displayName: "Alex Rivera",
      groupLabel: null,
      roleKind: "elder",
    });
    expect(JSON.stringify(db.tables.audit_events)).not.toContain("Alex");
  });

  it("revokes administrator devices and unused codes when the role loses that access", async () => {
    const db = createDb({
      participants: [person(1, "coordinator"), person(2, "coordinator")],
      mobile_devices: [device(10, 1, "coordinator", "android"), device(11, 2, "coordinator", "web")],
      mobile_pairing_grants: [grant(20, 1, "coordinator"), grant(21, 2, "coordinator")],
      push_subscriptions: [{ id: 30, deviceUid: "device-uid-10", participantId: 1 }],
    });
    const result = await runUpdate(ctx(db), { ...edit, roleKind: "publisher" });
    expect(result.revokedDevices).toBe(1);
    expect(db.tables.mobile_devices?.map((d) => d.revokedAt !== null)).toEqual([true, false]);
    expect(db.tables.mobile_pairing_grants?.map((g) => g.revokedAt !== null)).toEqual([true, false]);
    expect(db.tables.push_subscriptions).toEqual([]);
  });

  it("revokes a Coordinator's device when he becomes Secretary, who has fewer rights", async () => {
    const db = createDb({
      participants: [person(1, "coordinator")],
      mobile_devices: [device(10, 1, "coordinator", "android")],
    });
    expect((await runUpdate(ctx(db), { ...edit, roleKind: "secretary" })).revokedDevices).toBe(1);
  });

  it("keeps devices connected when the role stays or gains access", async () => {
    for (const roleKind of ["publisher", "elder", "coordinator"]) {
      const db = createDb({
        participants: [person(1)],
        mobile_devices: [device(10, 1, "publisher", "android"), device(11, 1, "publisher", "web")],
      });
      expect((await runUpdate(ctx(db), { ...edit, roleKind })).revokedDevices).toBe(0);
    }
  });

  it("refuses invalid details and people who do not exist, and changes nothing", async () => {
    const db = createDb({ participants: [person(1)] });
    await expect(runUpdate(ctx(db), { ...edit, displayName: "A" })).rejects.toMatchObject({ status: 422 });
    await expect(runUpdate(ctx(db), { ...edit, roleKind: "admin" })).rejects.toMatchObject({ status: 422 });
    await expect(runUpdate(ctx(db), { ...edit, participantId: 5 })).rejects.toMatchObject({ status: 404 });
    await expect(runUpdate({ db, user: null }, edit)).rejects.toMatchObject({ status: 401 });
    expect(db.tables.participants).toEqual([person(1)]);
  });
});

describe("deleteParticipant", () => {
  const confirmed = { participantId: 1, confirmDelete: "on" };

  // Tables whose rows are congregation records: they block the deletion.
  const HISTORY: [string, Record<string, unknown>][] = [
    ["meeting_parts", { assignedParticipantId: 1 }],
    ["meeting_parts", { assistantParticipantId: 1 }],
    ["service_reports", { participantId: 1 }],
    ["public_talks", { chairmanParticipantId: 1 }],
    ["public_talks", { watchtowerReaderParticipantId: 1 }],
    ["public_talks", { hospitalityHostParticipantId: 1 }],
    ["away_talks", { speakerParticipantId: 1 }],
    ["field_service_dates", { conductorParticipantId: 1 }],
    ["group_visits", { overseerParticipantId: 1 }],
    ["shepherding_calls", { participantId: 1 }],
    ["territories", { assigneeParticipantId: 1 }],
    ["emergency_families", { memberParticipantUidsJson: '["person-uid-1"]' }],
    ["emergency_deletion_requests", { requestedByParticipantId: 1, status: "open" }],
  ];

  it.each(HISTORY)("refuses while %s has %o, and changes nothing", async (name, columns) => {
    const seed: Tables = { participants: [person(1)], [name]: [{ id: 50, ...columns }] };
    const db = createDb(seed);
    await expect(runDelete(ctx(db), confirmed)).rejects.toMatchObject({
      status: 409,
      code: "participant_has_history",
    });
    expect(db.tables.participants).toEqual(seed.participants);
    expect(db.tables[name]).toEqual(seed[name]);
  });

  it("finds a family member beyond the first page of families", async () => {
    const families = Array.from({ length: 205 }, (_, i) => ({
      id: i + 1,
      memberParticipantUidsJson: i === 204 ? '["person-uid-1"]' : "[]",
    }));
    const db = createDb({ participants: [person(1)], emergency_families: families });
    await expect(runDelete(ctx(db), confirmed)).rejects.toMatchObject({ status: 409 });
  });

  it("deletes all personal rows of this person only, also more than one page of them", async () => {
    const history = new Set(HISTORY.map(([name]) => name));
    const personal = REFERENCES.filter(([name, , required]) => required && !history.has(name));
    expect(personal.length).toBeGreaterThan(8);
    const seed: Tables = {
      participants: [person(1), person(2)],
      mobile_request_nonces: [
        { id: 1, deviceUid: "device-uid-10" },
        { id: 2, deviceUid: "device-uid-11" },
      ],
      public_witnessing_bookings: [
        { id: 1, participantUid: "person-uid-1" },
        { id: 2, participantUid: "person-uid-2" },
      ],
      emergency_deletion_requests: [
        { id: 1, requestedByParticipantId: 1, status: "resolved_deleted" },
        { id: 2, requestedByParticipantId: 2, status: "open" },
      ],
      service_reports: [{ id: 1, participantId: 2, submittedByParticipantId: 1 }],
    };
    for (const [name, column] of personal) {
      seed[name] = [
        { id: 1, [column]: 1, deviceUid: "device-uid-10" },
        { id: 2, [column]: 2, deviceUid: "device-uid-11" },
      ];
    }
    for (let i = 0; i < 405; i += 1) seed.mobile_notifications?.push({ id: 100 + i, participantId: 1 });

    const db = createDb(seed);
    await expect(runDelete(ctx(db), confirmed)).resolves.toMatchObject({ ok: true });

    expect(db.tables.participants?.map((p) => p.id)).toEqual([2]);
    for (const name of [
      ...personal.map(([table]) => table),
      "mobile_request_nonces",
      "public_witnessing_bookings",
      "emergency_deletion_requests",
    ]) {
      expect(db.tables[name]?.map((r) => r.id), name).toEqual([2]);
    }
    expect(db.tables.service_reports).toEqual([{ id: 1, participantId: 2, submittedByParticipantId: null }]);
    expect(JSON.stringify(db.tables.audit_events)).not.toContain("Person 1");
  });

  it("needs a confirmation, an administrator and an existing person", async () => {
    const db = createDb({ participants: [person(1)] });
    await expect(runDelete(ctx(db), { participantId: 1 })).rejects.toMatchObject({ status: 422 });
    await expect(runDelete({ db, user: null }, confirmed)).rejects.toMatchObject({ status: 401 });
    await expect(runDelete(ctx(db), { ...confirmed, participantId: 7 })).rejects.toMatchObject({ status: 404 });
    expect(db.tables.participants).toEqual([person(1)]);
  });
});

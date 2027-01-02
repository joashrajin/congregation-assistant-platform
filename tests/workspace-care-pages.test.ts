import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SHEPHERDING_NOTE_PURPOSE,
  decryptProtectedText,
  encryptProtectedText,
} from "../sp/lib/mobile-care-and-witnessing";

interface VNode {
  type: string | symbol | ((props: Record<string, unknown>) => unknown);
  props: Record<string, unknown>;
}

const FRAGMENT = Symbol("Fragment");

function h(
  type: VNode["type"],
  props: Record<string, unknown> | null,
  ...children: unknown[]
): VNode {
  return {
    type,
    props: {
      ...(props ?? {}),
      children: children.length === 1 ? children[0] : children,
    },
  };
}

interface FormStateEntry {
  pending: boolean;
  error: { code: string; message: string; fields: Record<string, string> } | null;
  result: unknown;
  values: Record<string, string>;
}

const formStates = new Map<unknown, FormStateEntry>();
const VOID_TAGS = new Set(["input", "br", "hr", "img", "meta", "link"]);

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderToHtml(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") {
    return "";
  }
  if (typeof node === "string" || typeof node === "number") {
    return escapeHtml(String(node));
  }
  if (Array.isArray(node)) {
    return node.map((child) => renderToHtml(child)).join("");
  }
  const vnode = node as VNode;
  if (vnode.type === FRAGMENT) {
    return renderToHtml(vnode.props.children);
  }
  if (typeof vnode.type === "function") {
    return renderToHtml(vnode.type(vnode.props));
  }
  const tag = String(vnode.type);
  let attrs = "";
  for (const [rawKey, rawVal] of Object.entries(vnode.props)) {
    if (
      rawKey === "children" ||
      rawKey === "key" ||
      rawVal === undefined ||
      rawVal === null ||
      rawVal === false
    ) {
      continue;
    }
    const key =
      rawKey === "className"
        ? "class"
        : rawKey === "htmlFor"
          ? "for"
          : rawKey === "defaultValue"
            ? "value"
            : rawKey === "defaultChecked"
              ? "checked"
              : rawKey;
    if (key === "style") continue;
    if (rawVal === true) {
      attrs += ` ${key}`;
    } else {
      attrs += ` ${key}="${escapeHtml(String(rawVal))}"`;
    }
  }
  if (VOID_TAGS.has(tag)) {
    return `<${tag}${attrs}>`;
  }
  return `<${tag}${attrs}>${renderToHtml(vnode.props.children)}</${tag}>`;
}

vi.mock("spacepress", () => ({
  mutation: (_opts: unknown, handler: unknown) => handler,
}));

vi.mock("spacepress/server", () => ({
  HttpError: class HttpError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  },
}));

vi.mock("spacepress/app", () => ({
  Link: (props: Record<string, unknown>) => h("a", { href: props.href }, props.children),
  useFormState: (action: unknown): FormStateEntry =>
    formStates.get(action) ?? { pending: false, error: null, result: null, values: {} },
}));

type ActionFn = (ctx: { db: MockDb; user: { id: number; name: string } | null }, input: unknown) => Promise<unknown>;

interface CareActionsModule {
  createWitnessingShift: ActionFn;
  deleteWitnessingShift: ActionFn;
  cancelWitnessingBooking: ActionFn;
  createShepherdingCall: ActionFn;
  deleteShepherdingCall: ActionFn;
  setShepherdingCallPerson: ActionFn;
  resolveEmergencyDeletionRequest: ActionFn;
  decideNoticeProposal: ActionFn;
  markAssignmentNoticeHandled: ActionFn;
  removeAwayDate: ActionFn;
}

type MockRow = Record<string, unknown> & { id: number };

class MockTable {
  rows: MockRow[] = [];
  nextId = 1;
  deletedIds: number[] = [];
  listCalls: Array<{
    where?: Record<string, unknown>;
    limit?: number;
    columns?: Record<string, boolean>;
    bytes: number;
  }> = [];
  getCalls: Array<{ id: number; columns?: Record<string, boolean>; bytes: number }> = [];

  constructor(seed: MockRow[] = []) {
    this.rows = seed.map((r) => ({ ...r }));
    const maxId = seed.reduce((m, r) => (r.id > m ? r.id : m), 0);
    this.nextId = maxId + 1;
  }

  private projectRow(row: MockRow, columns?: Record<string, boolean>): MockRow {
    if (!columns) return { ...row };
    const entries = Object.entries(columns);
    const hasTrue = entries.some(([, v]) => v === true);
    const out: Record<string, unknown> = {};
    if (hasTrue) {
      for (const [k, v] of entries) {
        if (v === true && k in row) out[k] = row[k];
      }
    } else {
      for (const [k, v] of Object.entries(row)) {
        if (columns[k] !== false) out[k] = v;
      }
    }
    return out as MockRow;
  }

  async list(opts?: {
    where?: Record<string, unknown>;
    limit?: number;
    columns?: Record<string, boolean>;
  }): Promise<MockRow[]> {
    let items = [...this.rows];
    if (opts?.where) {
      for (const [k, v] of Object.entries(opts.where)) {
        if (v !== null && typeof v === "object" && !Array.isArray(v)) {
          const ops = v as Record<string, unknown>;
          if ("in" in ops && Array.isArray(ops.in)) {
            const allowed = ops.in;
            items = items.filter((r) => allowed.includes(r[k]));
            continue;
          }
          if (ops.isNull === true) {
            items = items.filter((r) => r[k] === null || r[k] === undefined);
            continue;
          }
        }
        items = items.filter((r) => r[k] === v);
      }
    }
    if (opts?.limit !== undefined) {
      items = items.slice(0, opts.limit);
    }
    const projected = items.map((r) => this.projectRow(r, opts?.columns));
    this.listCalls.push({
      where: opts?.where,
      limit: opts?.limit,
      columns: opts?.columns,
      bytes: Buffer.byteLength(JSON.stringify(projected), "utf8"),
    });
    return projected;
  }

  async get(id: number, opts?: { columns?: Record<string, boolean> }): Promise<MockRow | null> {
    const found = this.rows.find((r) => r.id === id) ?? null;
    const projected = found ? this.projectRow(found, opts?.columns) : null;
    this.getCalls.push({
      id,
      columns: opts?.columns,
      bytes: Buffer.byteLength(JSON.stringify(projected), "utf8"),
    });
    return projected;
  }

  async create(data: Record<string, unknown>): Promise<MockRow> {
    const row: MockRow = { id: this.nextId, ...data };
    this.nextId += 1;
    this.rows.push(row);
    return { ...row };
  }

  async update(id: number, data: Record<string, unknown>): Promise<MockRow> {
    const idx = this.rows.findIndex((r) => r.id === id);
    if (idx === -1) throw new Error(`Row ${id} not found`);
    const updated: MockRow = { ...this.rows[idx], ...data, id };
    this.rows[idx] = updated;
    return { ...updated };
  }

  async purge(id: number): Promise<void> {
    this.deletedIds.push(id);
    this.rows = this.rows.filter((r) => r.id !== id);
  }
}

interface MockDb {
  system: {
    audit_events: MockTable;
    public_witnessing_shifts: MockTable;
    public_witnessing_bookings: MockTable;
    participants: MockTable;
    shepherding_calls: MockTable;
    emergency_families: MockTable;
    emergency_deletion_requests: MockTable;
    notice_proposals: MockTable;
    notices: MockTable;
    assignment_notices: MockTable;
    away_dates: MockTable;
  };
}

function makeDb(overrides: Partial<MockDb["system"]> = {}): MockDb {
  return {
    system: {
      audit_events: overrides.audit_events ?? new MockTable(),
      public_witnessing_shifts: overrides.public_witnessing_shifts ?? new MockTable(),
      public_witnessing_bookings: overrides.public_witnessing_bookings ?? new MockTable(),
      participants: overrides.participants ?? new MockTable(),
      shepherding_calls: overrides.shepherding_calls ?? new MockTable(),
      emergency_families: overrides.emergency_families ?? new MockTable(),
      emergency_deletion_requests: overrides.emergency_deletion_requests ?? new MockTable(),
      notice_proposals: overrides.notice_proposals ?? new MockTable(),
      notices: overrides.notices ?? new MockTable(),
      assignment_notices: overrides.assignment_notices ?? new MockTable(),
      away_dates: overrides.away_dates ?? new MockTable(),
    },
  };
}

const ADMIN_USER = { id: 7, name: "Coordinator Admin" };

async function loadPageFn(relPath: string): Promise<(props: { db: MockDb }) => Promise<unknown>> {
  const fullPath = resolve(process.cwd(), relPath);
  const source = readFileSync(fullPath, "utf8");
  const transformed = await transformWithOxc(source, fullPath, {
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .replace(/export\s+const\s+\w+\s*=\s*[\s\S]*?;/g, "")
    .replace("export default async function ", "async function ");

  const careActions = await import("../sp/care-actions");
  const cryptoLib = await import("../sp/lib/crypto");
  const careWitnessing = await import("../sp/lib/mobile-care-and-witnessing");
  const requestsLib = await import("../sp/lib/mobile-requests");
  const lookupLib = await import("../sp/lib/participant-lookup");
  const witnessingBookingsLib = await import("../sp/lib/witnessing-bookings");

  const fnNameMatch = /async function (\w+)/.exec(body);
  const fnName = fnNameMatch?.[1] ?? "Page";

  const factory = new Function(
    "__h",
    "__Fragment",
    "AppShell",
    "CardHeader",
    "Link",
    "useFormState",
    "WorkspaceSubnav",
    "createWitnessingShift",
    "deleteWitnessingShift",
    "cancelWitnessingBooking",
    "createShepherdingCall",
    "deleteShepherdingCall",
    "setShepherdingCallPerson",
    "resolveEmergencyDeletionRequest",
    "decideNoticeProposal",
    "markAssignmentNoticeHandled",
    "removeAwayDate",
    "readValidConfiguredKeys",
    "SHEPHERDING_NOTE_PURPOSE",
    "decryptProtectedText",
    "parseStringListJson",
    "indexParticipantsById",
    "lookupParticipantDisplayName",
    "getMergedShiftBookedParticipants",
    "loadWitnessingBookingsByShift",
    "participantUidKey",
    `${body}\nreturn ${fnName};`,
  );

  return factory(
    h,
    FRAGMENT,
    (props: Record<string, unknown>) => h(FRAGMENT, null, props.children),
    (props: Record<string, unknown>) =>
      h(
        "div",
        { className: "card-header" },
        h(
          "div",
          { className: "card-header-main" },
          h(
            "div",
            { className: "card-header-title-row" },
            h(
              props.headingLevel === 2 ? "h2" : props.headingLevel === 4 ? "h4" : "h3",
              null,
              props.title,
            ),
            props.badges ? h("div", { className: "card-header-badges" }, props.badges) : null,
          ),
          props.subtitle
            ? h("p", { className: "eyebrow-note card-header-subtitle" }, props.subtitle)
            : null,
        ),
        props.actions ? h("div", { className: "card-header-actions" }, props.actions) : null,
      ),
    (props: Record<string, unknown>) => h("a", { href: props.href }, props.children),
    (action: unknown) =>
      formStates.get(action) ?? { pending: false, error: null, result: null, values: {} },
    (props: Record<string, unknown>) =>
      h(
        "nav",
        { className: "subnav-pills", "data-active": props.active },
        h("a", { href: "/workspace" }, "People & settings"),
      ),
    careActions.createWitnessingShift,
    careActions.deleteWitnessingShift,
    careActions.cancelWitnessingBooking,
    careActions.createShepherdingCall,
    careActions.deleteShepherdingCall,
    careActions.setShepherdingCallPerson,
    careActions.resolveEmergencyDeletionRequest,
    careActions.decideNoticeProposal,
    careActions.markAssignmentNoticeHandled,
    careActions.removeAwayDate,
    cryptoLib.readValidConfiguredKeys,
    careWitnessing.SHEPHERDING_NOTE_PURPOSE,
    careWitnessing.decryptProtectedText,
    requestsLib.parseStringListJson,
    lookupLib.indexParticipantsById,
    lookupLib.lookupParticipantDisplayName,
    witnessingBookingsLib.getMergedShiftBookedParticipants,
    witnessingBookingsLib.loadWitnessingBookingsByShift,
    witnessingBookingsLib.participantUidKey,
  ) as (props: { db: MockDb }) => Promise<unknown>;
}

describe("sp/care-actions.ts and workspace care/witnessing/requests pages", () => {
  let actions: CareActionsModule;
  const origDataKey = process.env.CLM_DATA_KEY;
  const origTokenKey = process.env.CLM_TOKEN_KEY;

  beforeAll(async () => {
    actions = (await import("../sp/care-actions")) as unknown as CareActionsModule;
  });

  beforeEach(() => {
    formStates.clear();
    delete process.env.CLM_DATA_KEY;
    delete process.env.CLM_TOKEN_KEY;
  });

  afterEach(() => {
    if (origDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = origDataKey;
    if (origTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = origTokenKey;
  });

  function setValidKeys(): void {
    process.env.CLM_DATA_KEY = randomBytes(32).toString("hex");
    process.env.CLM_TOKEN_KEY = randomBytes(32).toString("hex");
  }

  it("creates, cancels booking on, and deletes a public witnessing shift without PII in audit logs", async () => {
    const db = makeDb();
    const created = (await actions.createWitnessingShift(
      { db, user: ADMIN_USER },
      {
        shiftDate: "2027-01-15",
        startTime: "09:00",
        endTime: "11:00",
        locationLabel: "Harbour Promenade",
        capacity: "2",
      },
    )) as { ok: boolean; shiftUid: string };

    expect(created.ok).toBe(true);
    expect(db.system.public_witnessing_shifts.rows).toHaveLength(1);

    // Seed bookings on the shift
    await db.system.public_witnessing_bookings.create({
      shiftUid: created.shiftUid,
      slotIndex: 0,
      participantUid: "part_alice_1234",
      bookedAt: "2027-01-10T09:00:00.000Z",
    });
    await db.system.public_witnessing_bookings.create({
      shiftUid: created.shiftUid,
      slotIndex: 1,
      participantUid: "part_bob_5678",
      bookedAt: "2027-01-10T09:05:00.000Z",
    });

    const cancelled = (await actions.cancelWitnessingBooking(
      { db, user: ADMIN_USER },
      { shiftUid: created.shiftUid, participantUid: "part_alice_1234" },
    )) as { ok: boolean; bookedCount: number };
    expect(cancelled.ok).toBe(true);
    expect(cancelled.bookedCount).toBe(1);
    expect(db.system.public_witnessing_bookings.rows).toHaveLength(1);
    expect(db.system.public_witnessing_bookings.rows[0]!.participantUid).toBe("part_bob_5678");

    await actions.deleteWitnessingShift(
      { db, user: ADMIN_USER },
      { shiftUid: created.shiftUid },
    );
    expect(db.system.public_witnessing_shifts.rows).toHaveLength(0);
    expect(db.system.public_witnessing_bookings.rows).toHaveLength(0);

    const summaries = db.system.audit_events.rows.map((r) => String(r.summary)).join(" ");
    expect(summaries).not.toContain("Harbour Promenade");
    expect(summaries).not.toContain("part_alice_1234");
    expect(summaries).not.toContain("Coordinator Admin");
  });

  it("fails closed when CLM_DATA_KEY is unset and refuses to store unencrypted shepherding notes", async () => {
    const db = makeDb();
    await expect(
      actions.createShepherdingCall(
        { db, user: ADMIN_USER },
        {
          scheduledDate: "2027-01-20",
          elderOneName: "Elder Alpha",
          notes: "Very sensitive pastoral note",
        },
      ),
    ).rejects.toThrow(/Encryption keys must be configured/);

    expect(db.system.shepherding_calls.rows).toHaveLength(0);
    expect(db.system.audit_events.rows).toHaveLength(0);
  });

  it("encrypts shepherding notes with SHEPHERDING_NOTE_PURPOSE and keeps zero PII in audit_events", async () => {
    setValidKeys();
    const db = makeDb();

    const secretNote = "Private family encouragement note 9876";
    const result = (await actions.createShepherdingCall(
      { db, user: ADMIN_USER },
      {
        scheduledDate: "2027-01-21",
        groupLabel: "Group 2",
        status: "planned",
        elderOneName: "Elder Alpha",
        elderTwoName: "Elder Beta",
        notes: secretNote,
      },
    )) as { ok: boolean; callUid: string };

    expect(result.ok).toBe(true);
    const saved = db.system.shepherding_calls.rows[0]!;
    expect(String(saved.notesEncrypted)).not.toContain(secretNote);

    const dec = decryptProtectedText(
      SHEPHERDING_NOTE_PURPOSE,
      result.callUid,
      String(saved.notesEncrypted),
    );
    expect(dec.ok).toBe(true);
    if (dec.ok) {
      expect(dec.plaintext).toBe(secretNote);
    }

    const auditSummary = String(db.system.audit_events.rows[0]!.summary);
    expect(auditSummary).not.toContain(secretNote);
    expect(auditSummary).not.toContain("Elder Alpha");
    expect(auditSummary).not.toContain("Elder Beta");

    await actions.deleteShepherdingCall({ db, user: ADMIN_USER }, { callUid: result.callUid });
    expect(db.system.shepherding_calls.rows).toHaveLength(0);
  });

  it("purges matching emergency_families row when deletion request is approved, and keeps it when declined", async () => {
    const db = makeDb({
      emergency_families: new MockTable([
        {
          id: 10,
          familyUid: "efam_purge_1",
          groupLabel: "Group 1",
          householdName: "Sample Household One",
          memberParticipantUidsJson: JSON.stringify(["part_1"]),
          recordEncrypted: "enc_blob_secret",
        },
        {
          id: 20,
          familyUid: "efam_keep_2",
          groupLabel: "Group 2",
          householdName: "Sample Household Two",
          memberParticipantUidsJson: JSON.stringify(["part_2"]),
          recordEncrypted: "enc_blob_keep",
        },
      ]),
      emergency_deletion_requests: new MockTable([
        {
          id: 101,
          requestUid: "edreq_approve_1",
          familyUid: "efam_purge_1",
          requestedByParticipantId: 1,
          requestedByName: "Member One",
          reason: "Moved away",
          status: "open",
        },
        {
          id: 102,
          requestUid: "edreq_decline_2",
          familyUid: "efam_keep_2",
          requestedByParticipantId: 2,
          requestedByName: "Member Two",
          reason: "Submitted by mistake",
          status: "open",
        },
      ]),
    });

    const approved = (await actions.resolveEmergencyDeletionRequest(
      { db, user: ADMIN_USER },
      { requestUid: "edreq_approve_1", decision: "approve" },
    )) as { ok: boolean; status: string; purged: boolean };

    expect(approved).toEqual({
      ok: true,
      requestUid: "edreq_approve_1",
      status: "resolved_deleted",
      purged: true,
    });
    expect(db.system.emergency_families.deletedIds).toEqual([10]);
    expect(db.system.emergency_families.rows.map((r) => r.familyUid)).toEqual(["efam_keep_2"]);

    const declined = (await actions.resolveEmergencyDeletionRequest(
      { db, user: ADMIN_USER },
      { requestUid: "edreq_decline_2", decision: "decline" },
    )) as { ok: boolean; status: string; purged: boolean };

    expect(declined).toEqual({
      ok: true,
      requestUid: "edreq_decline_2",
      status: "resolved_kept",
      purged: false,
    });
    expect(db.system.emergency_families.rows.map((r) => r.familyUid)).toEqual(["efam_keep_2"]);

    const summaries = db.system.audit_events.rows.map((r) => String(r.summary)).join(" ");
    expect(summaries).not.toContain("Sample Household");
    expect(summaries).not.toContain("Member One");
    expect(summaries).not.toContain("Moved away");
  });

  it("approves/declines notice proposals, marks assignment notices handled, and removes away dates", async () => {
    const db = makeDb({
      notice_proposals: new MockTable([
        {
          id: 1,
          proposalUid: "prop_approve_1",
          authorParticipantId: 5,
          authorName: "Proposer One",
          title: "Meeting time update",
          body: "Please arrive 10 minutes early.",
          category: "schedules",
          audienceType: "all",
          isStanding: false,
          expiryDays: 14,
          status: "waiting",
        },
        {
          id: 2,
          proposalUid: "prop_decline_2",
          authorParticipantId: 6,
          authorName: "Proposer Two",
          title: "Draft announcement",
          body: "Internal draft.",
          category: "general",
          audienceType: "all",
          isStanding: false,
          expiryDays: 7,
          status: "waiting",
        },
      ]),
      assignment_notices: new MockTable([
        {
          id: 11,
          noticeUid: "anotice_open_1",
          participantId: 5,
          participantName: "Publisher Five",
          kind: "midweek",
          target: "2027-02-01",
          part: "Bible Reading",
          role: "student",
          reason: "Travelling",
          status: "open",
          sentAt: "2027-01-10T08:00:00.000Z",
        },
      ]),
      away_dates: new MockTable([
        {
          id: 21,
          awayKey: "away_item_1",
          participantId: 5,
          startDate: "2027-02-01",
          endDate: "2027-02-07",
          note: "Family trip",
        },
      ]),
    });

    await actions.decideNoticeProposal(
      { db, user: ADMIN_USER },
      { proposalUid: "prop_approve_1", decision: "approve" },
    );
    expect(db.system.notices.rows).toHaveLength(1);
    expect(db.system.notices.rows[0]!.title).toBe("Meeting time update");
    expect(db.system.notice_proposals.rows.find((r) => r.id === 1)!.status).toBe("approved");

    await actions.decideNoticeProposal(
      { db, user: ADMIN_USER },
      { proposalUid: "prop_decline_2", decision: "decline", decisionNote: "Already announced" },
    );
    expect(db.system.notice_proposals.rows.find((r) => r.id === 2)!.status).toBe("declined");
    expect(db.system.notice_proposals.rows.find((r) => r.id === 2)!.decisionNote).toBe(
      "Already announced",
    );

    await actions.markAssignmentNoticeHandled(
      { db, user: ADMIN_USER },
      { noticeUid: "anotice_open_1" },
    );
    expect(db.system.assignment_notices.rows[0]!.status).toBe("handled");

    await actions.removeAwayDate({ db, user: ADMIN_USER }, { awayKey: "away_item_1" });
    expect(db.system.away_dates.rows).toHaveLength(0);
  });

  it("updates existing notices with decisionNote/audit_events and rejects outdated notice proposals with 409", async () => {
    const db = makeDb({
      notices: new MockTable([
        {
          id: 10,
          noticeUid: "notice_live_1",
          title: "Original notice",
          body: "Original body",
          category: "general",
          audienceType: "all",
          isPinned: false,
          isStanding: false,
          revision: "rev_current_1111",
        },
        {
          id: 11,
          noticeUid: "notice_off_1",
          title: "Turned off notice",
          body: "Inactive",
          category: "general",
          audienceType: "all",
          isPinned: false,
          isStanding: false,
          revision: "rev_off_11111111",
          turnedOffAt: "2027-01-05T00:00:00.000Z",
        },
      ]),
      notice_proposals: new MockTable([
        {
          id: 1,
          proposalUid: "prop_edit_ok",
          authorParticipantId: 5,
          authorName: "Proposer One",
          noticeUid: "notice_live_1",
          baseRevision: "rev_current_1111",
          title: "Updated notice",
          body: "Updated body",
          category: "schedules",
          audienceType: "all",
          isStanding: false,
          expiryDays: 14,
          status: "waiting",
        },
        {
          id: 2,
          proposalUid: "prop_edit_stale",
          authorParticipantId: 5,
          authorName: "Proposer One",
          noticeUid: "notice_live_1",
          baseRevision: "rev_old_00000000",
          title: "Stale edit",
          body: "Stale body",
          category: "general",
          audienceType: "all",
          isStanding: false,
          expiryDays: 14,
          status: "waiting",
        },
        {
          id: 3,
          proposalUid: "prop_edit_inactive",
          authorParticipantId: 5,
          authorName: "Proposer One",
          noticeUid: "notice_off_1",
          baseRevision: "rev_off_11111111",
          title: "Inactive edit",
          body: "Inactive body",
          category: "general",
          audienceType: "all",
          isStanding: false,
          expiryDays: 14,
          status: "waiting",
        },
      ]),
    });

    await actions.decideNoticeProposal(
      { db, user: ADMIN_USER },
      { proposalUid: "prop_edit_ok", decision: "approve", decisionNote: "Looks good" },
    );
    expect(db.system.notices.rows.find((r) => r.id === 10)!.title).toBe("Updated notice");
    expect(db.system.notice_proposals.rows.find((r) => r.id === 1)!.decisionNote).toBe("Looks good");
    expect(
      db.system.audit_events.rows.some((r) => r.action === "requests.notice_proposal_approved"),
    ).toBe(true);

    await expect(
      actions.decideNoticeProposal(
        { db, user: ADMIN_USER },
        { proposalUid: "prop_edit_inactive", decision: "approve" },
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: "proposal_outdated",
      message: "Target notice is no longer active.",
    });

    await expect(
      actions.decideNoticeProposal(
        { db, user: ADMIN_USER },
        { proposalUid: "prop_edit_stale", decision: "approve" },
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: "proposal_outdated",
      message: "Target notice was modified after the proposal was submitted.",
    });
  });

  it("renders /workspace/care fail-closed banner without leaking ciphertext when keys are unset", async () => {
    setValidKeys();
    const encrypted = encryptProtectedText(
      SHEPHERDING_NOTE_PURPOSE,
      "shep_locked_1",
      "Top secret pastoral note",
    );
    expect(encrypted.ok).toBe(true);
    const ciphertext = encrypted.ok ? encrypted.ciphertext : "";

    // Now clear keys so page renders fail-closed
    delete process.env.CLM_DATA_KEY;

    const db = makeDb({
      shepherding_calls: new MockTable([
        {
          id: 1,
          callUid: "shep_locked_1",
          scheduledDate: "2027-01-22",
          status: "planned",
          notesEncrypted: ciphertext,
        },
      ]),
    });

    const CarePage = await loadPageFn("sp/app/workspace/care/page.tsx");
    const html = renderToHtml(await CarePage({ db }));
    expect(html).toContain("Encryption unavailable (fail closed)");
    expect(html).toContain("Encrypted note locked");
    expect(html).not.toContain("Top secret pastoral note");
    expect(html).not.toContain(ciphertext);
    expect(html).toContain('href="/workspace"');
  });

  it("records who a shepherding call visits, lists calls that have nobody yet, and allows a correction", async () => {
    setValidKeys();
    const db = makeDb({
      participants: new MockTable([
        { id: 5, participantUid: "part_five", displayName: "Publisher Five", active: true },
        { id: 6, participantUid: "part_six", displayName: "Publisher Six", active: true },
      ]),
    });
    await expect(
      actions.createShepherdingCall(
        { db, user: ADMIN_USER },
        { scheduledDate: "2027-01-21", participantUid: "part_gone" },
      ),
    ).rejects.toThrow(/not found/);
    await actions.createShepherdingCall(
      { db, user: ADMIN_USER },
      { scheduledDate: "2027-01-21", participantUid: "part_five" },
    );
    const old = (await actions.createShepherdingCall(
      { db, user: ADMIN_USER },
      { scheduledDate: "2027-01-22" },
    )) as { callUid: string };
    expect(db.system.shepherding_calls.rows.map((r) => r.participantId)).toEqual([5, null]);

    const CarePage = await loadPageFn("sp/app/workspace/care/page.tsx");
    const before = renderToHtml(await CarePage({ db }));
    expect(before).toContain("Visit to Publisher Five");
    expect(before).toContain("Person visited (1 not recorded)");
    expect(before.split("Nobody on record as visited.")).toHaveLength(2);
    // One form for all calls, not a list of every publisher in each call.
    expect(before.match(/name="participantUid"/g)).toHaveLength(2);

    await actions.setShepherdingCallPerson(
      { db, user: ADMIN_USER },
      { callUid: old.callUid, participantUid: "part_five" },
    );
    expect(db.system.shepherding_calls.rows[1]!.participantId).toBe(5);
    const after = renderToHtml(await CarePage({ db }));
    expect(after).not.toContain("Nobody on record as visited.");
    expect(after).toContain("Person visited (0 not recorded)");

    // A wrong person can be corrected.
    expect(after).toContain(`value="${old.callUid}"`);
    await actions.setShepherdingCallPerson(
      { db, user: ADMIN_USER },
      { callUid: old.callUid, participantUid: "part_six" },
    );
    expect(db.system.shepherding_calls.rows[1]!.participantId).toBe(6);

    const audit = JSON.stringify(db.system.audit_events.rows);
    expect(audit).not.toContain("Publisher Five");
    expect(audit).not.toContain("part_five");
  });

  it("renders /workspace/witnessing and /workspace/requests with back link to /workspace", async () => {
    const db = makeDb({
      participants: new MockTable([
        { id: 5, participantUid: "part_five", displayName: "Publisher Five" },
      ]),
      public_witnessing_shifts: new MockTable([
        {
          id: 1,
          shiftUid: "shift_abc1",
          shiftDate: "2027-01-18",
          startTime: "09:00",
          endTime: "11:00",
          locationLabel: "Library Plaza",
          capacity: 2,
          bookedJson: JSON.stringify(["part_five"]),
          active: true,
        },
      ]),
      away_dates: new MockTable([
        {
          id: 2,
          awayKey: "away_abc1",
          participantId: 5,
          startDate: "2027-03-01",
          endDate: "2027-03-05",
          note: "Away",
        },
      ]),
    });

    const WitnessingPage = await loadPageFn("sp/app/workspace/witnessing/page.tsx");
    const witnessingHtml = renderToHtml(await WitnessingPage({ db }));
    expect(witnessingHtml).toContain("Library Plaza");
    expect(witnessingHtml).toContain("Publisher Five");
    expect(witnessingHtml).toContain('href="/workspace"');

    const RequestsPage = await loadPageFn("sp/app/workspace/requests/page.tsx");
    const requestsHtml = renderToHtml(await RequestsPage({ db }));
    expect(requestsHtml).toContain("Publisher Five");
    expect(requestsHtml).toContain("2027-03-01");
    expect(requestsHtml).toContain('href="/workspace"');
  });

  it("projects emergency_families in /workspace/care to omit recordEncrypted, preserves status labels, and cuts transfer >98% on 200 rows", async () => {
    const largeCiphertext = "x".repeat(15000);
    const seedFamilies: MockRow[] = [];
    for (let i = 0; i < 200; i += 1) {
      const hasRec = i < 199;
      seedFamilies.push({
        id: i + 1,
        familyUid: `efam_care_${i}`,
        groupLabel: `Group ${(i % 4) + 1}`,
        householdName: i === 199 ? "Household Empty" : `Household ${i}`,
        memberParticipantUidsJson: JSON.stringify([`part_${i}`]),
        recordEncrypted: hasRec ? largeCiphertext : "",
        recordUpdatedAt: hasRec ? "2026-12-01T10:00:00.000Z" : null,
      });
    }
    const unprojectedBytes = Buffer.byteLength(JSON.stringify(seedFamilies), "utf8");

    const CarePage = await loadPageFn("sp/app/workspace/care/page.tsx");

    // With valid keys: hasRecord rows show "Stored (encrypted)", empty row shows "None"
    setValidKeys();
    const dbWithKeys = makeDb({ emergency_families: new MockTable(seedFamilies) });
    const htmlWithKeys = renderToHtml(await CarePage({ db: dbWithKeys }));
    expect(htmlWithKeys).toContain("Emergency households (200)");
    expect(htmlWithKeys).toContain("Stored (encrypted)");
    expect(htmlWithKeys).toContain("Household Empty");
    expect(htmlWithKeys).toContain("None");

    expect(dbWithKeys.system.emergency_families.listCalls).toHaveLength(1);
    const call = dbWithKeys.system.emergency_families.listCalls[0]!;
    expect(call.columns).toBeDefined();
    expect(call.columns?.recordEncrypted).toBeUndefined();
    const reduction = 1 - call.bytes / unprojectedBytes;
    expect(reduction).toBeGreaterThan(0.98);

    // Without keys: hasRecord rows show "Stored (key unavailable)"
    delete process.env.CLM_DATA_KEY;
    const dbNoKeys = makeDb({ emergency_families: new MockTable(seedFamilies.slice(0, 2)) });
    const htmlNoKeys = renderToHtml(await CarePage({ db: dbNoKeys }));
    expect(htmlNoKeys).toContain("Stored (key unavailable)");
    expect(dbNoKeys.system.emergency_families.listCalls[0]!.columns?.recordEncrypted).toBeUndefined();
  });

  it("scopes /workspace/witnessing queries to active shifts past 2,000 historical bookings, projects participants, and resolves names in O(1)", async () => {
    const historicalShifts: MockRow[] = [];
    const historicalBookings: MockRow[] = [];
    let bookingId = 1;

    // 220 inactive shifts with 10 historical bookings each = 2,200 inactive bookings (>2,000 cap)
    for (let s = 0; s < 220; s += 1) {
      const shiftUid = `shift_old_${String(s).padStart(4, "0")}`;
      historicalShifts.push({
        id: s + 1,
        shiftUid,
        shiftDate: "2026-01-01",
        startTime: "09:00",
        endTime: "11:00",
        locationLabel: `Archived Location ${s}`,
        capacity: 10,
        bookedJson: "[]",
        active: false,
      });
      for (let slot = 0; slot < 10; slot += 1) {
        historicalBookings.push({
          id: bookingId,
          shiftUid,
          slotIndex: slot,
          participantUid: `part_old_${slot}`,
          bookedAt: "2026-01-01T08:00:00.000Z",
        });
        bookingId += 1;
      }
    }

    // Active shift added AFTER 220 inactive shifts and 2,200 historical bookings
    historicalShifts.push({
      id: 9001,
      shiftUid: "shift_active_live",
      shiftDate: "2027-02-15",
      startTime: "10:00",
      endTime: "12:00",
      locationLabel: "Central Station Plaza",
      capacity: 4,
      bookedJson: JSON.stringify(["part_missing_fallback"]),
      active: true,
    });
    historicalBookings.push(
      {
        id: bookingId++,
        shiftUid: "shift_active_live",
        slotIndex: 0,
        participantUid: "part_active_1",
        bookedAt: "2027-02-01T09:00:00.000Z",
      },
      {
        id: bookingId++,
        shiftUid: "shift_active_live",
        slotIndex: 1,
        participantUid: "constructor",
        bookedAt: "2027-02-01T09:05:00.000Z",
      },
    );

    const participantRows: MockRow[] = [];
    for (let i = 0; i < 40; i += 1) {
      participantRows.push({
        id: i + 1,
        participantUid: `part_extra_${i}`,
        displayName: `Extra Publisher ${i}`,
        email: `extra${i}@example.test`,
        phone: "555-0199",
        notes: "sensitive-unused-column",
      });
    }
    participantRows.push(
      {
        id: 1001,
        participantUid: "part_active_1",
        displayName: "Active Publisher One",
        email: "active1@example.test",
        notes: "unused",
      },
      {
        id: 1002,
        participantUid: "constructor",
        displayName: "Proto Safe Publisher",
        email: "proto@example.test",
        notes: "unused",
      },
    );

    // Track participantUid property reads to verify O(1) indexing instead of linear scans
    let participantUidReads = 0;
    const participantsTable = new MockTable(participantRows);
    const origParticipantsList = participantsTable.list.bind(participantsTable);
    participantsTable.list = async (opts) => {
      const rows = await origParticipantsList(opts);
      return rows.map((row) => {
        const uidVal = row.participantUid;
        const wrapped: MockRow = { ...row };
        Object.defineProperty(wrapped, "participantUid", {
          enumerable: true,
          get() {
            participantUidReads += 1;
            return uidVal;
          },
        });
        return wrapped;
      });
    };

    const db = makeDb({
      public_witnessing_shifts: new MockTable(historicalShifts),
      public_witnessing_bookings: new MockTable(historicalBookings),
      participants: participantsTable,
    });

    const WitnessingPage = await loadPageFn("sp/app/workspace/witnessing/page.tsx");
    const html = renderToHtml(await WitnessingPage({ db }));

    // Active shift and all three booked participants (scoped booking rows + prototype-like key + fallback) render
    expect(html).toContain("Upcoming shifts (1)");
    expect(html).toContain("Central Station Plaza");
    expect(html).toContain("3/4 booked");
    expect(html).toContain("Active Publisher One");
    expect(html).toContain("Proto Safe Publisher");
    expect(html).toContain("part_missing_fallback");
    expect(html).not.toContain("Archived Location");

    // Verify active filter on shifts, scoped chunked query on bookings, and column projection on participants
    expect(db.system.public_witnessing_shifts.listCalls).toHaveLength(1);
    expect(db.system.public_witnessing_shifts.listCalls[0]!.where).toEqual({ active: true });

    expect(db.system.public_witnessing_bookings.listCalls).toHaveLength(1);
    expect(db.system.public_witnessing_bookings.listCalls[0]!.where).toEqual({
      shiftUid: { in: ["shift_active_live"] },
    });
    expect(db.system.public_witnessing_bookings.listCalls[0]!.columns).toEqual({
      shiftUid: true,
      participantUid: true,
    });
    expect(db.system.public_witnessing_bookings.listCalls[0]!.limit).toBeGreaterThanOrEqual(10);

    expect(db.system.participants.listCalls).toHaveLength(1);
    expect(db.system.participants.listCalls[0]!.columns).toEqual({
      participantUid: true,
      displayName: true,
    });

    // O(P) single pass to index participants rather than O(S * C * P) linear scans
    expect(participantUidReads).toBe(participantRows.length);
  });

  it("skips booking and participant queries on /workspace/witnessing when no active shifts exist and chunks >250 shifts", async () => {
    const dbEmpty = makeDb({
      public_witnessing_shifts: new MockTable([
        {
          id: 1,
          shiftUid: "shift_inactive_only",
          shiftDate: "2026-05-01",
          startTime: "09:00",
          endTime: "11:00",
          locationLabel: "Inactive Spot",
          capacity: 2,
          bookedJson: "[]",
          active: false,
        },
      ]),
    });

    const WitnessingPage = await loadPageFn("sp/app/workspace/witnessing/page.tsx");
    const emptyHtml = renderToHtml(await WitnessingPage({ db: dbEmpty }));
    expect(emptyHtml).toContain("No public witnessing shifts scheduled yet.");
    expect(dbEmpty.system.public_witnessing_shifts.listCalls).toHaveLength(1);
    expect(dbEmpty.system.public_witnessing_bookings.listCalls).toHaveLength(0);
    expect(dbEmpty.system.participants.listCalls).toHaveLength(0);

    // Verify chunking of >250 shiftUids in loadWitnessingBookingsByShift
    const { loadWitnessingBookingsByShift, witnessingShiftKey } = await import(
      "../sp/lib/witnessing-bookings"
    );
    const shiftUids = Array.from({ length: 300 }, (_, i) => `shift_chunk_${i}`);
    const dbChunk = makeDb({
      public_witnessing_bookings: new MockTable([
        { id: 1, shiftUid: "shift_chunk_0", slotIndex: 0, participantUid: "part_first" },
        { id: 2, shiftUid: "shift_chunk_299", slotIndex: 0, participantUid: "part_last" },
      ]),
    });

    const grouped = await loadWitnessingBookingsByShift(dbChunk as never, shiftUids);
    expect(dbChunk.system.public_witnessing_bookings.listCalls).toHaveLength(2);
    expect(dbChunk.system.public_witnessing_bookings.listCalls[0]!.limit).toBe(2500);
    expect(dbChunk.system.public_witnessing_bookings.listCalls[1]!.limit).toBe(500);
    expect(grouped[witnessingShiftKey("shift_chunk_0")]).toEqual(["part_first"]);
    expect(grouped[witnessingShiftKey("shift_chunk_299")]).toEqual(["part_last"]);
  });
});

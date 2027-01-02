import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transformWithOxc } from "vite";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { MockHttpError, mutationMeta } = vi.hoisted(() => {
  class MockHttpError extends Error {
    status: number;
    code: string;
    pointer?: string;

    constructor(status: number, code: string, message: string, pointer?: string) {
      super(message);
      this.status = status;
      this.code = code;
      this.pointer = pointer;
    }
  }
  const mutationMeta = new WeakMap<object, { access?: string; rateLimit?: string }>();
  return { MockHttpError, mutationMeta };
});

vi.mock("spacepress", () => ({
  mutation: (opts: { access?: string; rateLimit?: string }, handler: unknown) => {
    if (typeof handler === "function" || (typeof handler === "object" && handler !== null)) {
      mutationMeta.set(handler as object, opts);
    }
    return handler;
  },
}));

vi.mock("spacepress/server", () => ({
  HttpError: MockHttpError,
}));

import {
  createWorkspaceAwayTalk,
  createWorkspaceFieldServiceArrangement,
  createWorkspaceGroupVisit,
  createWorkspacePublicTalk,
  decideWorkspaceAuxiliaryApplication,
  decideWorkspaceTerritoryRequest,
  deleteWorkspaceAwayTalk,
  deleteWorkspaceFieldServiceArrangement,
  deleteWorkspaceGroupVisit,
  deleteWorkspacePublicTalk,
  issueWorkspaceTerritory,
  returnWorkspaceTerritory,
  setWorkspacePioneerStatus,
  toggleWorkspacePublicTalkDraft,
} from "../sp/ministry-actions";

interface TableRow {
  id: number;
  [key: string]: unknown;
}

type MockCtx = {
  db: { system: Record<string, unknown> };
  user: { id: number; name: string } | null;
};

type AnyMutation = (ctx: MockCtx, input: Record<string, unknown>) => Promise<Record<string, unknown>>;

const run = (fn: unknown) => fn as AnyMutation;

function createMockDb() {
  const tables: Record<string, TableRow[]> = {
    audit_events: [],
    participants: [
      {
        id: 1,
        participantUid: "part_alice_001",
        displayName: "Alice Example",
        active: true,
      },
      {
        id: 2,
        participantUid: "part_inactive_002",
        displayName: "Bob Inactive",
        active: false,
      },
    ],
    public_talks: [],
    away_talks: [],
    territories: [
      {
        id: 10,
        territoryUid: "terr_card_1",
        code: "T-01",
        label: "Central Blocks",
        category: "residential",
        assigneeParticipantId: null,
        assigneeName: null,
        checkedOutDate: null,
        dueDate: null,
        lastWorkedDate: null,
      },
    ],
    territory_requests: [
      {
        id: 20,
        requestUid: "treq_open_1",
        participantId: 1,
        participantName: "Alice Example",
        territoryUid: "terr_card_1",
        note: "For Saturday morning",
        status: "open",
      },
    ],
    pioneer_profiles: [],
    auxiliary_pioneer_applications: [
      {
        id: 30,
        applicationUid: "aux_open_1",
        participantId: 1,
        year: 2027,
        month: 1,
        continuous: true,
        declared: true,
        status: "open",
      },
    ],
    field_service_arrangements: [],
    group_visits: [],
  };

  let nextId = 100;

  function makeTable(name: string) {
    return {
      list: async (opts?: { where?: Record<string, unknown>; limit?: number }) => {
        const rows = tables[name] ?? [];
        const filtered = rows.filter((row) => {
          if (!opts?.where) return true;
          for (const [k, v] of Object.entries(opts.where)) {
            if (row[k] !== v) return false;
          }
          return true;
        });
        return typeof opts?.limit === "number" ? filtered.slice(0, opts.limit) : filtered;
      },
      create: async (data: Record<string, unknown>) => {
        const row: TableRow = { id: nextId++, ...data };
        const arr = tables[name] ?? [];
        arr.push(row);
        tables[name] = arr;
        return row;
      },
      update: async (id: number, patch: Record<string, unknown>) => {
        const arr = tables[name] ?? [];
        const row = arr.find((r) => r.id === id);
        if (!row) throw new Error(`Row ${id} not found in ${name}`);
        Object.assign(row, patch);
        return row;
      },
      purge: async (id: number) => {
        const arr = tables[name] ?? [];
        tables[name] = arr.filter((r) => r.id !== id);
      },
    };
  }

  const system: Record<string, unknown> = {};
  for (const name of Object.keys(tables)) {
    system[name] = makeTable(name);
  }

  return { tables, db: { system } };
}

const adminUser = { id: 7, name: "Coordinator Admin" };

describe("workspace ministry mutations", () => {
  let mock: ReturnType<typeof createMockDb>;

  beforeEach(() => {
    mock = createMockDb();
  });

  it("declares access: admin and rateLimit on every mutation", () => {
    const allMutations = [
      createWorkspacePublicTalk,
      toggleWorkspacePublicTalkDraft,
      deleteWorkspacePublicTalk,
      createWorkspaceAwayTalk,
      deleteWorkspaceAwayTalk,
      issueWorkspaceTerritory,
      returnWorkspaceTerritory,
      decideWorkspaceTerritoryRequest,
      setWorkspacePioneerStatus,
      decideWorkspaceAuxiliaryApplication,
      createWorkspaceFieldServiceArrangement,
      deleteWorkspaceFieldServiceArrangement,
      createWorkspaceGroupVisit,
      deleteWorkspaceGroupVisit,
    ];
    for (const fn of allMutations) {
      const meta = mutationMeta.get(fn as object);
      expect(meta?.access).toBe("admin");
      expect(meta?.rateLimit).toBeTruthy();
    }
  });

  it("rejects unauthenticated calls with 401", async () => {
    const ctx: MockCtx = { db: mock.db, user: null };
    await expect(
      run(createWorkspacePublicTalk)(ctx, { talkDate: "2027-01-10", title: "Hope" }),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      run(issueWorkspaceTerritory)(ctx, {
        territoryUid: "terr_card_1",
        participantUid: "part_alice_001",
      }),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      run(setWorkspacePioneerStatus)(ctx, {
        participantUid: "part_alice_001",
        status: "regular",
      }),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      run(createWorkspaceGroupVisit)(ctx, { groupLabel: "Group 1", visitDate: "2027-01-12" }),
    ).rejects.toMatchObject({ status: 401 });
  });

  it("creates, toggles draft, and deletes public talks", async () => {
    const ctx: MockCtx = { db: mock.db, user: adminUser };
    await expect(
      run(createWorkspacePublicTalk)(ctx, { talkDate: "invalid", title: "Bad date" }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      run(createWorkspacePublicTalk)(ctx, { talkDate: "2027-01-10" }),
    ).rejects.toMatchObject({ status: 422 });

    const created = await run(createWorkspacePublicTalk)(ctx, {
      talkDate: "2027-01-10",
      outlineNumber: "42",
      title: "The Love That Endures",
      songNumber: "105",
      speakerName: "Speaker One",
      speakerCongregation: "Riverbend Congregation",
      isDraft: "1",
    });
    const talkUid = String(created.talkUid);
    expect(mock.tables.public_talks).toHaveLength(1);
    expect(mock.tables.public_talks[0]?.isDraft).toBe(true);

    const toggled = await run(toggleWorkspacePublicTalkDraft)(ctx, { talkUid });
    expect(toggled.isDraft).toBe(false);

    await run(deleteWorkspacePublicTalk)(ctx, { talkUid });
    expect(mock.tables.public_talks).toHaveLength(0);
    expect(mock.tables.audit_events.length).toBeGreaterThanOrEqual(3);
  });

  it("creates and deletes away talks with validation", async () => {
    const ctx: MockCtx = { db: mock.db, user: adminUser };
    await expect(
      run(createWorkspaceAwayTalk)(ctx, {
        talkDate: "2027-01-17",
        speakerName: "",
        hostCongregation: "Hilltop Congregation",
      }),
    ).rejects.toMatchObject({ status: 422 });

    const created = await run(createWorkspaceAwayTalk)(ctx, {
      talkDate: "2027-01-17",
      speakerName: "Alice Example",
      hostCongregation: "Hilltop Congregation",
      outlineNumber: "18",
    });
    const awayTalkUid = String(created.awayTalkUid);
    expect(mock.tables.away_talks).toHaveLength(1);

    await run(deleteWorkspaceAwayTalk)(ctx, { awayTalkUid });
    expect(mock.tables.away_talks).toHaveLength(0);
  });

  it("issues/returns territories and approves territory requests", async () => {
    const ctx: MockCtx = { db: mock.db, user: adminUser };

    // Inactive participant rejected
    await expect(
      run(issueWorkspaceTerritory)(ctx, {
        territoryUid: "terr_card_1",
        participantUid: "part_inactive_002",
      }),
    ).rejects.toMatchObject({ status: 404 });

    // Approving open request marks approved and issues unassigned card
    const decided = await run(decideWorkspaceTerritoryRequest)(ctx, {
      requestUid: "treq_open_1",
      decision: "approved",
    });
    expect(decided.status).toBe("approved");
    expect(mock.tables.territories[0]?.assigneeParticipantId).toBe(1);

    // Re-deciding fails with 409
    await expect(
      run(decideWorkspaceTerritoryRequest)(ctx, {
        requestUid: "treq_open_1",
        decision: "declined",
      }),
    ).rejects.toMatchObject({ status: 409 });

    // Return clears assignee and records lastWorkedDate
    await run(returnWorkspaceTerritory)(ctx, {
      territoryUid: "terr_card_1",
      workedDate: "2027-01-20",
    });
    expect(mock.tables.territories[0]?.assigneeParticipantId).toBeNull();
    expect(mock.tables.territories[0]?.lastWorkedDate).toBe("2027-01-20");

    // Privacy-safe audit summary must not contain participant display name
    const summaries = mock.tables.audit_events.map((e) => String(e.summary)).join(" ");
    expect(summaries).not.toContain("Alice Example");
  });

  it("updates pioneer status and approves continuous auxiliary application", async () => {
    const ctx: MockCtx = { db: mock.db, user: adminUser };
    await expect(
      run(setWorkspacePioneerStatus)(ctx, {
        participantUid: "part_alice_001",
        status: "invalid_status",
      }),
    ).rejects.toMatchObject({ status: 422 });

    await run(decideWorkspaceAuxiliaryApplication)(ctx, {
      applicationUid: "aux_open_1",
      decision: "approved",
    });
    expect(mock.tables.auxiliary_pioneer_applications[0]?.status).toBe("approved");
    expect(mock.tables.pioneer_profiles[0]?.status).toBe("auxiliary_continuous");

    await run(setWorkspacePioneerStatus)(ctx, {
      participantUid: "part_alice_001",
      status: "regular",
    });
    expect(mock.tables.pioneer_profiles).toHaveLength(1);
    expect(mock.tables.pioneer_profiles[0]?.status).toBe("regular");
  });

  it("creates and deletes field service arrangements and group visits", async () => {
    const ctx: MockCtx = { db: mock.db, user: adminUser };
    await expect(
      run(createWorkspaceFieldServiceArrangement)(ctx, {
        weekday: "6",
        startTime: "09:00",
        locationLabel: "Kingdom Hall",
        zoomUrl: "http://insecure.example",
      }),
    ).rejects.toMatchObject({ status: 422 });

    const arr = await run(createWorkspaceFieldServiceArrangement)(ctx, {
      groupLabel: "Group 1",
      weekday: "6",
      startTime: "09:00",
      locationLabel: "Kingdom Hall",
      meetingType: "weekend",
      zoomUrl: "https://example.test/join",
    });
    expect(mock.tables.field_service_arrangements).toHaveLength(1);
    await run(deleteWorkspaceFieldServiceArrangement)(ctx, {
      arrangementUid: String(arr.arrangementUid),
    });
    expect(mock.tables.field_service_arrangements).toHaveLength(0);

    await expect(
      run(createWorkspaceGroupVisit)(ctx, {
        groupLabel: "Group 1",
        visitDate: "2027-02-10",
        endDate: "2027-02-01",
      }),
    ).rejects.toMatchObject({ status: 422 });

    const visit = await run(createWorkspaceGroupVisit)(ctx, {
      groupLabel: "Group 1",
      visitDate: "2027-02-10",
      endDate: "2027-02-14",
      overseerName: "Overseer Example",
    });
    expect(mock.tables.group_visits).toHaveLength(1);
    await run(deleteWorkspaceGroupVisit)(ctx, { visitUid: String(visit.visitUid) });
    expect(mock.tables.group_visits).toHaveLength(0);
  });
});

interface VNode {
  type: string | symbol | ((props: Record<string, unknown>) => unknown);
  props: Record<string, unknown>;
}

const FRAGMENT = Symbol("Fragment");
const VOID_TAGS = new Set(["input", "br", "hr", "img", "meta", "link"]);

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

interface FormStateEntry {
  pending: boolean;
  error: { code: string; message: string; fields: Record<string, string> } | null;
  result: unknown;
  values: Record<string, string>;
}

const territoryFormStates = new Map<unknown, FormStateEntry>();

async function loadTerritoriesPageFn(): Promise<
  (props: { db: { system: Record<string, unknown> } }) => Promise<unknown>
> {
  const fullPath = resolve(process.cwd(), "sp/app/workspace/territories/page.tsx");
  const source = readFileSync(fullPath, "utf8");
  const transformed = await transformWithOxc(source, fullPath, {
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .replace(/export\s+const\s+\w+\s*=\s*[\s\S]*?;/g, "")
    .replace("export default async function ", "async function ");

  const fnNameMatch = /async function (\w+)/.exec(body);
  const fnName = fnNameMatch?.[1] ?? "WorkspaceTerritoriesPage";

  const factory = new Function(
    "__h",
    "__Fragment",
    "AppShell",
    "CardHeader",
    "useFormState",
    "WorkspaceSubnav",
    "decideWorkspaceTerritoryRequest",
    "issueWorkspaceTerritory",
    "returnWorkspaceTerritory",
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
    (action: unknown) =>
      territoryFormStates.get(action) ?? { pending: false, error: null, result: null, values: {} },
    (props: Record<string, unknown>) =>
      h(
        "nav",
        { className: "subnav-pills", "data-active": props.active },
        h("a", { href: "/workspace" }, "People & settings"),
      ),
    decideWorkspaceTerritoryRequest,
    issueWorkspaceTerritory,
    returnWorkspaceTerritory,
  ) as (props: { db: { system: Record<string, unknown> } }) => Promise<unknown>;
}

describe("workspace territories SSR", () => {
  beforeEach(() => {
    territoryFormStates.clear();
  });

  it("bounds <option> count to O(T + P) at query limits with one shared issue form", async () => {
    const mock = createMockDb();
    mock.tables.territories = Array.from({ length: 120 }, (_, i) => ({
      id: i + 1,
      territoryUid: `terr_${String(i + 1).padStart(3, "0")}`,
      code: `T-${String(i + 1).padStart(3, "0")}`,
      label: `Block ${String(i + 1)}`,
      category: "residential",
      assigneeParticipantId: null,
      assigneeName: null,
      checkedOutDate: null,
      dueDate: null,
      lastWorkedDate: null,
    }));
    mock.tables.participants = Array.from({ length: 200 }, (_, i) => ({
      id: i + 1,
      participantUid: `part_${String(i + 1).padStart(3, "0")}`,
      displayName: `Publisher ${String(i + 1)}`,
      active: true,
    }));
    mock.tables.territory_requests = [];

    const TerritoriesPage = await loadTerritoriesPageFn();
    const html = renderToHtml(await TerritoriesPage({ db: mock.db }));

    const optionMatches = html.match(/<option\b/g) ?? [];
    expect(optionMatches.length).toBeLessThanOrEqual(322);
    expect(optionMatches.length).toBe(322);

    const territorySelects = html.match(/<select\b[^>]*name="territoryUid"/g) ?? [];
    const participantSelects = html.match(/<select\b[^>]*name="participantUid"/g) ?? [];
    expect(territorySelects).toHaveLength(1);
    expect(participantSelects).toHaveLength(1);

    expect(html).toContain("<h2>Issue territory</h2>");
    expect(html).toContain('name="dueDate"');
    expect(html).toContain("T-001 — Block 1");
    expect(html).toContain("Publisher 200");
    expect(html).toContain('<span class="status-pill status-ok">Available</span>');
  });

  it("renders empty-state note when all territories are issued and preserves return forms", async () => {
    const mock = createMockDb();
    mock.tables.territories = [
      {
        id: 1,
        territoryUid: "terr_issued_1",
        code: "T-01",
        label: "North Square",
        category: "residential",
        assigneeParticipantId: 1,
        assigneeName: "Alice Example",
        checkedOutDate: "2027-01-10",
        dueDate: "2027-05-10",
        lastWorkedDate: null,
      },
    ];
    mock.tables.territory_requests = [];

    const TerritoriesPage = await loadTerritoriesPageFn();
    const html = renderToHtml(await TerritoriesPage({ db: mock.db }));

    expect(html).toContain("<h2>Issue territory</h2>");
    expect(html).toContain('<p class="eyebrow-note">No available territory cards to issue.</p>');
    expect(html).not.toContain('name="territoryUid" required');
    expect(html).not.toContain('name="participantUid"');
    expect(html).toContain('<span class="status-pill">Issued</span>');
    expect(html).toContain('name="workedDate"');
    expect(html).toContain("Return");
  });

  it("renders empty-state note when no active participants exist", async () => {
    const mock = createMockDb();
    mock.tables.participants = [
      {
        id: 2,
        participantUid: "part_inactive_002",
        displayName: "Bob Inactive",
        active: false,
      },
    ];
    mock.tables.territory_requests = [];

    const TerritoriesPage = await loadTerritoriesPageFn();
    const html = renderToHtml(await TerritoriesPage({ db: mock.db }));

    expect(html).toContain(
      '<p class="eyebrow-note">No active publishers available to assign a territory.</p>',
    );
    expect(html).not.toContain('name="participantUid"');
  });

  it("lists only available territories in the shared select and surfaces issue errors in the alert banner", async () => {
    const mock = createMockDb();
    mock.tables.territories = [
      {
        id: 1,
        territoryUid: "terr_avail_1",
        code: "T-01",
        label: "Available Block",
        category: "residential",
        assigneeParticipantId: null,
        assigneeName: null,
        checkedOutDate: null,
        dueDate: null,
        lastWorkedDate: null,
      },
      {
        id: 2,
        territoryUid: "terr_issued_2",
        code: "T-02",
        label: "Issued Block",
        category: "business",
        assigneeParticipantId: 1,
        assigneeName: "Alice Example",
        checkedOutDate: "2027-01-12",
        dueDate: null,
        lastWorkedDate: null,
      },
    ];
    mock.tables.territory_requests = [];
    territoryFormStates.set(issueWorkspaceTerritory, {
      pending: false,
      error: { code: "invalid_input", message: "Choose a territory and a publisher.", fields: {} },
      result: null,
      values: {},
    });

    const TerritoriesPage = await loadTerritoriesPageFn();
    const html = renderToHtml(await TerritoriesPage({ db: mock.db }));

    expect(html).toContain('role="alert"');
    expect(html).toContain("Choose a territory and a publisher.");
    expect(html).toContain('<option value="terr_avail_1">T-01 — Available Block</option>');
    expect(html).not.toContain('<option value="terr_issued_2">');
    expect(html).toContain('<input type="hidden" name="territoryUid" value="terr_issued_2">');
    expect(html).toContain('name="workedDate"');
  });
});

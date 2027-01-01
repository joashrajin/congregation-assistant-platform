import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptMigrationBundle, type MigrationBundleV1 } from "../sp/lib/migration-bundle";

const { MockHttpError } = vi.hoisted(() => {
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
  return { MockHttpError };
});

vi.mock("spacepress", () => ({
  mutation: (_opts: unknown, handler: unknown) => handler,
  cron: (_schedule: string, handler: unknown) => ({
    handler,
    enqueue: async () => ({ id: "stub" }),
  }),
  job: (_optsOrHandler: unknown, maybeHandler?: unknown) => {
    const handler = typeof _optsOrHandler === "function" ? _optsOrHandler : maybeHandler;
    return { handler, enqueue: async () => ({ id: "stub" }) };
  },
}));

vi.mock("spacepress/server", () => ({
  HttpError: MockHttpError,
}));

vi.mock("spacepress/server/wp", () => ({
  home_url: (path = "/") => `https://example.test${path}`,
}));

import {
  MIGRATION_PREVIEW_TTL_MS,
  applyMigrationBundle,
  previewMigrationBundle,
  type ApplyMigrationBundleInput,
  type PreviewMigrationBundleInput,
} from "../sp/workspace-actions";

type Row = Record<string, unknown> & { id: number };

class InMemoryTable {
  rows: Row[];
  private nextId = 1;

  constructor(initialRows: Row[] = []) {
    this.rows = initialRows.map((row) => ({ ...row }));
    for (const row of this.rows) {
      if (row.id >= this.nextId) this.nextId = row.id + 1;
    }
  }

  async list(opts?: { where?: Record<string, unknown>; limit?: number }): Promise<Row[]> {
    let out = this.rows;
    if (opts?.where) {
      const entries = Object.entries(opts.where);
      out = out.filter((row) =>
        entries.every(([k, v]) => {
          if (
            v !== null &&
            typeof v === "object" &&
            "in" in v &&
            Array.isArray((v as { in: unknown[] }).in)
          ) {
            return (v as { in: unknown[] }).in.includes(row[k]);
          }
          return row[k] === v;
        }),
      );
    }
    if (typeof opts?.limit === "number") {
      out = out.slice(0, opts.limit);
    }
    return out.map((row) => ({ ...row }));
  }

  async create(data: Record<string, unknown>): Promise<Row> {
    const row: Row = { ...data, id: this.nextId++ };
    this.rows.push(row);
    return { ...row };
  }

  async update(id: number, data: Record<string, unknown>): Promise<Row> {
    const idx = this.rows.findIndex((row) => row.id === id);
    if (idx === -1) throw new Error(`Row ${id} not found`);
    this.rows[idx] = { ...this.rows[idx]!, ...data, id };
    return { ...this.rows[idx]! };
  }
}

function makeFakeDb() {
  return {
    system: {
      workspace_settings: new InMemoryTable(),
      participants: new InMemoryTable(),
      meeting_weeks: new InMemoryTable(),
      meeting_parts: new InMemoryTable(),
      mobile_devices: new InMemoryTable(),
      audit_events: new InMemoryTable(),
      migration_previews: new InMemoryTable(),
    },
  };
}

function makeBundle(congregationName = "Central Congregation"): MigrationBundleV1 {
  return {
    schemaVersion: 1,
    exportedAt: "2026-12-25T12:00:00.000Z",
    sourceSite: {
      congregationName,
      timezone: "Africa/Johannesburg",
      midweekMeetingDay: "thursday",
      weekendMeetingDay: "sunday",
      publicTalkLabel: "Public talk",
      privacyNoticeEnabled: false,
      privacyNoticeRevision: 1,
      privacyNoticeText: null,
      privacyNoticeButtonLabel: "I understand",
    },
    participants: [
      {
        participantUid: "person_staged_01",
        displayName: "Chris Coordinator",
        groupLabel: "Group 1",
        roleKind: "coordinator",
        active: true,
        privacyNoticeRevisionAck: 1,
      },
    ],
    meetingWeeks: [],
    meetingParts: [],
    mobileDevices: [],
    deferredModules: [],
  };
}

type PreviewFn = (
  ctx: { db: ReturnType<typeof makeFakeDb>; user: { id: number } | null },
  input: PreviewMigrationBundleInput,
) => Promise<{
  ok: boolean;
  previewUid: string;
  previewExpiresAt: string;
  congregationName: string;
  participantsToCreate: number;
}>;

type ApplyFn = (
  ctx: { db: ReturnType<typeof makeFakeDb>; user: { id: number } | null },
  input: ApplyMigrationBundleInput,
) => Promise<{
  ok: boolean;
  congregationName: string;
  participantsCreated: number;
}>;

const runPreview = previewMigrationBundle as unknown as PreviewFn;
const runApply = applyMigrationBundle as unknown as ApplyFn;

describe("staged migration previews", () => {
  const originalDataKey = process.env.CLM_DATA_KEY;
  const originalTokenKey = process.env.CLM_TOKEN_KEY;
  const dataKeyHex = randomBytes(32).toString("hex");
  const tokenKeyHex = randomBytes(32).toString("hex");

  beforeEach(() => {
    process.env.CLM_DATA_KEY = dataKeyHex;
    process.env.CLM_TOKEN_KEY = tokenKeyHex;
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalDataKey === undefined) delete process.env.CLM_DATA_KEY;
    else process.env.CLM_DATA_KEY = originalDataKey;
    if (originalTokenKey === undefined) delete process.env.CLM_TOKEN_KEY;
    else process.env.CLM_TOKEN_KEY = originalTokenKey;
  });

  it("stages ciphertext without transferKey during preview and consumes it once on apply", async () => {
    const db = makeFakeDb();
    const transferKey = randomBytes(32).toString("hex");
    const bundleJson = encryptMigrationBundle(makeBundle("Central Congregation"), transferKey);

    const preview = await runPreview({ db, user: { id: 42 } }, { bundleJson, transferKey });

    expect(preview.ok).toBe(true);
    expect(preview.previewUid).toMatch(/^mprev_[a-f0-9]{24}$/);
    expect(db.system.migration_previews.rows).toHaveLength(1);

    const stored = db.system.migration_previews.rows[0]!;
    expect(stored.previewUid).toBe(preview.previewUid);
    expect(stored.createdByUserId).toBe(42);
    expect(stored.congregationName).toBe("Central Congregation");
    expect(stored.bundleJson).toBe(bundleJson);
    expect(stored.consumedAt).toBeUndefined();
    expect(JSON.stringify(stored)).not.toContain(transferKey);

    // Apply using only previewUid + transferKey (no repeated bundleJson)
    const applied = await runApply(
      { db, user: { id: 42 } },
      { previewUid: preview.previewUid, transferKey, confirmImport: "on" },
    );

    expect(applied.ok).toBe(true);
    expect(applied.congregationName).toBe("Central Congregation");
    expect(applied.participantsCreated).toBe(1);
    expect(typeof db.system.migration_previews.rows[0]?.consumedAt).toBe("string");

    // Replaying the same previewUid is rejected as already consumed
    await expect(
      runApply(
        { db, user: { id: 42 } },
        { previewUid: preview.previewUid, transferKey, confirmImport: "on" },
      ),
    ).rejects.toMatchObject({ status: 422, code: "preview_consumed" });
  });

  it("rejects expired staged previews after 15 minutes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T10:00:00.000Z"));

    const db = makeFakeDb();
    const transferKey = randomBytes(32).toString("hex");
    const bundleJson = encryptMigrationBundle(makeBundle("Expiry Test"), transferKey);

    const preview = await runPreview({ db, user: { id: 7 } }, { bundleJson, transferKey });

    vi.advanceTimersByTime(MIGRATION_PREVIEW_TTL_MS + 1000);

    await expect(
      runApply(
        { db, user: { id: 7 } },
        { previewUid: preview.previewUid, transferKey, confirmImport: "on" },
      ),
    ).rejects.toMatchObject({ status: 422, code: "preview_expired" });
  });

  it("rejects staged previews owned by another administrator", async () => {
    const db = makeFakeDb();
    const transferKey = randomBytes(32).toString("hex");
    const bundleJson = encryptMigrationBundle(makeBundle("Owner Isolation"), transferKey);

    const preview = await runPreview({ db, user: { id: 10 } }, { bundleJson, transferKey });

    await expect(
      runApply(
        { db, user: { id: 99 } },
        { previewUid: preview.previewUid, transferKey, confirmImport: "on" },
      ),
    ).rejects.toMatchObject({ status: 422, code: "preview_unavailable" });

    // Staged preview remains unconsumed for the original owner
    expect(db.system.migration_previews.rows[0]?.consumedAt).toBeUndefined();
  });

  it("prefers explicit non-empty bundleJson override when a staged previewUid is also sent", async () => {
    const db = makeFakeDb();
    const transferKey = randomBytes(32).toString("hex");
    const stagedBundleJson = encryptMigrationBundle(makeBundle("Staged Congregation"), transferKey);
    const overrideBundleJson = encryptMigrationBundle(
      makeBundle("Override Congregation"),
      transferKey,
    );

    const preview = await runPreview(
      { db, user: { id: 15 } },
      { bundleJson: stagedBundleJson, transferKey },
    );

    const applied = await runApply(
      { db, user: { id: 15 } },
      {
        previewUid: preview.previewUid,
        bundleJson: overrideBundleJson,
        transferKey,
        confirmImport: "on",
      },
    );

    expect(applied.ok).toBe(true);
    expect(applied.congregationName).toBe("Override Congregation");
    // Staged preview was bypassed by explicit override so it was not consumed
    expect(db.system.migration_previews.rows[0]?.consumedAt).toBeUndefined();
  });

  it("keeps staged preview unconsumed if transferKey decryption fails, and rejects missing bundle/previewUid", async () => {
    const db = makeFakeDb();
    const transferKey = randomBytes(32).toString("hex");
    const wrongTransferKey = randomBytes(32).toString("hex");
    const bundleJson = encryptMigrationBundle(makeBundle("Retry Congregation"), transferKey);

    const preview = await runPreview({ db, user: { id: 21 } }, { bundleJson, transferKey });

    // Wrong transfer key fails decryption without consuming the preview
    await expect(
      runApply(
        { db, user: { id: 21 } },
        { previewUid: preview.previewUid, transferKey: wrongTransferKey, confirmImport: "on" },
      ),
    ).rejects.toMatchObject({ status: 422, code: "invalid_bundle" });
    expect(db.system.migration_previews.rows[0]?.consumedAt).toBeUndefined();

    // Retry with the correct transfer key succeeds
    const applied = await runApply(
      { db, user: { id: 21 } },
      { previewUid: preview.previewUid, transferKey, confirmImport: "on" },
    );
    expect(applied.ok).toBe(true);
    expect(typeof db.system.migration_previews.rows[0]?.consumedAt).toBe("string");

    // Calling without previewUid or bundleJson returns 422
    await expect(
      runApply({ db, user: { id: 21 } }, { bundleJson: "   ", transferKey, confirmImport: "on" }),
    ).rejects.toMatchObject({ status: 422, code: "invalid_bundle" });
  });
});

interface VNode {
  type: unknown;
  props: Record<string, unknown> & { children?: unknown };
}

function serializeJsx(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(serializeJsx).join("");
  if (typeof node === "object" && "type" in node) {
    const vnode = node as VNode;
    if (typeof vnode.type === "function") {
      return serializeJsx(
        (vnode.type as (p: Record<string, unknown>) => unknown)(vnode.props ?? {}),
      );
    }
    if (typeof vnode.type === "symbol") {
      return serializeJsx(vnode.props?.children);
    }
    const tag = String(vnode.type);
    const attrs: string[] = [];
    for (const [k, v] of Object.entries(vnode.props ?? {})) {
      if (k === "children" || k === "action" || v === undefined || v === false || v === null)
        continue;
      const attrName = k === "className" ? "class" : k === "htmlFor" ? "for" : k;
      if (v === true) attrs.push(attrName);
      else attrs.push(`${attrName}="${String(v).replace(/"/g, "&quot;")}"`);
    }
    const open = attrs.length > 0 ? `<${tag} ${attrs.join(" ")}>` : `<${tag}>`;
    if (tag === "input") return open;
    return `${open}${serializeJsx(vnode.props?.children)}</${tag}>`;
  }
  return "";
}

const formStateStore = new Map<
  unknown,
  { values: Record<string, string>; result: unknown; error: { message: string } | null }
>();

vi.mock("spacepress/app", () => ({
  Link: ({
    href,
    className,
    children,
  }: {
    href: string;
    className?: string;
    children?: unknown;
  }) => ({
    type: "a",
    props: { href, className, children },
  }),
  useFormState: (action: unknown) =>
    formStateStore.get(action) ?? { values: {}, result: null, error: null },
}));

import WorkspaceImportPage from "../sp/app/workspace/import/page";

describe("WorkspaceImportPage staged preview & WCAG 2.2 accessibility", () => {
  beforeEach(() => {
    formStateStore.clear();
  });

  it("renders named forms via aria-labelledby, distinct step-qualified labels, and staged preview UI", async () => {
    const now = Date.now();
    const activeExpiry = new Date(now + 15 * 60 * 1000).toISOString();
    const expiredExpiry = new Date(now - 60 * 1000).toISOString();

    formStateStore.set(previewMigrationBundle, {
      values: {},
      result: {
        ok: true,
        previewUid: "mprev_preferred_0000000001",
        previewExpiresAt: activeExpiry,
        congregationName: "Central Congregation",
        exportedAt: "2026-12-25T12:00:00.000Z",
        participantsToCreate: 4,
        participantsToUpdate: 0,
        weeksToCreate: 2,
        weeksToUpdate: 0,
        partsToCreate: 6,
        partsToUpdate: 0,
        devicesToCreate: 2,
        devicesToUpdate: 0,
        devicesSkippedRevoked: 0,
        adminDevicesToCreate: 1,
        adminDevicesToUpdate: 0,
        deferredModules: [],
        extendedCounts: null,
      },
      error: null,
    });

    const previewsTable = new InMemoryTable([
      {
        id: 1,
        previewUid: "mprev_expired_000000000000",
        createdByUserId: 42,
        congregationName: "Old Expired",
        exportedAt: "2026-12-01T00:00:00.000Z",
        expiresAt: expiredExpiry,
        consumedAt: null,
      },
      {
        id: 2,
        previewUid: "mprev_preferred_0000000001",
        createdByUserId: 42,
        congregationName: "Central Congregation",
        exportedAt: "2026-12-25T12:00:00.000Z",
        expiresAt: activeExpiry,
        consumedAt: null,
      },
    ]);

    const tree = await WorkspaceImportPage({
      params: {},
      search: {},
      user: { id: 42, role: "admin" } as never,
      db: { migration_previews: previewsTable } as never,
    });
    const html = serializeJsx(tree);

    // WCAG SC 1.3.1 (ARIA16): named forms via aria-labelledby
    expect(html).toContain(
      '<h2 id="preview-backup-heading">1. Preview encrypted backup (dry run)</h2>',
    );
    expect(html).toContain('aria-labelledby="preview-backup-heading"');
    expect(html).toContain('<h2 id="apply-import-heading">2. Apply migration import</h2>');
    expect(html).toContain('aria-labelledby="apply-import-heading"');

    // WCAG SC 2.4.6 (G130, G131): distinct step-qualified labels
    expect(html).toContain(
      'for="previewBundleJson">Preview encrypted bundle JSON (.clm-migration.enc)</label>',
    );
    expect(html).toContain(
      'for="previewTransferKey">Preview one-time 32-byte transfer key</label>',
    );
    expect(html).toContain(
      'for="applyBundleJson">Apply encrypted bundle JSON (.clm-migration.enc)</label>',
    );
    expect(html).toContain('for="applyTransferKey">Apply one-time 32-byte transfer key</label>');

    // WCAG SC 3.3.7 (G221): staged preview hidden input, status strip, and collapsible override
    expect(html).toContain('type="hidden" name="previewUid" value="mprev_preferred_0000000001"');
    expect(html).toContain(
      "Staged backup ready: Central Congregation (exported 2026-12-25, expires in 15 min)",
    );
    expect(html).toContain(
      '<details class="override-details"><summary>Replace with a different encrypted bundle JSON</summary>',
    );
  });

  it("falls back to required manual applyBundleJson textarea when no active staged preview exists", async () => {
    const previewsTable = new InMemoryTable([
      {
        id: 1,
        previewUid: "mprev_consumed_00000000001",
        createdByUserId: 42,
        congregationName: "Already Used",
        exportedAt: "2026-12-25T12:00:00.000Z",
        expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        consumedAt: new Date().toISOString(),
      },
    ]);

    const tree = await WorkspaceImportPage({
      params: {},
      search: {},
      user: { id: 42, role: "admin" } as never,
      db: { migration_previews: previewsTable } as never,
    });
    const html = serializeJsx(tree);

    expect(html).not.toContain('name="previewUid"');
    expect(html).not.toContain("Staged backup ready:");
    expect(html).not.toContain("override-details");
    expect(html).toContain('id="applyBundleJson" name="bundleJson" rows="6" required');
  });
});

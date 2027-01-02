import { describe, expect, it } from "vitest";
import type { SystemDb } from "spacepress/server";
import {
  approveNoticeProposal,
  type NoticeProposalApprovalRecord,
} from "../sp/lib/notice-proposal-approval";

type Row = Record<string, unknown>;

function makeMockSystemDb(seed?: { notices?: Row[]; notice_proposals?: Row[] }) {
  const notices: Row[] = (seed?.notices ?? []).map((r) => ({ ...r }));
  const noticeProposals: Row[] = (seed?.notice_proposals ?? []).map((r) => ({ ...r }));
  const proposalUpdatePayloads: Row[] = [];
  let nextId = 100;

  const systemDb = {
    notices: {
      async list(opts?: { where?: Record<string, unknown>; limit?: number }) {
        let out = notices.filter((row) => {
          if (!opts?.where) return true;
          for (const [k, v] of Object.entries(opts.where)) {
            if (row[k] !== v) return false;
          }
          return true;
        });
        if (opts?.limit !== undefined) out = out.slice(0, opts.limit);
        return out;
      },
      async create(data: Row) {
        const row = { id: nextId++, ...data };
        notices.push(row);
        return row;
      },
      async update(id: number, data: Row) {
        const idx = notices.findIndex((r) => r.id === id);
        if (idx === -1) throw new Error(`Notice ${id} not found`);
        notices[idx] = { ...notices[idx], ...data };
        return notices[idx];
      },
    },
    notice_proposals: {
      async update(id: number, data: Row) {
        proposalUpdatePayloads.push({ ...data });
        const idx = noticeProposals.findIndex((r) => r.id === id);
        if (idx === -1) throw new Error(`Proposal ${id} not found`);
        noticeProposals[idx] = { ...noticeProposals[idx], ...data };
        return noticeProposals[idx];
      },
    },
  };

  return {
    systemDb: systemDb as unknown as SystemDb,
    notices,
    noticeProposals,
    proposalUpdatePayloads,
  };
}

function makeProposal(
  overrides: Partial<NoticeProposalApprovalRecord> = {},
): NoticeProposalApprovalRecord {
  return {
    id: 1,
    authorParticipantId: 7,
    authorName: "Brother Seven",
    title: "Hall maintenance",
    body: "Please meet at 9am Saturday.",
    category: "schedules",
    audienceType: "group",
    audienceGroupLabel: "Group 2",
    isStanding: false,
    expiryDays: 14,
    ...overrides,
  };
}

describe("approveNoticeProposal", () => {
  it("creates a new notice with all 14 fields and persists optional decisionNote when provided", async () => {
    const prop = makeProposal();
    const { systemDb, notices, noticeProposals, proposalUpdatePayloads } = makeMockSystemDb({
      notice_proposals: [{ ...prop, status: "waiting" }],
    });

    const nowIso = "2027-01-15T12:00:00.000Z";
    const res = await approveNoticeProposal(systemDb, {
      proposal: prop,
      decidedByName: "Admin One",
      nowIso,
      decisionNote: "Approved for Saturday",
    });

    expect(res).toEqual({ ok: true });
    expect(notices).toHaveLength(1);
    const created = notices[0]!;
    expect(String(created.noticeUid)).toMatch(/^notice-/);
    expect(created.title).toBe("Hall maintenance");
    expect(created.body).toBe("Please meet at 9am Saturday.");
    expect(created.category).toBe("schedules");
    expect(created.audienceType).toBe("group");
    expect(created.audienceGroupLabel).toBe("Group 2");
    expect(created.authorParticipantId).toBe(7);
    expect(created.authorName).toBe("Brother Seven");
    expect(created.isPinned).toBe(false);
    expect(created.isStanding).toBe(false);
    expect(typeof created.expiresAt).toBe("string");
    expect(String(created.revision)).toMatch(/^[0-9a-f]{32}$/);
    expect(created.createdAt).toBe(nowIso);
    expect(created.updatedAt).toBe(nowIso);

    expect(noticeProposals[0]).toMatchObject({
      status: "approved",
      decisionNote: "Approved for Saturday",
      decidedByName: "Admin One",
      decidedAt: nowIso,
    });
    expect(proposalUpdatePayloads[0]).toHaveProperty("decisionNote", "Approved for Saturday");
  });

  it("updates an existing active notice with matching baseRevision and omits decisionNote when not provided", async () => {
    const prop = makeProposal({
      noticeUid: "notice_existing_1",
      baseRevision: "rev_old_11111111",
      title: "Updated hall maintenance",
      body: "Meet at 10am instead.",
      isStanding: true,
    });
    const { systemDb, notices, noticeProposals, proposalUpdatePayloads } = makeMockSystemDb({
      notices: [
        {
          id: 50,
          noticeUid: "notice_existing_1",
          title: "Old title",
          body: "Old body",
          category: "general",
          audienceType: "all",
          isPinned: true,
          isStanding: false,
          revision: "rev_old_11111111",
          createdAt: "2027-01-01T00:00:00.000Z",
          updatedAt: "2027-01-01T00:00:00.000Z",
        },
      ],
      notice_proposals: [{ ...prop, status: "waiting" }],
    });

    const nowIso = "2027-01-16T08:30:00.000Z";
    const res = await approveNoticeProposal(systemDb, {
      proposal: prop,
      decidedByName: "Coordinator",
      nowIso,
    });

    expect(res).toEqual({ ok: true });
    expect(notices).toHaveLength(1);
    const updated = notices[0]!;
    expect(updated.title).toBe("Updated hall maintenance");
    expect(updated.body).toBe("Meet at 10am instead.");
    expect(updated.category).toBe("schedules");
    expect(updated.audienceType).toBe("group");
    expect(updated.audienceGroupLabel).toBe("Group 2");
    expect(updated.isStanding).toBe(true);
    expect(updated.expiresAt).toBe("9999-12-31 23:59:59");
    expect(updated.isPinned).toBe(true);
    expect(String(updated.revision)).toMatch(/^[0-9a-f]{32}$/);
    expect(updated.revision).not.toBe("rev_old_11111111");
    expect(updated.updatedAt).toBe(nowIso);

    expect(noticeProposals[0]).toMatchObject({
      status: "approved",
      decidedByName: "Coordinator",
      decidedAt: nowIso,
    });
    expect("decisionNote" in proposalUpdatePayloads[0]!).toBe(false);
  });

  it("returns notice_inactive when target notice is missing or turned off", async () => {
    const missingProp = makeProposal({
      noticeUid: "notice_missing",
      baseRevision: "rev_11111111",
    });
    const missingCtx = makeMockSystemDb({
      notice_proposals: [{ ...missingProp, status: "waiting" }],
    });

    const missingRes = await approveNoticeProposal(missingCtx.systemDb, {
      proposal: missingProp,
      decidedByName: "Admin",
      nowIso: "2027-01-16T09:00:00.000Z",
    });
    expect(missingRes).toEqual({ ok: false, reason: "notice_inactive" });
    expect(missingCtx.proposalUpdatePayloads).toHaveLength(0);

    const turnedOffProp = makeProposal({
      noticeUid: "notice_off_1",
      baseRevision: "rev_11111111",
    });
    const turnedOffCtx = makeMockSystemDb({
      notices: [
        {
          id: 51,
          noticeUid: "notice_off_1",
          revision: "rev_11111111",
          turnedOffAt: "2027-01-10T00:00:00.000Z",
        },
      ],
      notice_proposals: [{ ...turnedOffProp, status: "waiting" }],
    });

    const turnedOffRes = await approveNoticeProposal(turnedOffCtx.systemDb, {
      proposal: turnedOffProp,
      decidedByName: "Admin",
      nowIso: "2027-01-16T09:00:00.000Z",
    });
    expect(turnedOffRes).toEqual({ ok: false, reason: "notice_inactive" });
    expect(turnedOffCtx.proposalUpdatePayloads).toHaveLength(0);
  });

  it("returns revision_mismatch when baseRevision differs from current notice revision", async () => {
    const prop = makeProposal({
      noticeUid: "notice_stale_1",
      baseRevision: "rev_stale_1111",
    });
    const { systemDb, notices, proposalUpdatePayloads } = makeMockSystemDb({
      notices: [
        {
          id: 52,
          noticeUid: "notice_stale_1",
          title: "Newer title",
          revision: "rev_newer_2222",
        },
      ],
      notice_proposals: [{ ...prop, status: "waiting" }],
    });

    const res = await approveNoticeProposal(systemDb, {
      proposal: prop,
      decidedByName: "Admin",
      nowIso: "2027-01-16T09:00:00.000Z",
    });

    expect(res).toEqual({ ok: false, reason: "revision_mismatch" });
    expect(notices[0]!.title).toBe("Newer title");
    expect(proposalUpdatePayloads).toHaveLength(0);
  });
});

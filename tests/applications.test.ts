import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  reviewApplication,
  submitApplication,
  verifyApplicationEmail,
  type SubmitApplicationInput,
} from "../sp/actions";

type Row = Record<string, unknown> & { id: number };

interface ListOptions {
  where?: Record<string, unknown>;
  limit?: number;
}

interface SentMail {
  to: string;
  subject: string;
  text: string;
}

const ORIG_DATA_KEY = process.env.CLM_DATA_KEY;
const ORIG_TOKEN_KEY = process.env.CLM_TOKEN_KEY;
const ORIG_APP_MODE = process.env.CLM_APP_MODE;

function freshHexKey(): string {
  return randomBytes(32).toString("hex");
}

function restoreEnv(): void {
  if (ORIG_DATA_KEY === undefined) {
    delete process.env.CLM_DATA_KEY;
  } else {
    process.env.CLM_DATA_KEY = ORIG_DATA_KEY;
  }
  if (ORIG_TOKEN_KEY === undefined) {
    delete process.env.CLM_TOKEN_KEY;
  } else {
    process.env.CLM_TOKEN_KEY = ORIG_TOKEN_KEY;
  }
  if (ORIG_APP_MODE === undefined) {
    delete process.env.CLM_APP_MODE;
  } else {
    process.env.CLM_APP_MODE = ORIG_APP_MODE;
  }
}

function matchesWhere(row: Row, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  for (const [key, condition] of Object.entries(where)) {
    const value = row[key];
    if (condition !== null && typeof condition === "object" && !Array.isArray(condition)) {
      const ops = condition as Record<string, unknown>;
      if (Array.isArray(ops.in) && !ops.in.includes(value)) return false;
      if ("eq" in ops && value !== ops.eq) return false;
      if ("ne" in ops && value === ops.ne) return false;
    } else if (value !== condition) {
      return false;
    }
  }
  return true;
}

function createTable() {
  const rows: Row[] = [];
  let nextId = 1;
  return {
    rows,
    async list(opts?: ListOptions) {
      const filtered = rows.filter((r) => matchesWhere(r, opts?.where));
      const limit = opts?.limit ?? filtered.length;
      return filtered.slice(0, limit).map((r) => ({ ...r }));
    },
    async get(id: number) {
      const found = rows.find((r) => r.id === id);
      return found ? { ...found } : null;
    },
    async create(data: Record<string, unknown>) {
      const row: Row = { id: nextId++, ...data };
      rows.push(row);
      return { ...row };
    },
    async update(id: number, patch: Record<string, unknown>) {
      const found = rows.find((r) => r.id === id);
      if (!found) {
        throw new Error(`Row ${id} not found`);
      }
      Object.assign(found, patch);
      return { ...found };
    },
  };
}

function createHarness() {
  const congregation_applications = createTable();
  const congregations = createTable();
  const audit_events = createTable();
  const sentMail: SentMail[] = [];

  const db = {
    system: {
      congregation_applications,
      congregations,
      audit_events,
    },
  };

  const mail = {
    async send(msg: SentMail) {
      sentMail.push(msg);
    },
  };

  return {
    db: db as never,
    mail: mail as never,
    congregation_applications,
    congregations,
    audit_events,
    sentMail,
  };
}

function extractToken(mailText: string): string {
  const match = mailText.match(/\?token=([^\s]+)/);
  if (!match?.[1]) {
    throw new Error(`Verification token not found in email body: ${mailText}`);
  }
  return decodeURIComponent(match[1]);
}

function makeApplicationInput(overrides: Partial<SubmitApplicationInput> = {}): SubmitApplicationInput {
  return {
    congregationName: "Target Congregation",
    requestedSlug: "target-congregation",
    country: "South Africa",
    timezone: "Africa/Johannesburg",
    applicantName: "Test Applicant",
    applicantRole: "coordinator",
    applicantEmail: "applicant@example.invalid",
    agreementAccepted: "1",
    ...overrides,
  };
}

describe("congregation application slug reservation and admin decline", () => {
  beforeEach(() => {
    process.env.CLM_DATA_KEY = freshHexKey();
    process.env.CLM_TOKEN_KEY = freshHexKey();
    process.env.CLM_APP_MODE = "platform";
  });

  afterEach(() => {
    restoreEnv();
  });

  it("allows re-application when prior unverified or expired submissions exist and allows admin decline", async () => {
    const { db, mail, congregation_applications, sentMail } = createHarness();

    const squatResult = await (submitApplication as Function)(
      { db, mail },
      makeApplicationInput({
        applicantEmail: "squatter@example.invalid",
      }),
    );
    expect(squatResult.ok).toBe(true);
    expect(congregation_applications.rows).toHaveLength(1);

    // Simulate expired verification token on the squatter row
    congregation_applications.rows[0].verifyTokenExpiresAt = new Date(
      Date.now() - 3600 * 1000,
    ).toISOString();

    // Legitimate re-application for the same slug must succeed
    const legitimateResult = await (submitApplication as Function)(
      { db, mail },
      makeApplicationInput({
        applicantName: "Legitimate Coordinator",
        applicantEmail: "legit@example.invalid",
      }),
    );
    expect(legitimateResult.ok).toBe(true);
    expect(legitimateResult.requestedSlug).toBe("target-congregation");
    expect(sentMail).toHaveLength(2);

    // Admin must be able to decline the unverified squatter application
    const declineResult = await (reviewApplication as Function)(
      { db, user: { id: 1 } },
      {
        applicationId: squatResult.applicationRef,
        decision: "decline",
        decisionNote: "Spam / unverified squat",
      },
    );
    expect(declineResult).toEqual({
      ok: true,
      status: "declined",
      applicationId: squatResult.applicationRef,
    });
    expect(congregation_applications.rows[0].status).toBe("declined");
    expect(congregation_applications.rows[0].verifyTokenHash).toBeNull();
    expect(congregation_applications.rows[0].verifyTokenExpiresAt).toBeNull();
  });

  it("still blocks submitApplication when a pending_review or approved row exists behind >10 declined/unverified rows", async () => {
    const { db, mail, congregation_applications } = createHarness();

    // Seed 12 declined / unverified rows before the active pending_review row
    for (let i = 0; i < 6; i++) {
      await congregation_applications.create({
        congregationName: `Old Declined ${i}`,
        requestedSlug: "north-hills",
        country: "South Africa",
        timezone: "Africa/Johannesburg",
        applicantName: "Old Applicant",
        applicantRole: "coordinator",
        applicantEmail: `declined${i}@example.invalid`,
        agreementVersion: "2026-04",
        agreementAcceptedAt: new Date().toISOString(),
        emailVerified: false,
        status: "declined",
        createdAt: new Date().toISOString(),
      });
      await congregation_applications.create({
        congregationName: `Unverified ${i}`,
        requestedSlug: "north-hills",
        country: "South Africa",
        timezone: "Africa/Johannesburg",
        applicantName: "Unverified Applicant",
        applicantRole: "coordinator",
        applicantEmail: `unverified${i}@example.invalid`,
        agreementVersion: "2026-04",
        agreementAcceptedAt: new Date().toISOString(),
        emailVerified: false,
        status: "pending_verification",
        createdAt: new Date().toISOString(),
      });
    }

    await congregation_applications.create({
      congregationName: "North Hills",
      requestedSlug: "north-hills",
      country: "South Africa",
      timezone: "Africa/Johannesburg",
      applicantName: "Verified Coordinator",
      applicantRole: "coordinator",
      applicantEmail: "verified@example.invalid",
      agreementVersion: "2026-04",
      agreementAcceptedAt: new Date().toISOString(),
      emailVerified: true,
      status: "pending_review",
      createdAt: new Date().toISOString(),
    });

    await expect(
      (submitApplication as Function)(
        { db, mail },
        makeApplicationInput({
          congregationName: "Another North Hills",
          requestedSlug: "north-hills",
          applicantEmail: "another@example.invalid",
        }),
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: "slug_pending",
    });
  });

  it("handles concurrent email verification for the same slug without corrupting the loser", async () => {
    const { db, mail, congregation_applications, sentMail } = createHarness();

    await (submitApplication as Function)(
      { db, mail },
      makeApplicationInput({
        congregationName: "First Congregation",
        requestedSlug: "shared-slug",
        applicantEmail: "first@example.invalid",
      }),
    );
    await (submitApplication as Function)(
      { db, mail },
      makeApplicationInput({
        congregationName: "Second Congregation",
        requestedSlug: "shared-slug",
        applicantEmail: "second@example.invalid",
      }),
    );

    const firstToken = extractToken(sentMail[0].text);
    const secondToken = extractToken(sentMail[1].text);

    // First applicant verifies and moves to pending_review
    const firstVerify = await (verifyApplicationEmail as Function)(
      { db },
      { token: firstToken },
    );
    expect(firstVerify).toEqual({
      ok: true,
      congregationName: "First Congregation",
      requestedSlug: "shared-slug",
    });
    expect(congregation_applications.rows[0].status).toBe("pending_review");

    // Second applicant verifying the same slug gets 409 slug_pending and remains pending_verification
    await expect(
      (verifyApplicationEmail as Function)({ db }, { token: secondToken }),
    ).rejects.toMatchObject({
      status: 409,
      code: "slug_pending",
    });
    expect(congregation_applications.rows[1].status).toBe("pending_verification");
    expect(congregation_applications.rows[1].emailVerified).toBe(false);
  });

  it("rejects email verification with 409 slug_unavailable if a congregation already exists for the slug", async () => {
    const { db, mail, congregation_applications, congregations, sentMail } = createHarness();

    await (submitApplication as Function)(
      { db, mail },
      makeApplicationInput({
        congregationName: "Late Verifier",
        requestedSlug: "claimed-slug",
        applicantEmail: "late@example.invalid",
      }),
    );
    const token = extractToken(sentMail[0].text);

    // Congregation is provisioned before the applicant clicks verify
    await congregations.create({
      slug: "claimed-slug",
      name: "Existing Congregation",
      country: "South Africa",
      timezone: "Africa/Johannesburg",
      status: "active",
      createdAt: new Date().toISOString(),
    });

    await expect(
      (verifyApplicationEmail as Function)({ db }, { token }),
    ).rejects.toMatchObject({
      status: 409,
      code: "slug_unavailable",
    });
    expect(congregation_applications.rows[0].status).toBe("pending_verification");
  });

  it("clears verification tokens when declining an unverified application so old links cannot be verified", async () => {
    const { db, mail, congregation_applications, sentMail } = createHarness();

    const submitted = await (submitApplication as Function)(
      { db, mail },
      makeApplicationInput({
        requestedSlug: "declined-unverified",
        applicantEmail: "unverified@example.invalid",
      }),
    );
    const token = extractToken(sentMail[0].text);

    await (reviewApplication as Function)(
      { db, user: { id: 7 } },
      { applicationId: submitted.applicationRef, decision: "decline" },
    );

    expect(congregation_applications.rows[0].status).toBe("declined");
    expect(congregation_applications.rows[0].verifyTokenHash).toBeNull();
    expect(congregation_applications.rows[0].verifyTokenExpiresAt).toBeNull();

    await expect(
      (verifyApplicationEmail as Function)({ db }, { token }),
    ).rejects.toMatchObject({
      status: 400,
      code: "invalid_token",
    });
  });

  it("still refuses to approve pending_verification applications or decline terminal applications", async () => {
    const { db, mail } = createHarness();

    const submitted = await (submitApplication as Function)(
      { db, mail },
      makeApplicationInput({
        requestedSlug: "approval-guard",
        applicantEmail: "guard@example.invalid",
      }),
    );

    // Approving an unverified application must fail with 409 invalid_state
    await expect(
      (reviewApplication as Function)(
        { db, user: { id: 1 } },
        { applicationId: submitted.applicationRef, decision: "approve" },
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: "invalid_state",
    });

    // Declining it succeeds once
    await (reviewApplication as Function)(
      { db, user: { id: 1 } },
      { applicationId: submitted.applicationRef, decision: "decline" },
    );

    // Declining an already declined application fails with 409 invalid_state
    await expect(
      (reviewApplication as Function)(
        { db, user: { id: 1 } },
        { applicationId: submitted.applicationRef, decision: "decline" },
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: "invalid_state",
    });
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const rootDir = resolve(import.meta.dirname, "..");
const workflowPath = resolve(rootDir, ".github/workflows/ci.yml");
const agentsPath = resolve(rootDir, "AGENTS.md");

const REQUIRED_VERIFICATION_COMMANDS = [
  "npm run wp:build",
  "npm run typecheck",
  "npm run check",
  "npm test",
  "npm run sf:check",
];

interface WorkflowJob {
  name?: string;
  steps?: Array<{ name?: string; uses?: string; run?: string }>;
}

interface CiWorkflowDoc {
  name?: string;
  on?: {
    pull_request?: unknown;
    push?: {
      branches?: string[];
    };
  };
  permissions?: Record<string, string>;
  jobs?: Record<string, WorkflowJob>;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractDualTargetSection(markdown: string): string {
  const heading = "## Dual-target requirement";
  const start = markdown.indexOf(heading);
  expect(start).toBeGreaterThanOrEqual(0);
  const nextHeading = markdown.indexOf("\n## ", start + heading.length);
  return nextHeading === -1 ? markdown.slice(start) : markdown.slice(start, nextHeading);
}

describe("ci.yml workflow and AGENTS.md parity", () => {
  const workflowRaw = readFileSync(workflowPath, "utf8");
  const agentsMd = readFileSync(agentsPath, "utf8");
  const doc = parse(workflowRaw) as CiWorkflowDoc;

  it("runs on pull_request and pushes to main with read-only contents permission", () => {
    expect(doc.on).toBeDefined();
    expect("pull_request" in (doc.on ?? {})).toBe(true);
    expect(doc.on?.push?.branches).toContain("main");
    expect(doc.permissions).toEqual({ contents: "read" });
  });

  it("includes all five verification commands and runs wp:build before typecheck", () => {
    const jobs = doc.jobs ?? {};
    const allRunCommands = Object.values(jobs).flatMap((job) =>
      (job.steps ?? [])
        .map((step) => step.run)
        .filter((run): run is string => typeof run === "string")
        .map((run) => run.trim()),
    );

    for (const command of REQUIRED_VERIFICATION_COMMANDS) {
      expect(allRunCommands).toContain(command);
    }

    const typecheckJob = Object.values(jobs).find((job) =>
      (job.steps ?? []).some((step) => step.run?.trim() === "npm run typecheck"),
    );
    expect(typecheckJob).toBeDefined();

    const typecheckJobRuns = (typecheckJob?.steps ?? [])
      .map((step) => step.run?.trim())
      .filter((run): run is string => typeof run === "string");
    expect(typecheckJobRuns.indexOf("npm run wp:build")).toBeGreaterThanOrEqual(0);
    expect(typecheckJobRuns.indexOf("npm run wp:build")).toBeLessThan(
      typecheckJobRuns.indexOf("npm run typecheck"),
    );
  });

  it("documents every CI job status check name in AGENTS.md Dual-target requirement", () => {
    const jobs = doc.jobs ?? {};
    const statusCheckNames = Object.entries(jobs).map(
      ([jobId, job]) => job.name ?? jobId,
    );
    expect(statusCheckNames.length).toBeGreaterThan(0);

    const dualTargetSection = extractDualTargetSection(agentsMd);
    for (const checkName of statusCheckNames) {
      const pattern = new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(checkName)}(?![A-Za-z0-9_-])`);
      expect(dualTargetSection).toMatch(pattern);
    }
  });
});

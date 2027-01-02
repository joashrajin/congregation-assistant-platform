import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const rootDir = resolve(import.meta.dirname, "..");
const workflowsDir = resolve(rootDir, ".github/workflows");
const dependabotPath = resolve(rootDir, ".github/dependabot.yml");

const SHA_PINNED_ACTION_RE = /^[^@\s]+@[0-9a-f]{40}$/;
const USES_LINE_WITH_VERSION_COMMENT_RE = /^\s*(?:-\s*)?uses:\s*[^@\s]+@[0-9a-f]{40}\s+#\s+v\d+\.\d+\.\d+\s*$/;

interface WorkflowDoc {
  jobs?: Record<
    string,
    {
      uses?: string;
      steps?: Array<{
        name?: string;
        uses?: string;
      }>;
    }
  >;
}

export interface ActionUseViolation {
  location: string;
  uses: string;
}

export function findUnpinnedActionUses(workflowYaml: string): {
  totalUses: number;
  violations: ActionUseViolation[];
} {
  const doc = parse(workflowYaml) as WorkflowDoc | null;
  const violations: ActionUseViolation[] = [];
  let totalUses = 0;

  if (!doc || typeof doc !== "object" || !doc.jobs) {
    return { totalUses, violations };
  }

  for (const [jobId, job] of Object.entries(doc.jobs)) {
    if (typeof job.uses === "string") {
      totalUses += 1;
      if (!job.uses.startsWith("./") && !SHA_PINNED_ACTION_RE.test(job.uses)) {
        violations.push({ location: `jobs.${jobId}.uses`, uses: job.uses });
      }
    }

    if (!Array.isArray(job.steps)) {
      continue;
    }

    for (const [index, step] of job.steps.entries()) {
      if (typeof step.uses !== "string") {
        continue;
      }
      totalUses += 1;
      if (!step.uses.startsWith("./") && !SHA_PINNED_ACTION_RE.test(step.uses)) {
        const label = step.name ? `${jobId} -> ${step.name}` : `jobs.${jobId}.steps[${index}]`;
        violations.push({ location: label, uses: step.uses });
      }
    }
  }

  return { totalUses, violations };
}

describe("GitHub Actions SHA-pinning policy", () => {
  const workflowFiles = readdirSync(workflowsDir)
    .filter((file) => file.endsWith(".yml") || file.endsWith(".yaml"))
    .sort();

  it("finds repository workflow files to audit", () => {
    expect(workflowFiles).toEqual(["ci.yml", "release-wordpress.yml"]);
  });

  for (const file of workflowFiles) {
    it(`pins every uses: reference in .github/workflows/${file} to a 40-char commit SHA with a version comment`, () => {
      const content = readFileSync(resolve(workflowsDir, file), "utf8");
      const { totalUses, violations } = findUnpinnedActionUses(content);

      expect(totalUses).toBeGreaterThan(0);
      expect(violations).toEqual([]);

      const usesLines = content
        .split(/\r?\n/)
        .filter((line) => /^\s*(?:-\s*)?uses:\s*/.test(line));
      expect(usesLines.length).toBe(totalUses);

      for (const line of usesLines) {
        expect(line).toMatch(USES_LINE_WITH_VERSION_COMMENT_RE);
      }
    });
  }

  it("rejects mutable tag, branch, and short-SHA action references", () => {
    const unpinnedWorkflow = `
name: Unpinned Example
on: push
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - name: Mutable major tag
        uses: actions/checkout@v4
      - name: Mutable branch ref
        uses: actions/setup-node@main
      - name: Short commit SHA
        uses: actions/upload-artifact@cf430e0
      - name: Properly pinned action
        uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
`;

    const result = findUnpinnedActionUses(unpinnedWorkflow);
    expect(result.totalUses).toBe(4);
    expect(result.violations).toEqual([
      { location: "test -> Mutable major tag", uses: "actions/checkout@v4" },
      { location: "test -> Mutable branch ref", uses: "actions/setup-node@main" },
      { location: "test -> Short commit SHA", uses: "actions/upload-artifact@cf430e0" },
    ]);
  });

  it("configures Dependabot for weekly github-actions updates", () => {
    const content = readFileSync(dependabotPath, "utf8");
    const doc = parse(content) as {
      version: number;
      updates: Array<{
        "package-ecosystem": string;
        directory: string;
        schedule: { interval: string };
      }>;
    };

    expect(doc.version).toBe(2);
    expect(doc.updates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          "package-ecosystem": "github-actions",
          directory: "/",
          schedule: expect.objectContaining({ interval: "weekly" }),
        }),
      ]),
    );
  });
});

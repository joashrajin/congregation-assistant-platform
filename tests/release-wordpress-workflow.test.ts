import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const rootDir = resolve(import.meta.dirname, "..");
const workflowPath = resolve(rootDir, ".github/workflows/release-wordpress.yml");
const packageJsonPath = resolve(rootDir, "package.json");

const EXPECTED_ZIPS = [
  "spacepress-admin.zip",
  "spacepress-app-congregation-assistant.zip",
  "spacepress-identity.zip",
  "spacepress-runtime.zip",
];

describe("release-wordpress.yml workflow", () => {
  const workflow = readFileSync(workflowPath, "utf8");

  it("parses as valid GitHub Actions YAML with expected top-level structure", () => {
    const doc = parse(workflow) as {
      name: string;
      on: { push: { tags: string[] } };
      permissions: Record<string, string>;
      jobs: Record<
        string,
        {
          needs?: string;
          permissions?: Record<string, string>;
          steps: Array<{ name?: string; uses?: string; run?: string; env?: Record<string, string> }>;
        }
      >;
    };

    expect(doc.name).toBe("Release WordPress Plugins");
    expect(doc.on.push.tags).toEqual(["v*.*.*"]);
    expect(doc.permissions).toEqual({ contents: "read" });
    expect(Object.keys(doc.jobs)).toEqual(["build", "publish"]);
    expect(doc.jobs.build.permissions).toBeUndefined();
    expect(doc.jobs.publish.needs).toBe("build");
    expect(doc.jobs.publish.permissions).toEqual({
      contents: "write",
      "id-token": "write",
      attestations: "write",
    });

    for (const job of Object.values(doc.jobs)) {
      for (const step of job.steps) {
        if (typeof step.run === "string") {
          expect(step.run).not.toContain("${{ github.ref_name }}");
          expect(step.run).not.toContain("${{ github.event.");
        }
      }
    }
  });

  it("triggers on semver tag pushes matching v*.*.*", () => {
    expect(workflow).toMatch(/on:\s*\n\s+push:\s*\n\s+tags:\s*\n\s+-\s+['"]v\*\.\*\.\*['"]/);
  });

  it("sets read-only contents permission at the workflow level and elevates only in publish", () => {
    expect(workflow).toMatch(/^permissions:\n  contents: read$/m);

    const buildSection = workflow.slice(workflow.indexOf("  build:"), workflow.indexOf("  publish:"));
    const publishSection = workflow.slice(workflow.indexOf("  publish:"));

    expect(buildSection).not.toMatch(/permissions:/);
    expect(buildSection).not.toMatch(/contents:\s*write/);
    expect(buildSection).not.toMatch(/id-token:\s*write/);
    expect(buildSection).not.toMatch(/attestations:\s*write/);

    expect(publishSection).toMatch(/needs:\s*build/);
    expect(publishSection).toMatch(/contents:\s*write/);
    expect(publishSection).toMatch(/id-token:\s*write/);
    expect(publishSection).toMatch(/attestations:\s*write/);
  });

  it("never interpolates untrusted github.ref_name directly inside run blocks", () => {
    const runBlocks = [...workflow.matchAll(/^\s+run:\s*\|?\n([\s\S]*?)(?=\n\s{6}- |\n\s{2}\w+:|\s*$)/gm)];
    expect(runBlocks.length).toBeGreaterThan(0);

    for (const match of runBlocks) {
      const body = match[1] ?? "";
      expect(body).not.toContain("${{ github.ref_name }}");
      expect(body).not.toContain("${{ github.event.");
    }

    // Also check single-line run: steps
    const singleLineRuns = [...workflow.matchAll(/^\s+run:\s*(?!\|)(.+)$/gm)];
    for (const match of singleLineRuns) {
      const cmd = match[1] ?? "";
      expect(cmd).not.toContain("${{ github.ref_name }}");
      expect(cmd).not.toContain("${{ github.event.");
    }

    expect(workflow).toContain("RELEASE_TAG: ${{ github.ref_name }}");
  });

  it("runs all required verification and build commands in the build job", () => {
    const buildSection = workflow.slice(workflow.indexOf("  build:"), workflow.indexOf("  publish:"));
    expect(buildSection).toContain("run: npm ci");
    expect(buildSection).toContain("run: npm run wp:build");
    expect(buildSection).toContain("run: npm run typecheck");
    expect(buildSection).toContain("run: npm run check");
    expect(buildSection).toContain("run: npm test");
    // Unit tests run before wp:build for fast feedback on clean checkouts
    expect(buildSection.indexOf("run: npm test")).toBeLessThan(
      buildSection.indexOf("run: npm run wp:build"),
    );
    // wp:build must run before typecheck so sp/_generated/*.d.ts exist on clean checkouts
    expect(buildSection.indexOf("run: npm run wp:build")).toBeLessThan(
      buildSection.indexOf("run: npm run typecheck"),
    );
  });

  it("verifies all four plugin ZIPs, generates SHA256SUMS.txt, and uses a run-unique artifact name", () => {
    for (const zip of EXPECTED_ZIPS) {
      expect(workflow).toContain(zip);
    }
    expect(workflow).toContain("SHA256SUMS.txt");
    expect(workflow).toContain("wordpress-plugins-${{ github.run_id }}-${{ github.run_attempt }}");
    expect(workflow).toContain("actions/attest-build-provenance@v2");
    expect(workflow).toContain("--generate-notes");
    expect(workflow).toContain("--prerelease");
  });

  it("validates semver tags strictly and distinguishes prereleases", () => {
    const regexMatch = workflow.match(/semver_regex='([^']+)'/);
    expect(regexMatch).not.toBeNull();
    const semverRegex = new RegExp(regexMatch![1]);

    expect(semverRegex.test("v0.2.0")).toBe(true);
    expect(semverRegex.test("v1.12.3")).toBe(true);
    expect(semverRegex.test("v0.2.0-rc.1")).toBe(true);
    expect(semverRegex.test("v1.0.0-beta-2.1")).toBe(true);

    expect(semverRegex.test("0.2.0")).toBe(false);
    expect(semverRegex.test("v01.2.0")).toBe(false);
    expect(semverRegex.test("v1.2")).toBe(false);
    expect(semverRegex.test("v1.2.3; rm -rf /")).toBe(false);
    expect(semverRegex.test("v1.2.3$(id)")).toBe(false);
  });

  it("keeps package.json free of a top-level build script", () => {
    const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.build).toBeUndefined();
    expect(pkg.scripts?.["wp:build"]).toBe("spacepress build");
  });
});

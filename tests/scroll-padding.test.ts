import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const siteCss = readFileSync(resolve(import.meta.dirname, "../sp/app/site.css"), "utf8");

describe("responsive scroll-padding for sticky chrome (WCAG 2.2 SC 2.4.11 / C43)", () => {
  it("defines top and bottom scroll offset tokens in :root with safe-area insets", () => {
    const rootBlock = siteCss.match(/:root\s*\{[\s\S]*?\}/)?.[0] ?? "";
    expect(rootBlock).toMatch(/--scroll-offset-top:\s*calc\([^)]*env\(safe-area-inset-top\)\);/);
    expect(rootBlock).toMatch(
      /--scroll-offset-bottom:\s*calc\([^)]*env\(safe-area-inset-bottom\)\);/,
    );
  });

  it("reduces --scroll-offset-bottom at the 768px breakpoint when .bottom-nav is hidden", () => {
    expect(siteCss).toMatch(
      /@media\s*\(min-width:\s*768px\)\s*\{\s*:root\s*\{[\s\S]*?--scroll-offset-bottom:\s*calc\(1\.5rem\s*\+\s*env\(safe-area-inset-bottom\)\);[\s\S]*?\}\s*\}/,
    );
  });

  it("applies scroll-padding-top and scroll-padding-bottom to html using the custom properties", () => {
    const htmlBlock = siteCss.match(/html\s*\{[\s\S]*?\}/)?.[0] ?? "";
    expect(htmlBlock).toContain("scroll-padding-top: var(--scroll-offset-top);");
    expect(htmlBlock).toContain("scroll-padding-bottom: var(--scroll-offset-bottom);");
  });
});

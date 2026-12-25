import { afterEach, describe, expect, it } from "vitest";
import { getAppMode, isPlatformMode } from "../sp/lib/app-mode";

const ORIG_MODE = process.env.CLM_APP_MODE;

function restoreMode(): void {
  if (ORIG_MODE === undefined) {
    delete process.env.CLM_APP_MODE;
  } else {
    process.env.CLM_APP_MODE = ORIG_MODE;
  }
}

describe("CLM_APP_MODE switching", () => {
  afterEach(() => {
    restoreMode();
  });

  it("defaults to platform mode when unset or unrecognized", () => {
    delete process.env.CLM_APP_MODE;
    expect(getAppMode()).toBe("platform");
    expect(isPlatformMode()).toBe(true);

    process.env.CLM_APP_MODE = "unknown";
    expect(getAppMode()).toBe("platform");
    expect(isPlatformMode()).toBe(true);

    process.env.CLM_APP_MODE = "platform";
    expect(getAppMode()).toBe("platform");
    expect(isPlatformMode()).toBe(true);
  });

  it("activates congregation mode case-insensitively with trimming", () => {
    process.env.CLM_APP_MODE = "congregation";
    expect(getAppMode()).toBe("congregation");
    expect(isPlatformMode()).toBe(false);

    process.env.CLM_APP_MODE = "  CONGREGATION  ";
    expect(getAppMode()).toBe("congregation");
    expect(isPlatformMode()).toBe(false);
  });
});

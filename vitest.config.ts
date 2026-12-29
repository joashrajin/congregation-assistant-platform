import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

const jsxRuntimeStub = resolve(import.meta.dirname, "tests/stubs/spacepress-jsx-runtime.ts");

export default defineConfig({
  resolve: {
    alias: {
      "spacepress/jsx-dev-runtime": jsxRuntimeStub,
      "spacepress/jsx-runtime": jsxRuntimeStub,
    },
  },
});

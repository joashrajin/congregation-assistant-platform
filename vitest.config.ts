import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

const spacepressMock = resolve(import.meta.dirname, "tests/mocks/spacepress.ts");

export default defineConfig({
  resolve: {
    alias: [
      { find: /^spacepress$/, replacement: spacepressMock },
      { find: /^spacepress\/server$/, replacement: spacepressMock },
      { find: /^spacepress\/server\/wp$/, replacement: spacepressMock },
    ],
  },
});

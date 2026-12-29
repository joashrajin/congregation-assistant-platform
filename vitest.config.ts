import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    {
      name: "spacepress-test-virtual-entry",
      enforce: "pre",
      resolveId(id) {
        if (id === "spacepress") {
          return "\0virtual:spacepress";
        }
        return null;
      },
      load(id) {
        if (id === "\0virtual:spacepress") {
          return "export const mutation = (_opts, handler) => handler; export const query = (_opts, handler) => handler;";
        }
        return null;
      },
    },
  ],
});

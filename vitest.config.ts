import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    {
      name: "spacepress-vitest-virtual-stubs",
      enforce: "pre",
      resolveId(id) {
        if (id === "spacepress" || id === "spacepress/server" || id === "spacepress/server/wp") {
          return `\0virtual:${id}`;
        }
        return null;
      },
      load(id) {
        if (id === "\0virtual:spacepress") {
          return `
            export function mutation(_opts, handler) { return handler; }
            export function query(_opts, handler) { return handler; }
          `;
        }
        if (id === "\0virtual:spacepress/server") {
          return `
            export class HttpError extends Error {
              constructor(status, code, message, field) {
                super(message);
                this.status = status;
                this.code = code;
                this.field = field;
              }
            }
          `;
        }
        if (id === "\0virtual:spacepress/server/wp") {
          return `
            export function home_url(path = "") { return "https://example.test" + path; }
          `;
        }
        return null;
      },
    },
  ],
});

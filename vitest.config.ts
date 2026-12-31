import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

const jsxRuntimeStub = resolve(import.meta.dirname, "tests/stubs/spacepress-jsx-runtime.ts");

export default defineConfig({
  test: {
    setupFiles: ["./tests/setup-outbound-dns.ts"],
  },
  resolve: {
    alias: {
      "spacepress/jsx-dev-runtime": jsxRuntimeStub,
      "spacepress/jsx-runtime": jsxRuntimeStub,
    },
  },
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
            export function cron(_schedule, handler) {
              return { handler, enqueue: async () => ({ id: "stub" }) };
            }
            export function job(_optsOrHandler, maybeHandler) {
              const handler = typeof _optsOrHandler === "function" ? _optsOrHandler : maybeHandler;
              return { handler, enqueue: async () => ({ id: "stub" }) };
            }
            const fieldBuilder = () => {
              const chain = {
                optional: () => chain,
                default: () => chain,
                min: () => chain,
                max: () => chain,
                unique: () => chain,
                access: () => chain,
              };
              return chain;
            };
            export const f = {
              text: fieldBuilder,
              integer: fieldBuilder,
              boolean: fieldBuilder,
              timestamp: fieldBuilder,
              email: fieldBuilder,
              select: fieldBuilder,
              ref: fieldBuilder,
            };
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

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { transformWithOxc } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

interface VNode {
  tag: string | symbol | ((props: Record<string, unknown>) => unknown);
  props: Record<string, unknown>;
  children: unknown[];
}

const FRAGMENT = Symbol("Fragment");

function h(
  tag: VNode["tag"],
  props: Record<string, unknown> | null,
  ...children: unknown[]
): VNode {
  return { tag, props: props ?? {}, children };
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderToHtml(node: unknown): string {
  if (node === null || node === undefined || node === false || node === true) return "";
  if (typeof node === "string") return escapeHtml(node);
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map((c) => renderToHtml(c)).join("");
  if (typeof node !== "object" || !("tag" in node)) return "";

  const vnode = node as VNode;
  if (vnode.tag === FRAGMENT) {
    return vnode.children.map((c) => renderToHtml(c)).join("");
  }
  if (typeof vnode.tag === "function") {
    return renderToHtml(vnode.tag({ ...vnode.props, children: vnode.children }));
  }

  const tag = String(vnode.tag);
  const attrs: string[] = [];
  for (const [key, value] of Object.entries(vnode.props)) {
    if (key === "children" || value === undefined || value === false || value === null) continue;
    const attrName =
      key === "className"
        ? "class"
        : key === "strokeWidth"
          ? "stroke-width"
          : key === "strokeLinecap"
            ? "stroke-linecap"
            : key === "strokeLinejoin"
              ? "stroke-linejoin"
              : key;
    if (value === true) {
      attrs.push(attrName);
    } else {
      attrs.push(`${attrName}="${escapeHtml(String(value))}"`);
    }
  }
  const inner = vnode.children.map((c) => renderToHtml(c)).join("");
  return `<${tag}${attrs.length > 0 ? ` ${attrs.join(" ")}` : ""}>${inner}</${tag}>`;
}

async function loadLayout(platformMode: boolean): Promise<
  (props: { children: unknown; user?: { role?: string } | null }) => unknown
> {
  const fullPath = resolve(process.cwd(), "sp/app/layout.tsx");
  const source = readFileSync(fullPath, "utf8");
  const transformed = await transformWithOxc(source, fullPath, {
    jsx: { runtime: "classic", pragma: "__h", pragmaFrag: "__Fragment" },
  });
  const body = transformed.code
    .replace(/import\s+[\s\S]*?from\s+["'][^"']+["'];?/g, "")
    .replace(/import\s+["'][^"']+["'];?/g, "")
    .replace(/export\s+const\s+/g, "const ")
    .replace("export default function Layout", "function Layout");

  const Link = (props: Record<string, unknown>) =>
    h("a", { href: props.href, className: props.className }, props.children);

  const factory = new Function(
    "__h",
    "__Fragment",
    "Link",
    "isPlatformMode",
    `${body}\nreturn Layout;`,
  );

  return factory(h, FRAGMENT, Link, () => platformMode) as (props: {
    children: unknown;
    user?: { role?: string } | null;
  }) => unknown;
}

const SITE_CSS = readFileSync(resolve(process.cwd(), "sp/app/site.css"), "utf8");

const WCAG_SC_1_4_12_CSS = `
* {
  line-height: 1.5 !important;
  letter-spacing: 0.12em !important;
  word-spacing: 0.16em !important;
}
p {
  margin-bottom: 2em !important;
}
`;

function findChromiumBinary(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function getFreePort(): Promise<number> {
  return await new Promise((resolvePort, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(new Error("Could not allocate free port"));
        return;
      }
      const { port } = addr;
      server.close(() => resolvePort(port));
    });
    server.on("error", reject);
  });
}

class CdpSession {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (err: Error) => void }
  >();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data)) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
      };
      if (typeof msg.id === "number") {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(msg.error.message ?? "CDP error"));
          } else {
            entry.resolve(msg.result);
          }
        }
      }
    });
  }

  static async connect(wsUrl: string): Promise<CdpSession> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolveOpen, rejectOpen) => {
      ws.addEventListener("open", () => resolveOpen(), { once: true });
      ws.addEventListener("error", () => rejectOpen(new Error("Failed to connect to Chrome CDP")), {
        once: true,
      });
    });
    return new CdpSession(ws);
  }

  async send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T> {
    const id = this.nextId++;
    const promise = new Promise<unknown>((resolveCmd, rejectCmd) => {
      this.pending.set(id, { resolve: resolveCmd, reject: rejectCmd });
    });
    this.ws.send(JSON.stringify({ id, method, params }));
    return (await promise) as T;
  }

  close(): void {
    this.ws.close();
  }
}

interface LinkBox {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
  spanLeft: number;
  spanRight: number;
}

interface NavMetrics {
  docScrollWidth: number;
  innerWidth: number;
  navClientWidth: number;
  navScrollWidth: number;
  navClientHeight: number;
  navScrollHeight: number;
  navRectLeft: number;
  navRectRight: number;
  links: LinkBox[];
  focusedLastVisible: boolean;
  scrolledLastVisible: boolean;
}

function buildDocumentHtml(bodyHtml: string, injectWcagTextSpacing: boolean): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <style>${SITE_CSS}</style>
  ${injectWcagTextSpacing ? `<style>${WCAG_SC_1_4_12_CSS}</style>` : ""}
</head>
<body>${bodyHtml}</body>
</html>`;
}

describe("bottom-nav CSS rules", () => {
  it("uses content-sized tracks with contained horizontal scroll and 48px nowrap targets", () => {
    const bottomNavMatch = SITE_CSS.match(/\.bottom-nav\s*\{([^}]+)\}/);
    expect(bottomNavMatch).not.toBeNull();
    const bottomNavRule = bottomNavMatch![1];
    expect(bottomNavRule).toContain("grid-auto-columns: minmax(max-content, 1fr);");
    expect(bottomNavRule).not.toContain("minmax(0, 1fr)");
    expect(bottomNavRule).toContain("column-gap: 0.25rem;");
    expect(bottomNavRule).toContain("overflow-x: auto;");
    expect(bottomNavRule).toContain("overscroll-behavior-x: contain;");
    expect(bottomNavRule).toContain("scrollbar-width: thin;");
    expect(bottomNavRule).toContain("scroll-padding-inline: 0.5rem;");

    const linkMatch = SITE_CSS.match(/\.bottom-nav-link\s*\{([^}]+)\}/);
    expect(linkMatch).not.toBeNull();
    const linkRule = linkMatch![1];
    expect(linkRule).toContain("min-width: 48px;");
    expect(linkRule).toContain("min-height: 48px;");
    expect(linkRule).toContain("padding: 0.3rem 0.45rem;");
    expect(linkRule).toContain("white-space: nowrap;");
    expect(linkRule).toContain("scroll-margin-inline: 0.5rem;");
  });
});

const CHROME_BIN = findChromiumBinary();

describe.skipIf(!CHROME_BIN)("bottom-nav browser layout regression (WCAG 2.2 SC 1.4.12)", () => {
  let chromeProc: ChildProcess | null = null;
  let cdp: CdpSession | null = null;
  let userDataDir: string | null = null;

  beforeAll(async () => {
    const port = await getFreePort();
    userDataDir = mkdtempSync(join(tmpdir(), "clm-chrome-cdp-"));
    let stderr = "";
    chromeProc = spawn(
      CHROME_BIN!,
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        `--user-data-dir=${userDataDir}`,
        "--remote-debugging-address=127.0.0.1",
        `--remote-debugging-port=${port}`,
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    chromeProc.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 4000) {
        stderr += chunk.toString("utf8");
      }
    });

    const findOrCreatePageTarget = async (): Promise<string> => {
      const listRes = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (listRes.ok) {
        const targets = (await listRes.json()) as Array<{
          type: string;
          webSocketDebuggerUrl?: string;
        }>;
        const pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (pageTarget?.webSocketDebuggerUrl) {
          return pageTarget.webSocketDebuggerUrl;
        }
      }

      // Newer headless Chrome builds can expose the CDP HTTP endpoint before
      // creating a page target; explicitly open about:blank via PUT then GET.
      for (const method of ["PUT", "GET"] as const) {
        const newRes = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method });
        if (newRes.ok) {
          const target = (await newRes.json()) as { webSocketDebuggerUrl?: string };
          if (target.webSocketDebuggerUrl) {
            return target.webSocketDebuggerUrl;
          }
        }
      }
      return "";
    };

    let wsUrl = "";
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (chromeProc.exitCode !== null || chromeProc.signalCode !== null) {
        break;
      }
      try {
        wsUrl = await findOrCreatePageTarget();
        if (wsUrl) {
          break;
        }
      } catch {
        // Wait for Chrome to finish booting
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    if (!wsUrl) {
      const exitInfo =
        chromeProc.exitCode !== null || chromeProc.signalCode !== null
          ? ` (exited code=${chromeProc.exitCode}, signal=${chromeProc.signalCode})`
          : "";
      const detail = stderr.trim() ? `\nstderr: ${stderr.trim()}` : "";
      throw new Error(`Chrome headless failed to expose a CDP page target${exitInfo}${detail}`);
    }

    cdp = await CdpSession.connect(wsUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
  }, 30_000);

  afterAll(() => {
    cdp?.close();
    chromeProc?.kill("SIGKILL");
    if (userDataDir) {
      try {
        rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup races while Chrome exits
      }
    }
  });

  async function measureBottomNav(options: {
    platformMode: boolean;
    isAdmin: boolean;
    width: number;
    height: number;
    wcagTextSpacing: boolean;
  }): Promise<NavMetrics> {
    const Layout = await loadLayout(options.platformMode);
    const bodyHtml = renderToHtml(
      Layout({
        user: options.isAdmin ? { role: "admin" } : null,
        children: h("h1", null, "Congregation workspace"),
      }),
    );
    const docHtml = buildDocumentHtml(bodyHtml, options.wcagTextSpacing);

    await cdp!.send("Emulation.setDeviceMetricsOverride", {
      width: options.width,
      height: options.height,
      deviceScaleFactor: 1,
      mobile: true,
    });

    const { frameTree } = await cdp!.send<{ frameTree: { frame: { id: string } } }>(
      "Page.getFrameTree",
    );
    await cdp!.send("Page.setDocumentContent", {
      frameId: frameTree.frame.id,
      html: docHtml,
    });

    const evalResult = await cdp!.send<{
      result: { value: NavMetrics };
    }>("Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => {
        const nav = document.querySelector(".bottom-nav");
        const navRect = nav.getBoundingClientRect();
        const linkEls = Array.from(nav.querySelectorAll(".bottom-nav-link"));
        const links = linkEls.map((el) => {
          const r = el.getBoundingClientRect();
          const span = el.querySelector("span");
          const sr = span.getBoundingClientRect();
          return {
            text: span.textContent,
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            width: r.width,
            height: r.height,
            spanLeft: sr.left,
            spanRight: sr.right,
          };
        });

        // Verify keyboard focus scrolls an off-screen rightmost link into view,
        // and scrollIntoView brings it completely inside the scrollport.
        const lastLink = linkEls[linkEls.length - 1];
        lastLink.focus();
        const focusedRect = lastLink.getBoundingClientRect();
        const focusedLastVisible =
          focusedRect.left >= navRect.left - 0.5 && focusedRect.right <= navRect.right + 0.5;

        lastLink.scrollIntoView({ inline: "nearest", block: "nearest" });
        const scrolledRect = lastLink.getBoundingClientRect();
        const scrolledLastVisible =
          scrolledRect.left >= navRect.left - 0.5 && scrolledRect.right <= navRect.right + 0.5;

        return {
          docScrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          navClientWidth: nav.clientWidth,
          navScrollWidth: nav.scrollWidth,
          navClientHeight: nav.clientHeight,
          navScrollHeight: nav.scrollHeight,
          navRectLeft: navRect.left,
          navRectRight: navRect.right,
          links,
          focusedLastVisible,
          scrolledLastVisible,
        };
      })()`,
    });

    return evalResult.result.value;
  }

  function assertNoOverlapOrOverflow(metrics: NavMetrics, expectedLabels: string[]): void {
    expect(metrics.links.map((l) => l.text)).toEqual(expectedLabels);

    // Zero document-level horizontal overflow (SC 1.4.10 Reflow)
    expect(metrics.docScrollWidth).toBeLessThanOrEqual(metrics.innerWidth);

    // No vertical scrollbar inside the single-row bottom bar
    expect(metrics.navScrollHeight).toBeLessThanOrEqual(metrics.navClientHeight);

    // First link is not clipped past the left edge
    expect(metrics.links[0].left).toBeGreaterThanOrEqual(0);
    expect(metrics.links[0].spanLeft).toBeGreaterThanOrEqual(0);

    // Every link meets 48x48px target size (SC 2.5.8) and stays on a single row
    const firstTop = metrics.links[0].top;
    for (const link of metrics.links) {
      expect(link.height).toBeGreaterThanOrEqual(48);
      expect(link.width).toBeGreaterThanOrEqual(48);
      expect(Math.abs(link.top - firstTop)).toBeLessThanOrEqual(1);
      // Label fits inside its own link padding box
      expect(link.spanLeft).toBeGreaterThanOrEqual(link.left - 0.5);
      expect(link.spanRight).toBeLessThanOrEqual(link.right + 0.5);
    }

    // Zero horizontal overlap between adjacent links or their labels (SC 1.4.12 / F104)
    for (let i = 1; i < metrics.links.length; i++) {
      const prev = metrics.links[i - 1];
      const curr = metrics.links[i];
      expect(curr.left).toBeGreaterThanOrEqual(prev.right);
      expect(curr.spanLeft).toBeGreaterThan(prev.spanRight);
    }

    // The rightmost link is reachable within the .bottom-nav scrollport
    expect(metrics.scrolledLastVisible).toBe(true);
  }

  it("prevents overlap and clipping at 320x640 with WCAG 2.2 SC 1.4.12 text spacing (5 admin links)", async () => {
    const metrics = await measureBottomNav({
      platformMode: true,
      isAdmin: true,
      width: 320,
      height: 640,
      wcagTextSpacing: true,
    });

    assertNoOverlapOrOverflow(metrics, ["Overview", "Workspace", "Queue", "Apply", "Account"]);
    // Contained horizontal scroll activates inside .bottom-nav when 5 spaced labels exceed 320px
    expect(metrics.navScrollWidth).toBeGreaterThan(metrics.navClientWidth);
    // Focusing the off-screen rightmost link scrolls it into view automatically
    expect(metrics.focusedLastVisible).toBe(true);
  });

  it("prevents overlap and clipping at 390x844 with WCAG 2.2 SC 1.4.12 text spacing (5 admin links)", async () => {
    const metrics = await measureBottomNav({
      platformMode: true,
      isAdmin: true,
      width: 390,
      height: 844,
      wcagTextSpacing: true,
    });

    assertNoOverlapOrOverflow(metrics, ["Overview", "Workspace", "Queue", "Apply", "Account"]);
  });

  it("keeps equal-width non-scrolling layout at 390x844 with standard spacing (5 admin links)", async () => {
    const metrics = await measureBottomNav({
      platformMode: true,
      isAdmin: true,
      width: 390,
      height: 844,
      wcagTextSpacing: false,
    });

    assertNoOverlapOrOverflow(metrics, ["Overview", "Workspace", "Queue", "Apply", "Account"]);
    expect(metrics.navScrollWidth).toBeLessThanOrEqual(metrics.navClientWidth);
  });

  it("prevents overlap and clipping at 320x640 with SC 1.4.12 text spacing in workspace mode (4 links)", async () => {
    const metrics = await measureBottomNav({
      platformMode: false,
      isAdmin: false,
      width: 320,
      height: 640,
      wcagTextSpacing: true,
    });

    assertNoOverlapOrOverflow(metrics, ["Workspace", "Schedule", "Devices", "Account"]);
  });
});

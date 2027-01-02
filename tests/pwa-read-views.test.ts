import { describe, expect, it, vi } from "vitest";
import { GET as getClientHtml } from "../sp/app/app/client/route";
import { GET as getClientJs } from "../sp/app/app/client.js/route";

interface PlainRouteResponse {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

function asPlain(res: unknown): PlainRouteResponse {
  return res as PlainRouteResponse;
}

class FakeClassList {
  private readonly getClasses: () => string[];
  private readonly setClasses: (next: string[]) => void;

  constructor(getClasses: () => string[], setClasses: (next: string[]) => void) {
    this.getClasses = getClasses;
    this.setClasses = setClasses;
  }

  toggle(name: string, force?: boolean): boolean {
    const set = new Set(this.getClasses());
    const shouldAdd = force === undefined ? !set.has(name) : force;
    if (shouldAdd) {
      set.add(name);
    } else {
      set.delete(name);
    }
    this.setClasses(Array.from(set));
    return shouldAdd;
  }

  contains(name: string): boolean {
    return this.getClasses().includes(name);
  }
}

class FakeTextNode {
  textContent: string;
  parentNode: FakeElement | null = null;
  constructor(text: string) {
    this.textContent = text;
  }
}

type FakeNode = FakeElement | FakeTextNode;

class FakeElement {
  readonly tagName: string;
  id = "";
  type = "";
  className = "";
  value = "";
  placeholder = "";
  maxLength = 0;
  min = "";
  max = "";
  step = "";
  checked = false;
  disabled = false;
  style: Record<string, string> = {};
  children: FakeNode[] = [];
  parentNode: FakeElement | null = null;
  focusCalls = 0;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev: unknown) => unknown>>();
  private _text = "";
  private readonly onFocus?: (el: FakeElement) => void;
  private readonly onDetach?: (node: FakeNode) => void;

  readonly classList = new FakeClassList(
    () => this.className.split(/\s+/).filter(Boolean),
    (next) => {
      this.className = next.join(" ");
    },
  );

  constructor(
    tagName: string,
    hooks?: { onFocus?: (el: FakeElement) => void; onDetach?: (node: FakeNode) => void },
  ) {
    this.tagName = tagName.toUpperCase();
    this.onFocus = hooks?.onFocus;
    this.onDetach = hooks?.onDetach;
  }

  get firstChild(): FakeNode | null {
    return this.children[0] ?? null;
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this.children.map((c) => c.textContent).join("");
  }

  set textContent(val: string) {
    this.children = [];
    this._text = String(val);
  }

  setAttribute(name: string, value: string): void {
    const key = name.toLowerCase();
    this.attrs.set(key, String(value));
    if (key === "id") this.id = String(value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name.toLowerCase()) ?? null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name.toLowerCase());
  }

  appendChild(child: FakeNode): FakeNode {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: FakeNode): FakeNode {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      this.onDetach?.(child);
    }
    return child;
  }

  addEventListener(type: string, fn: (ev: unknown) => unknown): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  focus(): void {
    this.focusCalls += 1;
    this.onFocus?.(this);
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (selector === "button[data-tab]" && cur.tagName === "BUTTON" && cur.getAttribute("data-tab")) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const targetTag = selector.toUpperCase();
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (child instanceof FakeElement) {
          if (child.tagName === targetTag) out.push(child);
          visit(child);
        }
      }
    };
    visit(this);
    return out;
  }

  dispatchClick(): void {
    const ev = { target: this };
    let cur: FakeElement | null = this;
    while (cur) {
      const fns = cur.listeners.get("click") ?? [];
      for (const fn of fns) fn(ev);
      cur = cur.parentNode;
    }
  }

  dispatchKeydown(key: string): { defaultPrevented: boolean } {
    const ev = {
      key,
      target: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    let cur: FakeElement | null = this;
    while (cur) {
      const fns = cur.listeners.get("keydown") ?? [];
      for (const fn of fns) fn(ev);
      cur = cur.parentNode;
    }
    return { defaultPrevented: ev.defaultPrevented };
  }
}

interface DeferredResponse {
  resolve: (res: { ok: boolean; status: number; json: () => Promise<unknown> }) => void;
  reject: (err: Error) => void;
}

function makeResponse(status: number, payload: unknown): {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
} {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

function collectElements(root: FakeElement): FakeElement[] {
  const out: FakeElement[] = [];
  const visit = (node: FakeElement): void => {
    for (const child of node.children) {
      if (child instanceof FakeElement) {
        out.push(child);
        visit(child);
      }
    }
  };
  visit(root);
  return out;
}

function collectTexts(root: FakeElement): string[] {
  const out: string[] = [];
  const visit = (node: FakeElement): void => {
    if (node.children.length === 0) {
      if (node.textContent) out.push(node.textContent);
      return;
    }
    for (const child of node.children) {
      if (child instanceof FakeElement) {
        visit(child);
      } else if (child.textContent) {
        out.push(child.textContent);
      }
    }
  };
  visit(root);
  return out;
}

async function flushAsync(turns = 12): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

interface SandboxOptions {
  paired?: boolean;
  windowProps?: Record<string, unknown>;
  navigatorProps?: Record<string, unknown>;
  notification?: Record<string, unknown>;
  fetchImpl: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
    ok: boolean;
    status: number;
    json: () => Promise<unknown>;
  }>;
}

function containsNode(root: FakeNode, target: FakeNode | null): boolean {
  if (!target) return false;
  if (root === target) return true;
  if (!(root instanceof FakeElement)) return false;
  for (const child of root.children) {
    if (containsNode(child, target)) return true;
  }
  return false;
}

function createSandbox(js: string, options: SandboxOptions) {
  const elements = new Map<string, FakeElement>();
  const body = new FakeElement("body");
  let activeElement: FakeElement = body;
  const hooks = {
    onFocus: (el: FakeElement) => {
      activeElement = el;
    },
    onDetach: (node: FakeNode) => {
      if (containsNode(node, activeElement)) {
        activeElement = body;
      }
    },
  };
  const makeEl = (tag: string): FakeElement => new FakeElement(tag, hooks);
  const register = (id: string, tag = "div", className = ""): FakeElement => {
    const el = makeEl(tag);
    el.id = id;
    el.className = className;
    elements.set(id, el);
    return el;
  };

  register("status", "p", "muted");
  const pairView = register("pair-view", "section", "card");
  const pairHeading = makeEl("h2");
  pairHeading.textContent = "Connect this device";
  pairView.appendChild(pairHeading);
  register("app-view", "section", "hidden");
  const tabBar = register("tab-bar", "nav", "hidden");
  register("content", "div", "card");
  register("pair-error", "p", "err hidden");
  register("app-error", "p", "err hidden");
  register("pair-mode", "select");
  register("pair-code", "input");
  register("device-name", "input");
  register("pair-btn", "button");
  register("refresh-btn", "button");
  register("disconnect-btn", "button");

  for (const tab of ["home", "schedule", "notices", "reports", "hall", "lookup"]) {
    const btn = makeEl("button");
    btn.type = "button";
    btn.setAttribute("data-tab", tab);
    btn.textContent = tab;
    tabBar.appendChild(btn);
  }

  const storage = new Map<string, string>();
  if (options.paired !== false) {
    storage.set(
      "clm_pwa_device_v1",
      JSON.stringify({
        deviceId: "dev_test_01",
        accessToken: "test_token_placeholder_00000000000000000000",
        privateKeyPkcs8: "AAAA",
      }),
    );
  }

  const signedCanonicals: Array<{ url: string; canonical: string }> = [];
  let lastFetchUrl = "";
  const fetchCalls: Array<{ url: string; method: string; signal?: AbortSignal }> = [];

  const fakeDocument = {
    body,
    get activeElement() {
      return activeElement;
    },
    getElementById: (id: string) => elements.get(id) ?? null,
    createElement: (tag: string) => makeEl(tag),
    createTextNode: (text: string) => new FakeTextNode(text),
    write: () => {
      throw new Error("document.write is forbidden");
    },
  };

  const fakeLocalStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, v);
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
  };

  const fakeCrypto = {
    getRandomValues: (arr: Uint8Array) => {
      arr.fill(7);
      return arr;
    },
    subtle: {
      digest: async () => new Uint8Array(32).buffer,
      importKey: async () => ({}),
      sign: async (_alg: unknown, _key: unknown, data: Uint8Array) => {
        signedCanonicals.push({
          url: lastFetchUrl,
          canonical: new TextDecoder().decode(data),
        });
        return new Uint8Array(64).buffer;
      },
      generateKey: async () => ({ publicKey: {}, privateKey: {} }),
      exportKey: async () => new Uint8Array(32).buffer,
    },
  };

  const fakeFetch = async (
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
  ) => {
    lastFetchUrl = url;
    fetchCalls.push({ url, method: init?.method ?? "GET", signal: init?.signal });
    return options.fetchImpl(url, init);
  };

  const fakeWindow = { ...(options.windowProps ?? {}) };
  const fakeNavigator = { ...(options.navigatorProps ?? {}) };

  const runner = new Function(
    "document",
    "localStorage",
    "crypto",
    "fetch",
    "window",
    "navigator",
    "Notification",
    "URLSearchParams",
    "AbortController",
    "TextEncoder",
    "btoa",
    "atob",
    js,
  );

  runner(
    fakeDocument,
    fakeLocalStorage,
    fakeCrypto,
    fakeFetch,
    fakeWindow,
    fakeNavigator,
    options.notification,
    URLSearchParams,
    AbortController,
    TextEncoder,
    (s: string) => Buffer.from(s, "binary").toString("base64"),
    (s: string) => Buffer.from(s, "base64").toString("binary"),
  );

  const clickTab = (name: string): void => {
    const btn = tabBar.querySelectorAll("button").find((b) => b.getAttribute("data-tab") === name);
    if (!btn) throw new Error(`Tab button not found: ${name}`);
    btn.dispatchClick();
  };

  return {
    el: (id: string) => elements.get(id)!,
    body,
    activeElement: () => fakeDocument.activeElement,
    storage,
    signedCanonicals,
    fetchCalls,
    clickTab,
  };
}

describe("Companion PWA read-only parity views", () => {
  it("renders accessible HTML shell with Lookup tab and strict CSP", async () => {
    const res = asPlain(await getClientHtml());
    expect(res.status).toBe(200);
    const headers = res.headers ?? {};
    const csp = headers["content-security-policy"] ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("no-referrer");
    expect(headers["cache-control"]).toBe("no-store");

    const html = String(res.body ?? "");
    expect(html).toContain('id="status" class="muted" aria-live="polite"');
    expect(html).toContain('id="content" class="card" aria-live="polite"');
    expect(html).toContain('data-tab="home" class="active" aria-current="page"');
    expect(html).toContain('data-tab="schedule"');
    expect(html).toContain('data-tab="notices"');
    expect(html).toContain('data-tab="reports"');
    expect(html).toContain('data-tab="hall"');
    expect(html).toContain('data-tab="lookup"');
    expect(html).toContain('<script src="/app/client.js" defer></script>');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
    expect(html).not.toMatch(/\bon[a-z]+\s*=/i);
  });

  it("enforces textContent-only DOM rendering and avoids unsafe sinks or console token leaks", async () => {
    const res = asPlain(await getClientJs());
    expect(res.status).toBe(200);
    const headers = res.headers ?? {};
    expect(headers["content-type"]).toContain("application/javascript");
    expect(headers["cache-control"]).toBe("no-store");
    expect(headers["x-content-type-options"]).toBe("nosniff");

    const js = String(res.body ?? "");
    expect(() => new Function(js)).not.toThrow();

    expect(js).not.toContain("innerHTML");
    expect(js).not.toContain("outerHTML");
    expect(js).not.toContain("insertAdjacentHTML");
    expect(js).not.toContain("dangerouslySetInnerHTML");
    expect(js).not.toContain("document.write");
    expect(js).not.toMatch(/\beval\s*\(/);
    expect(js).not.toMatch(/\bconsole\.(log|info|warn|error|debug)\s*\(/);
  });

  it("fetches /clm-mobile/v1/messages?board=1 with canonical sorted query signing and renders title/isPinned safely", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    const xssTitle = '<img src=x onerror=alert(1)>';
    const xssBody = '<script>alert("xss")</script> Elders note';

    const app = createSandbox(js, {
      fetchImpl: async (url) => {
        if (url === "/clm-mobile/v1/me") {
          return makeResponse(200, {
            mode: "participant",
            isAdministrator: false,
            participant: { displayName: "Test Member" },
          });
        }
        if (url === "/clm-mobile/v1/web-push/subscription") {
          return makeResponse(200, { vapidPublicKey: null, subscribed: false });
        }
        if (url === "/clm-mobile/v1/messages?board=1") {
          return makeResponse(200, {
            messages: [
              {
                id: "n1",
                title: xssTitle,
                body: xssBody,
                authorName: "Coordinator",
                createdAt: "2026-12-01 10:00:00",
                isPinned: true,
              },
            ],
          });
        }
        return makeResponse(404, { message: "Unexpected " + url });
      },
    });

    await flushAsync();
    app.clickTab("notices");
    await flushAsync();

    // Exact URL includes ?board=1
    expect(app.fetchCalls.some((c) => c.url === "/clm-mobile/v1/messages?board=1")).toBe(true);

    // Canonical request signs pathname without query string + sorted query JSON
    const boardCanonical = app.signedCanonicals.find((entry) =>
      entry.canonical.includes('{"board":"1"}'),
    );
    expect(boardCanonical).toBeDefined();
    expect(boardCanonical!.canonical.split("\n")[2]).toBe("/clm-mobile/v1/messages");
    expect(boardCanonical!.canonical.split("\n")[3]).toBe('{"board":"1"}');

    // Renders title, Pinned badge, and raw XSS text strictly via textContent (no <img> or <script> elements)
    const content = app.el("content");
    const texts = collectTexts(content);
    expect(texts).toContain(xssTitle);
    expect(texts).toContain("Pinned");
    expect(texts.some((t) => t.includes(xssBody))).toBe(true);
    const createdTags = collectElements(content).map((e) => e.tagName);
    expect(createdTags).not.toContain("IMG");
    expect(createdTags).not.toContain("SCRIPT");

    // Non-admin does NOT see Post a Notice form
    expect(texts).not.toContain("Post a Notice");
  });

  it("renders specialEvents[].type badge and valid ARIA tablist/tab/aria-selected semantics", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    const app = createSandbox(js, {
      fetchImpl: async (url) => {
        if (url === "/clm-mobile/v1/me") {
          return makeResponse(200, {
            mode: "participant",
            isAdministrator: false,
            participant: { displayName: "Test Member" },
          });
        }
        if (url === "/clm-mobile/v1/web-push/subscription") {
          return makeResponse(200, { vapidPublicKey: null, subscribed: false });
        }
        if (url === "/clm-mobile/v1/assignments") {
          return makeResponse(200, {
            assignments: [
              { title: "Bible Reading", meetingDate: "2026-12-10", roleLabel: "Student" },
            ],
            specialEvents: [
              {
                id: "ev1",
                type: "circuit-visit",
                label: "CO Visit Week",
                startDate: "2026-12-14",
                endDate: "2026-12-20",
              },
            ],
          });
        }
        return makeResponse(404, { message: "Unexpected " + url });
      },
    });

    await flushAsync();
    app.clickTab("schedule");
    await flushAsync();

    const content = app.el("content");
    const texts = collectTexts(content);
    expect(texts).toContain("CO Visit Week");
    expect(texts).toContain("circuit-visit");

    // Non-admin must NOT see Requests subtab
    const tablist = collectElements(content).find((el) => el.getAttribute("role") === "tablist");
    expect(tablist).toBeDefined();
    const tabs = tablist!.querySelectorAll("button");
    expect(tabs.map((t) => t.textContent)).toEqual(["My Parts", "Congregation"]);
    expect(tabs[0].getAttribute("role")).toBe("tab");
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(tabs[0].getAttribute("aria-pressed")).toBeNull();
    expect(tabs[1].getAttribute("role")).toBe("tab");
    expect(tabs[1].getAttribute("aria-selected")).toBe("false");
    expect(tabs[1].getAttribute("aria-pressed")).toBeNull();
  });

  it("shows Requests subtab and Post a Notice form for administrators", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    const app = createSandbox(js, {
      fetchImpl: async (url) => {
        if (url === "/clm-mobile/v1/me") {
          return makeResponse(200, {
            mode: "admin",
            isAdministrator: true,
            participant: { displayName: "Admin User" },
          });
        }
        if (url === "/clm-mobile/v1/web-push/subscription") {
          return makeResponse(200, { vapidPublicKey: null, subscribed: false });
        }
        if (url === "/clm-mobile/v1/assignments") {
          return makeResponse(200, { assignments: [], specialEvents: [] });
        }
        if (url === "/clm-mobile/v1/assignment-notices") {
          return makeResponse(200, {
            publisherNotices: [
              { part: "Talk #1", participantName: "Member A", date: "2026-12-12", kind: "swap" },
            ],
            handledNotices: [],
          });
        }
        if (url === "/clm-mobile/v1/messages?board=1") {
          return makeResponse(200, { messages: [] });
        }
        return makeResponse(404, { message: "Unexpected " + url });
      },
    });

    await flushAsync();
    app.clickTab("schedule");
    await flushAsync();

    const schedTabs = collectElements(app.el("content")).filter(
      (el) => el.getAttribute("role") === "tab",
    );
    expect(schedTabs.map((t) => t.textContent)).toEqual(["My Parts", "Congregation", "Requests"]);

    // Click Requests subtab
    schedTabs[2].dispatchClick();
    await flushAsync();
    expect(collectTexts(app.el("content"))).toContain("Talk #1");

    // Admin sees Post a Notice form on Notices tab
    app.clickTab("notices");
    await flushAsync();
    expect(collectTexts(app.el("content"))).toContain("Post a Notice");
  });

  it("clears stale credentials and returns to pair-view on 401", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    const app = createSandbox(js, {
      fetchImpl: async () => makeResponse(401, { message: "Token expired" }),
    });

    await flushAsync();

    expect(app.storage.get("clm_pwa_device_v1")).toBeUndefined();
    expect(app.el("pair-view").classList.contains("hidden")).toBe(false);
    expect(app.el("app-view").classList.contains("hidden")).toBe(true);
    expect(app.el("tab-bar").classList.contains("hidden")).toBe(true);
    expect(app.el("pair-error").textContent).toBe(
      "Session expired or unauthorized. Please reconnect this device.",
    );
    expect(app.el("status").textContent).toBe(
      "Session expired or unauthorized. Please reconnect this device.",
    );
  });

  it("prevents stale responses from overwriting active tab or repopulating after disconnect", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    let hallDeferred: DeferredResponse | null = null;
    let meDeferred: DeferredResponse | null = null;
    let meCalls = 0;

    const app = createSandbox(js, {
      fetchImpl: (url) => {
        if (url === "/clm-mobile/v1/me") {
          meCalls += 1;
          if (meCalls === 1) {
            return Promise.resolve(
              makeResponse(200, {
                mode: "participant",
                isAdministrator: false,
                participant: { displayName: "Initial User" },
              }),
            );
          }
          return new Promise((resolve, reject) => {
            meDeferred = { resolve, reject };
          });
        }
        if (url === "/clm-mobile/v1/web-push/subscription") {
          return Promise.resolve(makeResponse(200, { vapidPublicKey: null, subscribed: false }));
        }
        if (url === "/clm-mobile/v1/hall-duties") {
          return new Promise((resolve, reject) => {
            hallDeferred = { resolve, reject };
          });
        }
        if (url === "/clm-mobile/v1/reports") {
          return Promise.resolve(makeResponse(200, { months: [] }));
        }
        if (url === "/clm-mobile/v1/disconnect") {
          return Promise.resolve(makeResponse(200, { ok: true }));
        }
        return Promise.resolve(makeResponse(404, {}));
      },
    });

    await flushAsync();

    // Start slow Hall request, then quickly switch to Reports
    app.clickTab("hall");
    await flushAsync(2);
    expect(hallDeferred).not.toBeNull();

    app.clickTab("reports");
    await flushAsync();
    expect(collectTexts(app.el("content"))).toContain("Field Service Reports");

    // Late Hall resolution must NOT overwrite Reports
    hallDeferred!.resolve(
      makeResponse(200, {
        thisWeek: "2026-12-07",
        weeks: [{ weekStart: "2026-12-07", cleaning: { label: "Group A" }, gardening: { label: "Group B" } }],
      }),
    );
    await flushAsync();
    expect(collectTexts(app.el("content"))).toContain("Field Service Reports");
    expect(collectTexts(app.el("content"))).not.toContain("Shared Hall Duties");

    // Now test disconnect during in-flight /clm-mobile/v1/me (use #refresh-btn to bypass fresh cache)
    app.clickTab("home");
    app.el("refresh-btn").dispatchClick();
    await flushAsync(2);
    expect(meDeferred).not.toBeNull();

    app.el("disconnect-btn").dispatchClick();
    await flushAsync();
    expect(app.el("status").textContent).toBe("Disconnected.");

    // Late /me response must NOT restore "Paired as ..." or content
    meDeferred!.resolve(
      makeResponse(200, {
        mode: "participant",
        isAdministrator: false,
        participant: { displayName: "Stale Ghost" },
      }),
    );
    await flushAsync();
    expect(app.el("status").textContent).toBe("Disconnected.");
    expect(collectTexts(app.el("content"))).not.toContain("Stale Ghost");
    expect(app.storage.get("clm_pwa_device_v1")).toBeUndefined();
  });

  it("synchronizes aria-current='page' across tab switches and reconnect", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    const app = createSandbox(js, {
      fetchImpl: async (url) => {
        if (url === "/clm-mobile/v1/me") {
          return makeResponse(200, {
            mode: "participant",
            isAdministrator: false,
            participant: { displayName: "Test Member" },
          });
        }
        if (url === "/clm-mobile/v1/web-push/subscription") {
          return makeResponse(200, { vapidPublicKey: null, subscribed: false });
        }
        if (url === "/clm-mobile/v1/assignments") {
          return makeResponse(200, { assignments: [], specialEvents: [] });
        }
        if (url === "/clm-mobile/v1/public-talks") {
          return makeResponse(200, { talks: [], awayTalks: [] });
        }
        if (url === "/clm-mobile/v1/disconnect") {
          return makeResponse(200, { ok: true });
        }
        if (url === "/clm-mobile/v1/pair") {
          return makeResponse(200, {
            deviceId: "dev_repaired_02",
            accessToken: "test_token_repaired_0000000000000000000",
          });
        }
        return makeResponse(404, { message: "Unexpected " + url });
      },
    });

    const tabButtons = () => app.el("tab-bar").querySelectorAll("button");
    const assertCurrentTab = (expected: string) => {
      for (const btn of tabButtons()) {
        const tab = btn.getAttribute("data-tab");
        if (tab === expected) {
          expect(btn.classList.contains("active")).toBe(true);
          expect(btn.getAttribute("aria-current")).toBe("page");
        } else {
          expect(btn.classList.contains("active")).toBe(false);
          expect(btn.getAttribute("aria-current")).toBeNull();
        }
      }
    };

    await flushAsync();
    assertCurrentTab("home");

    app.clickTab("schedule");
    await flushAsync();
    assertCurrentTab("schedule");

    app.clickTab("lookup");
    await flushAsync();
    assertCurrentTab("lookup");

    // Disconnect and pair again; updateView() must re-sync aria-current="page" to home
    app.el("disconnect-btn").dispatchClick();
    await flushAsync();
    app.el("pair-code").value = "123456";
    app.el("pair-btn").dispatchClick();
    await flushAsync();
    assertCurrentTab("home");
  });

  it("launches /me and /web-push/subscription in parallel on Home and still renders Home if push lookup fails", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    let meDeferred: DeferredResponse | null = null;
    let pushDeferred: DeferredResponse | null = null;

    const app = createSandbox(js, {
      fetchImpl: (url) => {
        if (url === "/clm-mobile/v1/me") {
          return new Promise((resolve, reject) => {
            meDeferred = { resolve, reject };
          });
        }
        if (url === "/clm-mobile/v1/web-push/subscription") {
          return new Promise((resolve, reject) => {
            pushDeferred = { resolve, reject };
          });
        }
        return Promise.resolve(makeResponse(404, {}));
      },
    });

    await flushAsync(4);

    // Both requests must be started concurrently before either resolves (1 RTT instead of 2)
    expect(meDeferred).not.toBeNull();
    expect(pushDeferred).not.toBeNull();
    expect(app.fetchCalls.map((c) => c.url)).toEqual([
      "/clm-mobile/v1/me",
      "/clm-mobile/v1/web-push/subscription",
    ]);

    // Resolve /me and fail push lookup; Promise.allSettled must still render Home + push error
    meDeferred!.resolve(
      makeResponse(200, {
        mode: "participant",
        isAdministrator: false,
        participant: { displayName: "Parallel User" },
      }),
    );
    pushDeferred!.resolve(makeResponse(500, { message: "Push service unavailable" }));
    await flushAsync();

    const texts = collectTexts(app.el("content"));
    expect(texts).toContain("Parallel User");
    expect(texts).toContain("Quick Lookup");
    expect(texts).toContain("Could not load push settings.");
    expect(texts).toContain("Push service unavailable");
  });

  it("aborts in-flight /web-push/subscription on tab switch and suppresses late DOM mutation", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    let meDeferred: DeferredResponse | null = null;
    let pushDeferred: DeferredResponse | null = null;
    let pushSignal: AbortSignal | undefined;

    const app = createSandbox(js, {
      fetchImpl: (url, init) => {
        if (url === "/clm-mobile/v1/me") {
          return new Promise((resolve, reject) => {
            meDeferred = { resolve, reject };
          });
        }
        if (url === "/clm-mobile/v1/web-push/subscription") {
          pushSignal = init?.signal;
          return new Promise((resolve, reject) => {
            pushDeferred = { resolve, reject };
          });
        }
        if (url === "/clm-mobile/v1/reports") {
          return Promise.resolve(makeResponse(200, { months: [] }));
        }
        return Promise.resolve(makeResponse(404, {}));
      },
    });

    await flushAsync(4);
    expect(pushSignal).toBeDefined();
    expect(pushSignal!.aborted).toBe(false);

    // Switch to Reports while Home /me and /web-push/subscription are still in flight
    app.clickTab("reports");
    await flushAsync();

    expect(pushSignal!.aborted).toBe(true);
    expect(collectTexts(app.el("content"))).toContain("Field Service Reports");

    // Late resolution of both Home requests must NOT overwrite Reports
    meDeferred!.resolve(
      makeResponse(200, {
        mode: "participant",
        isAdministrator: false,
        participant: { displayName: "Late Home" },
      }),
    );
    pushDeferred!.resolve(makeResponse(200, { vapidPublicKey: "BKey", subscribed: true }));
    await flushAsync();

    const texts = collectTexts(app.el("content"));
    expect(texts).toContain("Field Service Reports");
    expect(texts).not.toContain("Late Home");
    expect(texts).not.toContain("Notifications are enabled for this device.");
  });

  it("launches /me and tab data concurrently on cold Schedule and Notices loads", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    const pending: Array<{ url: string; deferred: DeferredResponse }> = [];

    const app = createSandbox(js, {
      fetchImpl: (url) =>
        new Promise((resolve, reject) => {
          pending.push({ url, deferred: { resolve, reject } });
        }),
    });

    await flushAsync(4);
    // Home started /me and /web-push/subscription; switch immediately to Schedule while currentMe is still null
    pending.length = 0;
    app.clickTab("schedule");
    await flushAsync(4);

    expect(pending.map((p) => p.url)).toEqual([
      "/clm-mobile/v1/me",
      "/clm-mobile/v1/assignments",
    ]);

    // Before Schedule resolves, switch to Notices while currentMe is still null
    pending.length = 0;
    app.clickTab("notices");
    await flushAsync(4);

    expect(pending.map((p) => p.url)).toEqual([
      "/clm-mobile/v1/me",
      "/clm-mobile/v1/messages?board=1",
    ]);

    // Resolve Notices pair
    pending[0].deferred.resolve(
      makeResponse(200, {
        mode: "admin",
        isAdministrator: true,
        participant: { displayName: "Cold Admin" },
      }),
    );
    pending[1].deferred.resolve(
      makeResponse(200, {
        messages: [{ id: "m1", title: "Cold Notice", body: "Loaded in 1 RTT", isPinned: false }],
      }),
    );
    await flushAsync();

    const texts = collectTexts(app.el("content"));
    expect(texts).toContain("Notice Board");
    expect(texts).toContain("Post a Notice");
    expect(texts).toContain("Cold Notice");
  });

  it("serves cached tabs/subtabs immediately without Loading flash, revalidates when stale, and bypasses cache on #refresh-btn", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    let nowMs = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);

    let assignmentsVersion = 1;
    let scheduleVersion = 1;
    let hallVersion = 1;
    let staleHallDeferred: DeferredResponse | null = null;

    try {
      const app = createSandbox(js, {
        fetchImpl: (url) => {
          if (url === "/clm-mobile/v1/me") {
            return Promise.resolve(
              makeResponse(200, {
                mode: "participant",
                isAdministrator: false,
                participant: { displayName: "Cached Member" },
              }),
            );
          }
          if (url === "/clm-mobile/v1/web-push/subscription") {
            return Promise.resolve(makeResponse(200, { vapidPublicKey: null, subscribed: false }));
          }
          if (url === "/clm-mobile/v1/assignments") {
            return Promise.resolve(
              makeResponse(200, {
                assignments: [{ title: `My Part v${assignmentsVersion}`, meetingDate: "2026-12-10" }],
                specialEvents: [],
              }),
            );
          }
          if (url === "/clm-mobile/v1/schedule") {
            return Promise.resolve(
              makeResponse(200, {
                weeks: [{ meetingDate: `Week v${scheduleVersion}`, parts: [] }],
              }),
            );
          }
          if (url === "/clm-mobile/v1/hall-duties") {
            if (hallVersion === 2) {
              return new Promise((resolve, reject) => {
                staleHallDeferred = { resolve, reject };
              });
            }
            return Promise.resolve(
              makeResponse(200, {
                thisWeek: "2026-12-07",
                weeks: [{ weekStart: `Hall v${hallVersion}`, cleaning: { label: "G1" }, gardening: { label: "G2" } }],
              }),
            );
          }
          return Promise.resolve(makeResponse(404, {}));
        },
      });

      await flushAsync();
      const countUrl = (u: string) => app.fetchCalls.filter((c) => c.url === u).length;

      // Initial Home load: 1 /me + 1 /web-push/subscription
      expect(countUrl("/clm-mobile/v1/me")).toBe(1);
      expect(countUrl("/clm-mobile/v1/web-push/subscription")).toBe(1);

      // Load Schedule (My Parts), switch to Congregation, switch back to My Parts
      app.clickTab("schedule");
      await flushAsync();
      expect(collectTexts(app.el("content"))).toContain("My Part v1");
      expect(countUrl("/clm-mobile/v1/assignments")).toBe(1);

      const congBtn = collectElements(app.el("content")).find(
        (el) => el.getAttribute("role") === "tab" && el.textContent === "Congregation",
      );
      congBtn!.dispatchClick();
      await flushAsync();
      expect(collectTexts(app.el("content"))).toContain("Week v1");
      expect(countUrl("/clm-mobile/v1/schedule")).toBe(1);

      // Switch back to My Parts synchronously -> renders cached content immediately with NO "Loading..." flash and 0 new requests
      const myPartsBtn = collectElements(app.el("content")).find(
        (el) => el.getAttribute("role") === "tab" && el.textContent === "My Parts",
      );
      myPartsBtn!.dispatchClick();
      expect(collectTexts(app.el("content"))).toContain("My Part v1");
      expect(collectTexts(app.el("content"))).not.toContain("Loading...");
      await flushAsync();
      expect(countUrl("/clm-mobile/v1/assignments")).toBe(1);

      // Switch back to Home -> renders cached Home immediately with 0 new requests (before: 2 requests per visit; after: 0)
      app.clickTab("home");
      expect(collectTexts(app.el("content"))).toContain("Cached Member");
      expect(collectTexts(app.el("content"))).not.toContain("Loading...");
      await flushAsync();
      expect(countUrl("/clm-mobile/v1/me")).toBe(1);
      expect(countUrl("/clm-mobile/v1/web-push/subscription")).toBe(1);

      // Load Hall once, then switch away
      app.clickTab("hall");
      await flushAsync();
      expect(collectTexts(app.el("content"))).toContain("Hall v1");
      expect(countUrl("/clm-mobile/v1/hall-duties")).toBe(1);

      app.clickTab("home");
      await flushAsync();

      // Advance time past 30s fresh TTL -> returning to Hall renders cached Hall v1 immediately AND refreshes in background
      nowMs += 35_000;
      hallVersion = 2;
      app.clickTab("hall");
      expect(collectTexts(app.el("content"))).toContain("Hall v1");
      expect(collectTexts(app.el("content"))).not.toContain("Loading...");
      await flushAsync(4);
      expect(staleHallDeferred).not.toBeNull();
      expect(countUrl("/clm-mobile/v1/hall-duties")).toBe(2);

      // Background revalidation resolves with Hall v2 and updates active tab
      staleHallDeferred!.resolve(
        makeResponse(200, {
          thisWeek: "2026-12-14",
          weeks: [{ weekStart: "Hall v2", cleaning: { label: "G3" }, gardening: { label: "G4" } }],
        }),
      );
      await flushAsync();
      expect(collectTexts(app.el("content"))).toContain("Hall v2");

      // Clicking #refresh-btn on a fresh cached tab MUST bypass cache and fetch fresh data
      assignmentsVersion = 2;
      app.clickTab("schedule");
      await flushAsync();
      const beforeRefreshCount = countUrl("/clm-mobile/v1/assignments");
      assignmentsVersion = 3;
      app.el("refresh-btn").dispatchClick();
      await flushAsync();
      expect(countUrl("/clm-mobile/v1/assignments")).toBe(beforeRefreshCount + 1);
      expect(collectTexts(app.el("content"))).toContain("My Part v3");
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("invalidates affected cache entries after posting a notice, saving a report, or toggling push notifications", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    let noticesVersion = 1;
    let reportsVersion = 1;
    let pushSubscribed = false;

    const notificationMock = {
      requestPermission: async () => "granted",
    };

    const app = createSandbox(js, {
      windowProps: { PushManager: {}, Notification: notificationMock },
      navigatorProps: {
        serviceWorker: {
          register: async () => ({}),
          ready: Promise.resolve({
            pushManager: {
              subscribe: async () => ({
                toJSON: () => ({
                  endpoint: "https://push.example/sub",
                  keys: { p256dh: "p256dh_val", auth: "auth_val" },
                }),
              }),
              getSubscription: async () => ({ unsubscribe: async () => true }),
            },
          }),
        },
      },
      notification: notificationMock,
      fetchImpl: async (url, init) => {
        const method = init?.method ?? "GET";
        if (url === "/clm-mobile/v1/me") {
          return makeResponse(200, {
            mode: "admin",
            isAdministrator: true,
            participant: { displayName: "Admin Tester" },
          });
        }
        if (url === "/clm-mobile/v1/web-push/subscription") {
          if (method === "PUT") {
            pushSubscribed = true;
            return makeResponse(200, { vapidPublicKey: "AAAA", subscribed: true });
          }
          if (method === "DELETE") {
            pushSubscribed = false;
            return makeResponse(200, { ok: true });
          }
          return makeResponse(200, { vapidPublicKey: "AAAA", subscribed: pushSubscribed });
        }
        if (url === "/clm-mobile/v1/messages?board=1" && method === "GET") {
          return makeResponse(200, {
            messages: [{ id: `n${noticesVersion}`, title: `Notice v${noticesVersion}`, body: "Body" }],
          });
        }
        if (url === "/clm-mobile/v1/messages" && method === "POST") {
          noticesVersion += 1;
          return makeResponse(201, { ok: true });
        }
        if (url === "/clm-mobile/v1/reports" && method === "GET") {
          return makeResponse(200, {
            months: [
              {
                year: 2026,
                month: 12,
                label: `2026-12 (v${reportsVersion})`,
                due: true,
                report: reportsVersion > 1 ? { sharedInMinistry: true, locked: false } : null,
              },
            ],
          });
        }
        if (url === "/clm-mobile/v1/reports" && method === "PUT") {
          reportsVersion += 1;
          return makeResponse(200, { ok: true });
        }
        return makeResponse(404, {});
      },
    });

    await flushAsync();
    const countGet = (u: string) =>
      app.fetchCalls.filter((c) => c.url === u && c.method === "GET").length;

    // 1. Toggle push notifications -> invalidates /web-push/subscription cache
    expect(countGet("/clm-mobile/v1/web-push/subscription")).toBe(1);
    const enableBtn = collectElements(app.el("content")).find(
      (el) => el.tagName === "BUTTON" && el.textContent === "Enable notifications",
    );
    expect(enableBtn).toBeDefined();
    enableBtn!.dispatchClick();
    await flushAsync();

    // Switch away and back to Home -> must fetch fresh push subscription status
    app.clickTab("notices");
    await flushAsync();
    expect(collectTexts(app.el("content"))).toContain("Notice v1");
    expect(countGet("/clm-mobile/v1/messages?board=1")).toBe(1);

    app.clickTab("home");
    await flushAsync();
    expect(countGet("/clm-mobile/v1/web-push/subscription")).toBe(2);
    expect(collectTexts(app.el("content"))).toContain("Notifications are enabled for this device.");

    // Disable push notifications -> invalidates /web-push/subscription cache again
    const disableBtn = collectElements(app.el("content")).find(
      (el) => el.tagName === "BUTTON" && el.textContent === "Disable notifications",
    );
    expect(disableBtn).toBeDefined();
    disableBtn!.dispatchClick();
    await flushAsync();

    app.clickTab("notices");
    await flushAsync();
    app.clickTab("home");
    await flushAsync();
    expect(countGet("/clm-mobile/v1/web-push/subscription")).toBe(3);
    expect(collectTexts(app.el("content"))).toContain("Notifications are currently disabled for this device.");

    // 2. Post a notice -> invalidates /messages?board=1 and renders fresh notice
    app.clickTab("notices");
    await flushAsync();
    const textarea = collectElements(app.el("content")).find((el) => el.tagName === "TEXTAREA");
    const postBtn = collectElements(app.el("content")).find(
      (el) => el.tagName === "BUTTON" && el.textContent === "Post notice",
    );
    textarea!.value = "Fresh congregation notice";
    postBtn!.dispatchClick();
    await flushAsync();
    expect(countGet("/clm-mobile/v1/messages?board=1")).toBe(2);
    expect(collectTexts(app.el("content"))).toContain("Notice v2");

    // 3. Save a report -> invalidates /reports so returning to Reports fetches fresh data
    app.clickTab("reports");
    await flushAsync();
    expect(collectTexts(app.el("content"))).toContain("2026-12 (v1)");
    expect(countGet("/clm-mobile/v1/reports")).toBe(1);

    const saveBtn = collectElements(app.el("content")).find(
      (el) => el.tagName === "BUTTON" && el.textContent === "Save report",
    );
    saveBtn!.dispatchClick();
    await flushAsync();

    app.clickTab("home");
    await flushAsync();
    app.clickTab("reports");
    await flushAsync();
    expect(countGet("/clm-mobile/v1/reports")).toBe(2);
    expect(collectTexts(app.el("content"))).toContain("2026-12 (v2)");
  });

  it("clears all cached entries on disconnect, 401, and new device pairing", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    let userLabel = "User One";
    let force401 = false;

    const app = createSandbox(js, {
      fetchImpl: async (url) => {
        if (url === "/clm-mobile/v1/pair") {
          return makeResponse(200, {
            deviceId: "dev_new_02",
            accessToken: "new_token_placeholder_00000000000000000000",
          });
        }
        if (url === "/clm-mobile/v1/disconnect") {
          return makeResponse(200, { ok: true });
        }
        if (force401) {
          return makeResponse(401, { message: "Unauthorized" });
        }
        if (url === "/clm-mobile/v1/me") {
          return makeResponse(200, {
            mode: "participant",
            isAdministrator: false,
            participant: { displayName: userLabel },
          });
        }
        if (url === "/clm-mobile/v1/web-push/subscription") {
          return makeResponse(200, { vapidPublicKey: null, subscribed: false });
        }
        if (url === "/clm-mobile/v1/hall-duties") {
          return makeResponse(200, { weeks: [{ weekStart: userLabel, cleaning: "A", gardening: "B" }] });
        }
        return makeResponse(404, {});
      },
    });

    await flushAsync();
    expect(collectTexts(app.el("content"))).toContain("User One");

    // Disconnect must clear cache; pairing as User Two must fetch fresh data
    app.el("disconnect-btn").dispatchClick();
    await flushAsync();

    userLabel = "User Two";
    app.el("pair-code").value = "123456";
    app.el("pair-btn").dispatchClick();
    await flushAsync();

    expect(collectTexts(app.el("content"))).toContain("User Two");
    expect(collectTexts(app.el("content"))).not.toContain("User One");

    // Trigger 401 on Hall tab -> clears cache; re-pairing as User Three must fetch fresh data
    force401 = true;
    app.clickTab("hall");
    await flushAsync();
    expect(app.el("pair-view").classList.contains("hidden")).toBe(false);

    force401 = false;
    userLabel = "User Three";
    app.el("pair-code").value = "654321";
    app.el("pair-btn").dispatchClick();
    await flushAsync();

    expect(collectTexts(app.el("content"))).toContain("User Three");
    expect(collectTexts(app.el("content"))).not.toContain("User Two");
  });

  it("renders complete ARIA tablist/tabpanel semantics, roving tabindex, and arrow/Home/End keyboard navigation", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    const app = createSandbox(js, {
      fetchImpl: async (url) => {
        if (url === "/clm-mobile/v1/me") {
          return makeResponse(200, {
            mode: "admin",
            isAdministrator: true,
            participant: { displayName: "Admin Keyboard" },
          });
        }
        if (url === "/clm-mobile/v1/web-push/subscription") {
          return makeResponse(200, { vapidPublicKey: null, subscribed: false });
        }
        if (url === "/clm-mobile/v1/assignments") {
          return makeResponse(200, {
            assignments: [{ title: "My Reading", meetingDate: "2026-12-10", roleLabel: "Student" }],
            specialEvents: [],
          });
        }
        if (url === "/clm-mobile/v1/schedule") {
          return makeResponse(200, {
            weeks: [{ meetingDate: "2026-12-10", parts: [{ title: "Opening Talk", section: "Treasures" }] }],
          });
        }
        if (url === "/clm-mobile/v1/assignment-notices") {
          return makeResponse(200, {
            publisherNotices: [{ part: "Swap Talk", participantName: "Member A", date: "2026-12-12", kind: "swap" }],
            handledNotices: [],
          });
        }
        if (url === "/clm-mobile/v1/public-talks") {
          return makeResponse(200, {
            talks: [{ title: "Peaceful Future", date: "2026-12-13", speakerName: "Speaker A" }],
            awayTalks: [],
          });
        }
        if (url === "/clm-mobile/v1/my-territories") {
          return makeResponse(200, {
            territories: [{ code: "T-12", label: "Oak Street", category: "Residential" }],
            requests: [],
          });
        }
        return makeResponse(404, { message: "Unexpected " + url });
      },
    });

    await flushAsync();
    app.clickTab("schedule");
    await flushAsync();

    const getTablist = () =>
      collectElements(app.el("content")).find((el) => el.getAttribute("role") === "tablist")!;
    const getTabs = () => getTablist().querySelectorAll("button");
    const getPanel = () =>
      collectElements(app.el("content")).find((el) => el.getAttribute("role") === "tabpanel")!;

    // Verify Schedule tablist, tabs, roving tabindex, and tabpanel linkage
    expect(getTablist().getAttribute("aria-label")).toBe("Schedule views");
    let tabs = getTabs();
    let panel = getPanel();
    expect(panel.id).toBe("schedule-panel");
    expect(panel.getAttribute("aria-labelledby")).toBe("schedule-tab-mine");
    expect(collectTexts(panel)).toContain("My Reading");

    expect(tabs.map((t) => t.id)).toEqual([
      "schedule-tab-mine",
      "schedule-tab-congregation",
      "schedule-tab-requests",
    ]);
    expect(tabs.map((t) => t.getAttribute("aria-controls"))).toEqual([
      "schedule-panel",
      "schedule-panel",
      "schedule-panel",
    ]);
    expect(tabs.map((t) => t.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);

    // ArrowRight: My Parts -> Congregation
    tabs[0].focus();
    const right1 = tabs[0].dispatchKeydown("ArrowRight");
    expect(right1.defaultPrevented).toBe(true);
    await flushAsync();
    tabs = getTabs();
    panel = getPanel();
    expect(app.activeElement()).toBe(tabs[1]);
    expect(tabs.map((t) => t.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    expect(panel.getAttribute("aria-labelledby")).toBe("schedule-tab-congregation");
    expect(collectTexts(panel)).toContain("Opening Talk");

    // ArrowRight: Congregation -> Requests
    const right2 = tabs[1].dispatchKeydown("ArrowRight");
    expect(right2.defaultPrevented).toBe(true);
    await flushAsync();
    tabs = getTabs();
    panel = getPanel();
    expect(app.activeElement()).toBe(tabs[2]);
    expect(tabs.map((t) => t.getAttribute("tabindex"))).toEqual(["-1", "-1", "0"]);
    expect(panel.getAttribute("aria-labelledby")).toBe("schedule-tab-requests");
    expect(collectTexts(panel)).toContain("Swap Talk");

    // ArrowRight wrap-around: Requests -> My Parts
    const rightWrap = tabs[2].dispatchKeydown("ArrowRight");
    expect(rightWrap.defaultPrevented).toBe(true);
    await flushAsync();
    tabs = getTabs();
    expect(app.activeElement()).toBe(tabs[0]);
    expect(getPanel().getAttribute("aria-labelledby")).toBe("schedule-tab-mine");

    // ArrowLeft wrap-around: My Parts -> Requests
    const leftWrap = tabs[0].dispatchKeydown("ArrowLeft");
    expect(leftWrap.defaultPrevented).toBe(true);
    await flushAsync();
    tabs = getTabs();
    expect(app.activeElement()).toBe(tabs[2]);
    expect(getPanel().getAttribute("aria-labelledby")).toBe("schedule-tab-requests");

    // Home -> My Parts
    const homeEv = tabs[2].dispatchKeydown("Home");
    expect(homeEv.defaultPrevented).toBe(true);
    await flushAsync();
    tabs = getTabs();
    expect(app.activeElement()).toBe(tabs[0]);
    expect(getPanel().getAttribute("aria-labelledby")).toBe("schedule-tab-mine");

    // End -> Requests
    const endEv = tabs[0].dispatchKeydown("End");
    expect(endEv.defaultPrevented).toBe(true);
    await flushAsync();
    tabs = getTabs();
    expect(app.activeElement()).toBe(tabs[2]);
    expect(getPanel().getAttribute("aria-labelledby")).toBe("schedule-tab-requests");

    // Lookup tablist semantics and ArrowRight/ArrowLeft wrap-around
    app.clickTab("lookup");
    await flushAsync();
    expect(getTablist().getAttribute("aria-label")).toBe("Lookup views");
    tabs = getTabs();
    panel = getPanel();
    expect(panel.id).toBe("lookup-panel");
    expect(panel.getAttribute("aria-labelledby")).toBe("lookup-tab-talks");
    expect(collectTexts(panel)).toContain("Peaceful Future");
    expect(tabs.map((t) => t.getAttribute("tabindex"))).toEqual(["0", "-1"]);

    tabs[0].focus();
    tabs[0].dispatchKeydown("ArrowRight");
    await flushAsync();
    tabs = getTabs();
    panel = getPanel();
    expect(app.activeElement()).toBe(tabs[1]);
    expect(panel.getAttribute("aria-labelledby")).toBe("lookup-tab-territories");
    expect(collectTexts(panel)).toContain("T-12 — Oak Street");
  });

  it("restores focus across uncached/cached subtab clicks, loading/error states, Home Quick Lookup, cold-start Schedule, and 401 expiry", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    let congDeferred: DeferredResponse | null = null;
    let failRequests = false;
    let force401 = false;

    const app = createSandbox(js, {
      fetchImpl: (url) => {
        if (force401) {
          return Promise.resolve(makeResponse(401, { message: "Expired" }));
        }
        if (url === "/clm-mobile/v1/me") {
          return Promise.resolve(
            makeResponse(200, {
              mode: "admin",
              isAdministrator: true,
              participant: { displayName: "Focus Tester" },
            }),
          );
        }
        if (url === "/clm-mobile/v1/web-push/subscription") {
          return Promise.resolve(makeResponse(200, { vapidPublicKey: null, subscribed: false }));
        }
        if (url === "/clm-mobile/v1/assignments") {
          return Promise.resolve(makeResponse(200, { assignments: [], specialEvents: [] }));
        }
        if (url === "/clm-mobile/v1/schedule") {
          return new Promise((resolve, reject) => {
            congDeferred = { resolve, reject };
          });
        }
        if (url === "/clm-mobile/v1/assignment-notices") {
          if (failRequests) {
            return Promise.resolve(makeResponse(500, { message: "Server failure" }));
          }
          return Promise.resolve(makeResponse(200, { publisherNotices: [], handledNotices: [] }));
        }
        if (url === "/clm-mobile/v1/public-talks") {
          return Promise.resolve(makeResponse(200, { talks: [], awayTalks: [] }));
        }
        if (url === "/clm-mobile/v1/my-territories") {
          return Promise.resolve(makeResponse(200, { territories: [], requests: [] }));
        }
        if (url === "/clm-mobile/v1/hall-duties") {
          return Promise.resolve(makeResponse(200, { weeks: [] }));
        }
        return Promise.resolve(makeResponse(404, {}));
      },
    });

    await flushAsync();

    // 1. Home Quick Lookup buttons move focus to the Lookup h2 heading (not body)
    const talksQuickBtn = collectElements(app.el("content")).find(
      (el) => el.tagName === "BUTTON" && el.textContent === "Public talks",
    );
    expect(talksQuickBtn).toBeDefined();
    talksQuickBtn!.focus();
    talksQuickBtn!.dispatchClick();
    await flushAsync();
    expect(app.activeElement().tagName).toBe("H2");
    expect(app.activeElement().textContent).toBe("Public Talks");
    expect(app.activeElement().getAttribute("tabindex")).toBe("-1");

    // Return to Home and activate My territories Quick Lookup button
    app.clickTab("home");
    await flushAsync();
    const terrQuickBtn = collectElements(app.el("content")).find(
      (el) => el.tagName === "BUTTON" && el.textContent === "My territories",
    );
    expect(terrQuickBtn).toBeDefined();
    terrQuickBtn!.focus();
    terrQuickBtn!.dispatchClick();
    await flushAsync();
    expect(app.activeElement().tagName).toBe("H2");
    expect(app.activeElement().textContent).toBe("My Territories");
    expect(app.activeElement().getAttribute("tabindex")).toBe("-1");

    // 2. Uncached subtab click focuses Loading... heading while pending, then focuses the active tab button
    app.clickTab("schedule");
    await flushAsync();
    const congTab = collectElements(app.el("content")).find(
      (el) => el.getAttribute("role") === "tab" && el.textContent === "Congregation",
    );
    expect(congTab).toBeDefined();
    congTab!.focus();
    congTab!.dispatchClick();
    await flushAsync(2);
    expect(congDeferred).not.toBeNull();
    expect(app.activeElement().tagName).toBe("H2");
    expect(app.activeElement().textContent).toBe("Loading...");
    expect(app.activeElement().getAttribute("tabindex")).toBe("-1");

    congDeferred!.resolve(makeResponse(200, { weeks: [] }));
    await flushAsync();
    expect(app.activeElement().getAttribute("role")).toBe("tab");
    expect(app.activeElement().textContent).toBe("Congregation");

    // 3. Cached subtab click restores focus to the newly active tab button without a Loading flash
    const myPartsTab = collectElements(app.el("content")).find(
      (el) => el.getAttribute("role") === "tab" && el.textContent === "My Parts",
    );
    myPartsTab!.focus();
    myPartsTab!.dispatchClick();
    expect(collectTexts(app.el("content"))).not.toContain("Loading...");
    await flushAsync(1);
    expect(app.activeElement().getAttribute("role")).toBe("tab");
    expect(app.activeElement().textContent).toBe("My Parts");

    // 4. Failed subtab fetch focuses the error heading
    failRequests = true;
    const reqTab = collectElements(app.el("content")).find(
      (el) => el.getAttribute("role") === "tab" && el.textContent === "Requests",
    );
    reqTab!.focus();
    reqTab!.dispatchClick();
    await flushAsync();
    expect(app.activeElement().tagName).toBe("H2");
    expect(app.activeElement().textContent).toBe("Could not load");
    expect(app.activeElement().getAttribute("tabindex")).toBe("-1");

    // 5. 401 session expiry moves focus to #pair-view h2 heading (not body)
    force401 = true;
    app.clickTab("hall");
    await flushAsync();
    expect(app.el("pair-view").classList.contains("hidden")).toBe(false);
    expect(app.activeElement().tagName).toBe("H2");
    expect(app.activeElement().textContent).toBe("Connect this device");
    expect(app.activeElement().getAttribute("tabindex")).toBe("-1");
  });

  it("does not skip post-render focus handling on cold-start Schedule load", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    // Verify cold-start schedule branch no longer returns early before post-render focus handling
    expect(js).not.toMatch(/renderScheduleMineView\(coldSchedSubtabs,\s*schedPair\[1\]\);\s*\}\s*if\s*\(seq === renderSeq && !backgroundPending\) activeAbortController = null;\s*return;/);

    const app = createSandbox(js, {
      fetchImpl: async (url) => {
        if (url === "/clm-mobile/v1/me") {
          return makeResponse(200, {
            mode: "participant",
            isAdministrator: false,
            participant: { displayName: "Cold Sched User" },
          });
        }
        if (url === "/clm-mobile/v1/web-push/subscription") {
          return makeResponse(200, { vapidPublicKey: null, subscribed: false });
        }
        if (url === "/clm-mobile/v1/assignments") {
          return makeResponse(200, {
            assignments: [{ title: "Cold Part", meetingDate: "2026-12-10" }],
            specialEvents: [],
          });
        }
        return makeResponse(404, {});
      },
    });

    // Immediately switch to Schedule before Home /me resolves (cold-start Schedule with currentMe === null)
    app.clickTab("schedule");
    await flushAsync();

    const panel = collectElements(app.el("content")).find(
      (el) => el.getAttribute("role") === "tabpanel",
    );
    expect(panel).toBeDefined();
    expect(panel!.getAttribute("aria-labelledby")).toBe("schedule-tab-mine");
    expect(collectTexts(panel!)).toContain("Cold Part");
  });
});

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
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev: unknown) => unknown>>();
  private _text = "";
  private readonly onFocus?: (el: FakeElement) => void;

  readonly classList = new FakeClassList(
    () => this.className.split(/\s+/).filter(Boolean),
    (next) => {
      this.className = next.join(" ");
    },
  );

  constructor(tagName: string, onFocus?: (el: FakeElement) => void) {
    this.tagName = tagName.toUpperCase();
    this.onFocus = onFocus;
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
    }
    return child;
  }

  contains(target: FakeNode | null): boolean {
    let cur: FakeNode | null = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  focus(): void {
    if (this.onFocus) this.onFocus(this);
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  addEventListener(type: string, fn: (ev: unknown) => unknown): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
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

  dispatch(type: string): void {
    const ev = { target: this };
    let cur: FakeElement | null = this;
    while (cur) {
      const fns = cur.listeners.get(type) ?? [];
      for (const fn of fns) fn(ev);
      cur = cur.parentNode;
    }
  }

  dispatchClick(): void {
    this.dispatch("click");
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

function createSandbox(js: string, options: SandboxOptions) {
  const elements = new Map<string, FakeElement>();
  let activeElement: FakeElement | null = null;
  const onFocus = (el: FakeElement) => {
    activeElement = el;
  };
  const register = (id: string, tag = "div", className = ""): FakeElement => {
    const el = new FakeElement(tag, onFocus);
    el.id = id;
    el.className = className;
    elements.set(id, el);
    return el;
  };

  register("status", "p", "muted");
  register("pair-view", "section", "card");
  register("app-view", "section", "hidden");
  const tabBar = register("tab-bar", "nav", "hidden");
  register("update-banner", "div", "card hidden");
  register("load-updates-btn", "button", "secondary");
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
    const btn = new FakeElement("button");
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
    get activeElement() {
      return activeElement;
    },
    getElementById: (id: string) => elements.get(id) ?? null,
    createElement: (tag: string) => new FakeElement(tag, onFocus),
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
    getActiveElement: () => activeElement,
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
    expect(html).toContain('id="status" class="muted" aria-live="polite" role="status" aria-atomic="true"');
    expect(html).toContain('<div id="content" class="card"></div>');
    expect(html).not.toMatch(/id="content"[^>]*aria-live/i);
    expect(html).toContain('id="update-banner" class="card hidden"');
    expect(html).toContain('id="load-updates-btn" class="secondary" type="button">Load updates</button>');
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

  it("skips DOM rebuilds on unchanged SWR payloads and defers updates with #status announcement when focus is inside #content", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    let nowMs = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);

    let meVersion = 1;
    let pushSubscribed = false;
    let hallVersion = 1;
    let staleHallDeferred: DeferredResponse | null = null;
    let staleHomeMeDeferred: DeferredResponse | null = null;

    try {
      const app = createSandbox(js, {
        fetchImpl: (url) => {
          if (url === "/clm-mobile/v1/me") {
            if (meVersion === 2) {
              return new Promise((resolve, reject) => {
                staleHomeMeDeferred = { resolve, reject };
              });
            }
            return Promise.resolve(
              makeResponse(200, {
                mode: "participant",
                isAdministrator: false,
                participant: { displayName: `Member v${meVersion}` },
              }),
            );
          }
          if (url === "/clm-mobile/v1/web-push/subscription") {
            return Promise.resolve(
              makeResponse(200, { vapidPublicKey: "BEl62iUYgUivxIkv69yViEuiBIa-Ib9", subscribed: pushSubscribed }),
            );
          }
          if (url === "/clm-mobile/v1/hall-duties") {
            if (hallVersion >= 2) {
              return new Promise((resolve, reject) => {
                staleHallDeferred = { resolve, reject };
              });
            }
            return Promise.resolve(
              makeResponse(200, {
                thisWeek: "2026-12-07",
                weeks: [{ weekStart: "Hall v1", cleaning: { label: "G1" }, gardening: { label: "G2" } }],
              }),
            );
          }
          return Promise.resolve(makeResponse(404, {}));
        },
      });

      await flushAsync();
      expect(collectTexts(app.el("content"))).toContain("Member v1");

      // Visit Hall once, then switch to Home
      app.clickTab("hall");
      await flushAsync();
      expect(collectTexts(app.el("content"))).toContain("Hall v1");

      app.clickTab("home");
      await flushAsync();

      // Advance past 30s TTL and return to Hall -> SWR returns identical payload
      nowMs += 35_000;
      hallVersion = 2;
      app.clickTab("hall");
      const hallHeadingBeforeUnchanged = app.el("content").querySelector("h2");
      expect(hallHeadingBeforeUnchanged).not.toBeNull();
      await flushAsync(4);
      staleHallDeferred!.resolve(
        makeResponse(200, {
          thisWeek: "2026-12-07",
          weeks: [{ weekStart: "Hall v1", cleaning: { label: "G1" }, gardening: { label: "G2" } }],
        }),
      );
      await flushAsync();
      // Identical payload must NOT rebuild #content or show update banner
      expect(app.el("content").querySelector("h2")).toBe(hallHeadingBeforeUnchanged);
      expect(app.el("update-banner").classList.contains("hidden")).toBe(true);

      // Advance past 30s TTL and return to Home -> focus a button inside #content while /me changes
      app.clickTab("hall");
      await flushAsync();
      nowMs += 35_000;
      meVersion = 2;
      app.clickTab("home");
      const talksBtn = collectElements(app.el("content")).find((el) => el.textContent === "Public talks");
      expect(talksBtn).toBeDefined();
      talksBtn!.focus();
      expect(app.getActiveElement()).toBe(talksBtn);

      await flushAsync(4);
      expect(staleHomeMeDeferred).not.toBeNull();
      staleHomeMeDeferred!.resolve(
        makeResponse(200, {
          mode: "participant",
          isAdministrator: false,
          participant: { displayName: "Member v2" },
        }),
      );
      await flushAsync();

      // Focus and DOM inside #content must remain intact, banner shown, #status announces update
      expect(app.getActiveElement()).toBe(talksBtn);
      expect(collectTexts(app.el("content"))).toContain("Member v1");
      expect(collectTexts(app.el("content"))).not.toContain("Member v2");
      expect(app.el("update-banner").classList.contains("hidden")).toBe(false);
      expect(app.el("status").textContent).toContain("Updates available");

      // Clicking Load updates applies cached fresh data, hides banner, and focuses #content h2
      app.el("load-updates-btn").dispatchClick();
      await flushAsync();
      expect(collectTexts(app.el("content"))).toContain("Member v2");
      expect(app.el("update-banner").classList.contains("hidden")).toBe(true);
      const updatedHeading = app.el("content").querySelector("h2");
      expect(app.getActiveElement()).toBe(updatedHeading);
      expect(updatedHeading?.getAttribute("tabindex")).toBe("-1");
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("handles Home meCached && !pushCached SWR edge case and clears pending update banner on tab switch or disconnect", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    let nowMs = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);

    let meCallCount = 0;
    let pushCallCount = 0;
    let staleMeDeferred: DeferredResponse | null = null;

    try {
      const app = createSandbox(js, {
        fetchImpl: (url) => {
          if (url === "/clm-mobile/v1/me") {
            meCallCount += 1;
            if (meCallCount === 2) {
              return new Promise((resolve, reject) => {
                staleMeDeferred = { resolve, reject };
              });
            }
            return Promise.resolve(
              makeResponse(200, {
                mode: "participant",
                isAdministrator: false,
                participant: { displayName: "Cold Home Member" },
              }),
            );
          }
          if (url === "/clm-mobile/v1/web-push/subscription") {
            pushCallCount += 1;
            if (pushCallCount === 1) {
              // Fail initial push fetch so /me is cached while /web-push/subscription is NOT cached
              return Promise.resolve(makeResponse(500, { message: "Temporary push error" }));
            }
            return Promise.resolve(
              makeResponse(200, { vapidPublicKey: "BEl62iUYgUivxIkv69yViEuiBIa-Ib9", subscribed: false }),
            );
          }
          if (url === "/clm-mobile/v1/hall-duties") {
            return Promise.resolve(
              makeResponse(200, {
                thisWeek: "2026-12-07",
                weeks: [{ weekStart: "Hall v1", cleaning: { label: "G1" }, gardening: { label: "G2" } }],
              }),
            );
          }
          if (url === "/clm-mobile/v1/disconnect") {
            return Promise.resolve(makeResponse(200, { ok: true }));
          }
          return Promise.resolve(makeResponse(404, {}));
        },
      });

      await flushAsync();
      expect(collectTexts(app.el("content"))).toContain("Cold Home Member");

      // Switch to Hall, advance past 30s TTL, and return to Home (meCached && !pushCached)
      app.clickTab("hall");
      await flushAsync();
      nowMs += 35_000;
      app.clickTab("home");
      await flushAsync(4);

      // Push section updates locally via renderPushState; focus Enable notifications inside #content
      const enableBtn = collectElements(app.el("content")).find((el) => el.textContent === "Enable notifications");
      expect(enableBtn).toBeDefined();
      enableBtn!.focus();
      expect(app.getActiveElement()).toBe(enableBtn);

      // Stale /me resolves with updated display name -> must defer outer renderHomeView
      expect(staleMeDeferred).not.toBeNull();
      staleMeDeferred!.resolve(
        makeResponse(200, {
          mode: "participant",
          isAdministrator: false,
          participant: { displayName: "Updated Home Member" },
        }),
      );
      await flushAsync();

      expect(app.getActiveElement()).toBe(enableBtn);
      expect(app.el("update-banner").classList.contains("hidden")).toBe(false);

      // Switching tabs must hide the pending update banner
      app.clickTab("hall");
      await flushAsync();
      expect(app.el("update-banner").classList.contains("hidden")).toBe(true);

      // Disconnecting must also clear any pending state cleanly
      app.el("disconnect-btn").dispatchClick();
      await flushAsync();
      expect(app.el("update-banner").classList.contains("hidden")).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

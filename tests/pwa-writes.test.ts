import { describe, expect, it, vi } from "vitest";
import { GET as getClientHtml } from "../sp/app/app/client/route";
import { GET as getClientJs } from "../sp/app/app/client.js/route";
import { GET as getServiceWorker } from "../sp/app/app/sw.js/route";

interface PlainRouteResponse {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

function asPlain(res: unknown): PlainRouteResponse {
  return res as PlainRouteResponse;
}

describe("Companion PWA write actions", () => {
  it("serves client HTML with strict CSP and no inline scripts or handlers", async () => {
    const res = asPlain(await getClientHtml());
    expect(res.status).toBe(200);
    const headers = res.headers ?? {};
    const csp = headers["content-security-policy"] ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["cache-control"]).toBe("no-store");

    const html = String(res.body ?? "");
    expect(html).toContain('<script src="/app/client.js" defer></script>');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
    expect(html).not.toMatch(/\bon[a-z]+\s*=/i);
    expect(html).not.toContain("innerHTML");
    expect(html).not.toContain("dangerouslySetInnerHTML");
  });

  it("serves syntactically valid client JS without unsafe DOM sinks", async () => {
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
    expect(js).not.toContain("dangerouslySetInnerHTML");
    expect(js).not.toContain("document.write");
    expect(js).not.toMatch(/\beval\s*\(/);
  });

  it("preserves CLM-MOBILE-V1 canonical signing with p1363ToDer", async () => {
    const res = asPlain(await getClientJs());
    const js = String(res.body ?? "");
    expect(js).toContain('"CLM-MOBILE-V1"');
    expect(js).toContain("function p1363ToDer");
    expect(js).toContain("p1363ToDer(sigRaw)");
    expect(js).toContain("method.toUpperCase()");
    expect(js).toContain('"{}"');
    expect(js).toContain("bodyHash");
    expect(js).toContain("tokenHash");
    expect(js).toContain("x-clm-signature");
  });

  it("wires exact mobile API endpoints and methods for reports, notices, and web push", async () => {
    const res = asPlain(await getClientJs());
    const js = String(res.body ?? "");

    // Field service report submission
    expect(js).toMatch(/signedFetch\(\s*"PUT",\s*"\/clm-mobile\/v1\/reports"/);
    expect(js).toContain("sharedInMinistry");
    expect(js).toContain("auxiliaryPioneer");
    expect(js).toContain("bibleStudies");
    expect(js).toContain("hours:");

    // Admin notice quick-post gated by me.isAdministrator
    expect(js).toContain("isAdministrator === true");
    expect(js).toMatch(/signedFetch\(\s*"POST",\s*"\/clm-mobile\/v1\/messages"/);

    // Web push settings (GET status, PUT subscribe, DELETE unsubscribe, POST test)
    expect(js).toMatch(/signedFetch\(\s*"GET",\s*"\/clm-mobile\/v1\/web-push\/subscription"(?:,\s*undefined,\s*(?:signal|pushSignal))?\s*\)/);
    expect(js).toMatch(/signedFetch\(\s*"PUT",\s*"\/clm-mobile\/v1\/web-push\/subscription"/);
    expect(js).toMatch(/signedFetch\("DELETE",\s*"\/clm-mobile\/v1\/web-push\/subscription"\)/);
    expect(js).toMatch(/signedFetch\("POST",\s*"\/clm-mobile\/v1\/web-push\/test",\s*"\{\}"\)/);
    expect(js).toContain("pushManager.subscribe");
  });

  it("keeps service worker shell-only and never caches mobile or hall bridge APIs", async () => {
    const res = asPlain(await getServiceWorker());
    expect(res.status).toBe(200);
    const sw = String(res.body ?? "");
    expect(sw).toContain('url.pathname.indexOf("/app/") !== 0');
    expect(sw).toContain('url.pathname.indexOf("/clm-mobile/") === 0');
    expect(sw).toContain('url.pathname.indexOf("/clm-hall-bridge/") === 0');
  });

  it("meets WCAG 2.2 control contrast, active tab ARIA state, scroll-padding, and nav wrapping", async () => {
    const htmlRes = asPlain(await getClientHtml());
    expect(htmlRes.status).toBe(200);
    const html = String(htmlRes.body ?? "");

    // Control border and active tab contrast tokens (WCAG 2.2 SC 1.4.11 & SC 1.4.3)
    expect(html).toMatch(/--border-control:\s*#5c6f84/);
    expect(html).toMatch(/--accent-soft:\s*#d3e4fa/);
    expect(html).toMatch(/input,\s*select,\s*textarea\s*\{[^}]*border:\s*1px solid var\(--border-control\)/);
    expect(html).toMatch(/button\.secondary\s*\{[^}]*border:\s*1px solid var\(--border-control\)/);
    expect(html).toMatch(/\.subtabs button\s*\{[^}]*border:\s*1px solid var\(--border-control\)/);
    expect(html).toMatch(/nav button\s*\{[^}]*border:\s*1px solid transparent/);
    expect(html).toMatch(
      /nav button\.active\s*\{[^}]*background:\s*var\(--accent-soft\)[^}]*color:\s*var\(--ink\)[^}]*border-color:\s*var\(--accent\)/,
    );

    // Fixed-bar scroll-padding-bottom (WCAG 2.2 SC 2.4.11) and nav wrapping (SC 1.4.12)
    expect(html).toMatch(/html\s*\{[^}]*scroll-padding-bottom:\s*calc\(\d+px \+ env\(safe-area-inset-bottom\)\)/);
    expect(html).toMatch(/nav\s*\{[^}]*flex-wrap:\s*wrap[^}]*row-gap:\s*4px/);

    // Initial HTML exposes aria-current="page" on Home tab only (WCAG 2.2 SC 4.1.2 & SC 1.3.1)
    expect(html).toContain('<button type="button" data-tab="home" class="active" aria-current="page">Home</button>');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);

    // Client JS renderTab toggles aria-current="page" on active tab and removes it from inactive tabs
    const jsRes = asPlain(await getClientJs());
    expect(jsRes.status).toBe(200);
    const js = String(jsRes.body ?? "");
    expect(js).toContain('setAttribute("aria-current", "page")');
    expect(js).toContain('removeAttribute("aria-current")');
  });
});

class A11yClassList {
  private readonly getClasses: () => string[];
  private readonly setClasses: (next: string[]) => void;

  constructor(getClasses: () => string[], setClasses: (next: string[]) => void) {
    this.getClasses = getClasses;
    this.setClasses = setClasses;
  }

  toggle(name: string, force?: boolean): boolean {
    const set = new Set(this.getClasses());
    const shouldAdd = force === undefined ? !set.has(name) : force;
    if (shouldAdd) set.add(name);
    else set.delete(name);
    this.setClasses(Array.from(set));
    return shouldAdd;
  }

  contains(name: string): boolean {
    return this.getClasses().includes(name);
  }
}

class A11yTextNode {
  textContent: string;
  parentNode: A11yElement | null = null;
  constructor(text: string) {
    this.textContent = text;
  }
}

type A11yNode = A11yElement | A11yTextNode;

class A11yElement {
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
  children: A11yNode[] = [];
  parentNode: A11yElement | null = null;
  focusCalls = 0;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev: unknown) => unknown>>();
  private _text = "";
  private readonly onFocus?: (el: A11yElement) => void;

  readonly classList = new A11yClassList(
    () => this.className.split(/\s+/).filter(Boolean),
    (next) => {
      this.className = next.join(" ");
    },
  );

  constructor(tagName: string, onFocus?: (el: A11yElement) => void) {
    this.tagName = tagName.toUpperCase();
    this.onFocus = onFocus;
  }

  get firstChild(): A11yNode | null {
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

  appendChild(child: A11yNode): A11yNode {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: A11yNode): A11yNode {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  contains(target: A11yNode | null): boolean {
    let cur: A11yNode | null = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  focus(): void {
    this.focusCalls += 1;
    if (this.onFocus) this.onFocus(this);
  }

  addEventListener(type: string, fn: (ev: unknown) => unknown): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  closest(selector: string): A11yElement | null {
    let cur: A11yElement | null = this;
    while (cur) {
      if (selector === "button[data-tab]" && cur.tagName === "BUTTON" && cur.getAttribute("data-tab")) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  querySelector(selector: string): A11yElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): A11yElement[] {
    const out: A11yElement[] = [];
    const targetTag = selector.toUpperCase();
    const visit = (node: A11yElement): void => {
      for (const child of node.children) {
        if (child instanceof A11yElement) {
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
    let cur: A11yElement | null = this;
    while (cur) {
      const fns = cur.listeners.get(type) ?? [];
      for (const fn of fns) fn(ev);
      if (type !== "click" && type !== "input" && type !== "change") break;
      cur = cur.parentNode;
    }
  }
}

function collectA11yElements(root: A11yElement): A11yElement[] {
  const out: A11yElement[] = [];
  const visit = (node: A11yElement): void => {
    for (const child of node.children) {
      if (child instanceof A11yElement) {
        out.push(child);
        visit(child);
      }
    }
  };
  visit(root);
  return out;
}

async function flushTurns(turns = 14): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function makeJsonRes(status: number, payload: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

function createA11ySandbox(
  js: string,
  options: {
    paired?: boolean;
    withPushApis?: boolean;
    fetchImpl: (
      url: string,
      init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
    ) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
  },
) {
  const elements = new Map<string, A11yElement>();
  let activeElement: A11yElement | null = null;
  const focusHistory: A11yElement[] = [];
  const onFocus = (el: A11yElement) => {
    activeElement = el;
    focusHistory.push(el);
  };

  const register = (id: string, tag = "div", className = ""): A11yElement => {
    const el = new A11yElement(tag, onFocus);
    el.id = id;
    el.className = className;
    elements.set(id, el);
    return el;
  };

  const statusEl = register("status", "p", "muted");
  statusEl.setAttribute("role", "status");
  statusEl.setAttribute("aria-live", "polite");
  statusEl.setAttribute("aria-atomic", "true");

  const pairView = register("pair-view", "section", "card");
  const pairHeading = new A11yElement("h2", onFocus);
  pairHeading.textContent = "Connect this device";
  pairView.appendChild(pairHeading);

  register("app-view", "section", "hidden");
  const tabBar = register("tab-bar", "nav", "hidden");
  register("update-banner", "div", "card hidden");
  register("load-updates-btn", "button", "secondary");
  register("content", "div", "card");
  register("pair-error", "p", "err");
  register("app-error", "p", "err");
  register("pair-mode", "select");
  register("pair-code", "input");
  register("device-name", "input");
  register("pair-btn", "button");
  register("refresh-btn", "button");
  register("disconnect-btn", "button");

  for (const tab of ["home", "schedule", "notices", "reports", "hall", "lookup"]) {
    const btn = new A11yElement("button", onFocus);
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
        deviceId: "dev_a11y_01",
        accessToken: "test_token_a11y_00000000000000000000",
        privateKeyPkcs8: "AAAA",
      }),
    );
  }

  const fakeDocument = {
    get activeElement() {
      return activeElement;
    },
    getElementById: (id: string) => elements.get(id) ?? null,
    createElement: (tag: string) => new A11yElement(tag, onFocus),
    createTextNode: (text: string) => new A11yTextNode(text),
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
      arr.fill(3);
      return arr;
    },
    subtle: {
      digest: async () => new Uint8Array(32).buffer,
      importKey: async () => ({}),
      sign: async () => new Uint8Array(64).buffer,
      generateKey: async () => ({ publicKey: {}, privateKey: {} }),
      exportKey: async () => new Uint8Array(32).buffer,
    },
  };

  const fakeWindow: Record<string, unknown> = {};
  const fakeNavigator: Record<string, unknown> = {};
  if (options.withPushApis) {
    fakeWindow.PushManager = function PushManager() {};
    fakeWindow.Notification = {
      requestPermission: async () => "granted",
    };
    fakeNavigator.serviceWorker = {
      register: async () => ({}),
      ready: Promise.resolve({
        pushManager: {
          subscribe: async () => ({
            toJSON: () => ({
              endpoint: "https://push.example/sub-1",
              keys: { p256dh: "p256dh_key", auth: "auth_key" },
            }),
          }),
          getSubscription: async () => ({
            unsubscribe: async () => true,
          }),
        },
      }),
    };
  }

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
    options.fetchImpl,
    fakeWindow,
    fakeNavigator,
    fakeWindow.Notification,
    URLSearchParams,
    AbortController,
    TextEncoder,
    (s: string) => Buffer.from(s, "binary").toString("base64"),
    (s: string) => Buffer.from(s, "base64").toString("binary"),
  );

  return {
    el: (id: string) => elements.get(id)!,
    pairHeading,
    getActiveElement: () => activeElement,
    focusHistory,
    clickTab: (name: string) => {
      const btn = tabBar.querySelectorAll("button").find((b) => b.getAttribute("data-tab") === name);
      if (!btn) throw new Error(`Tab button not found: ${name}`);
      btn.dispatch("click");
    },
  };
}

describe("Companion PWA accessibility: ARIA live regions, focus management, and form semantics", () => {
  it("renders persistent live region markup and report fieldset CSS in client HTML", async () => {
    const html = String(asPlain(await getClientHtml()).body ?? "");
    expect(html).toContain('id="status" class="muted" aria-live="polite" role="status" aria-atomic="true"');
    expect(html).toContain('<div id="content" class="card"></div>');
    expect(html).not.toMatch(/id="content"[^>]*aria-live/i);
    expect(html).toContain('id="update-banner" class="card hidden"');
    expect(html).toContain('id="load-updates-btn" class="secondary" type="button">Load updates</button>');
    expect(html).toContain('id="pair-error" class="err" role="alert" aria-live="assertive" aria-atomic="true"');
    expect(html).toContain('id="app-error" class="err" role="alert" aria-live="assertive" aria-atomic="true"');
    expect(html).toContain(".err:empty, .ok:empty { margin:0; }");
    expect(html).toContain(".report-fieldset");
    expect(html).toContain(".report-fieldset legend");
  });

  it("manages keyboard focus on pair and disconnect without stealing focus on initial load", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    const app = createA11ySandbox(js, {
      paired: false,
      fetchImpl: async (url) => {
        if (url === "/clm-mobile/v1/pair") {
          return makeJsonRes(200, { deviceId: "dev_1", accessToken: "tok_1" });
        }
        if (url === "/clm-mobile/v1/me") {
          return makeJsonRes(200, {
            mode: "participant",
            isAdministrator: false,
            participant: { displayName: "Ada" },
          });
        }
        if (url === "/clm-mobile/v1/web-push/subscription") {
          return makeJsonRes(200, { vapidPublicKey: null, subscribed: false });
        }
        if (url === "/clm-mobile/v1/disconnect") {
          return makeJsonRes(200, { ok: true });
        }
        return makeJsonRes(404, {});
      },
    });

    await flushTurns();
    // Initial page load must NOT move focus programmatically
    expect(app.focusHistory.length).toBe(0);

    // Empty pairing code sets aria-invalid + aria-describedby and focuses #pair-code
    app.el("pair-btn").dispatch("click");
    await flushTurns(4);
    expect(app.el("pair-code").getAttribute("aria-invalid")).toBe("true");
    expect(app.el("pair-code").getAttribute("aria-describedby")).toBe("pair-error");
    expect(app.el("pair-error").getAttribute("role")).toBe("alert");
    expect(app.el("pair-error").getAttribute("aria-live")).toBe("assertive");
    expect(app.el("pair-error").classList.contains("hidden")).toBe(false);
    expect(app.getActiveElement()).toBe(app.el("pair-code"));

    // Typing clears aria-invalid and aria-describedby
    app.el("pair-code").value = "PAIR-1234";
    app.el("pair-code").dispatch("input");
    expect(app.el("pair-code").getAttribute("aria-invalid")).toBeNull();
    expect(app.el("pair-code").getAttribute("aria-describedby")).toBeNull();

    // Successful pairing focuses #content h2 with tabindex="-1"
    app.el("pair-btn").dispatch("click");
    await flushTurns();
    const contentHeading = app.el("content").querySelector("h2");
    expect(contentHeading).not.toBeNull();
    expect(contentHeading!.textContent).toBe("Ada");
    expect(contentHeading!.getAttribute("tabindex")).toBe("-1");
    expect(app.getActiveElement()).toBe(contentHeading);

    // Disconnecting focuses #pair-view h2 with tabindex="-1"
    app.el("disconnect-btn").dispatch("click");
    await flushTurns();
    expect(app.pairHeading.getAttribute("tabindex")).toBe("-1");
    expect(app.getActiveElement()).toBe(app.pairHeading);
  });

  it("initializes push live regions and restores focus on enable/disable without stealing focus on load", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    const app = createA11ySandbox(js, {
      paired: true,
      withPushApis: true,
      fetchImpl: async (url, init) => {
        if (url === "/clm-mobile/v1/me") {
          return makeJsonRes(200, {
            mode: "participant",
            isAdministrator: false,
            participant: { displayName: "Ada" },
          });
        }
        if (url === "/clm-mobile/v1/web-push/subscription" && (!init || init.method === "GET")) {
          return makeJsonRes(200, { vapidPublicKey: "BEl62iUYgUivxIkv69yViEuiBIa-Ib9", subscribed: false });
        }
        if (url === "/clm-mobile/v1/web-push/subscription" && init?.method === "PUT") {
          return makeJsonRes(200, { vapidPublicKey: "BEl62iUYgUivxIkv69yViEuiBIa-Ib9", subscribed: true });
        }
        if (url === "/clm-mobile/v1/web-push/subscription" && init?.method === "DELETE") {
          return makeJsonRes(200, { ok: true });
        }
        return makeJsonRes(404, {});
      },
    });

    await flushTurns();
    // Background GET push status must NOT steal focus
    expect(app.focusHistory.length).toBe(0);

    const paragraphs = app.el("content").querySelectorAll("p");
    const statusMsg = paragraphs.find((p) => p.textContent.includes("Notifications are currently disabled"));
    expect(statusMsg).toBeDefined();
    expect(statusMsg!.getAttribute("role")).toBe("status");
    expect(statusMsg!.getAttribute("aria-live")).toBe("polite");
    expect(statusMsg!.getAttribute("aria-atomic")).toBe("true");

    const enableBtn = app.el("content").querySelectorAll("button").find((b) => b.textContent === "Enable notifications");
    expect(enableBtn).toBeDefined();
    enableBtn!.focus();
    enableBtn!.dispatch("click");
    await flushTurns();

    const testBtn = app.el("content").querySelectorAll("button").find((b) => b.textContent === "Send test push");
    expect(testBtn).toBeDefined();
    expect(app.getActiveElement()).toBe(testBtn);

    const feedbackOk = app.el("content").querySelectorAll("p").find((p) => p.textContent === "Push notifications enabled.");
    expect(feedbackOk).toBeDefined();
    expect(feedbackOk!.getAttribute("role")).toBe("status");
    expect(feedbackOk!.getAttribute("aria-live")).toBe("polite");
    expect(feedbackOk!.classList.contains("hidden")).toBe(false);

    const disableBtn = app.el("content").querySelectorAll("button").find((b) => b.textContent === "Disable notifications");
    expect(disableBtn).toBeDefined();
    disableBtn!.focus();
    disableBtn!.dispatch("click");
    await flushTurns();

    const reEnableBtn = app.el("content").querySelectorAll("button").find((b) => b.textContent === "Enable notifications");
    expect(reEnableBtn).toBeDefined();
    expect(app.getActiveElement()).toBe(reEnableBtn);
  });

  it("associates validation errors on admin notice form and restores focus + announces after posting", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    const app = createA11ySandbox(js, {
      paired: true,
      fetchImpl: async (url, init) => {
        if (url === "/clm-mobile/v1/me") {
          return makeJsonRes(200, {
            mode: "admin",
            isAdministrator: true,
            participant: { displayName: "Admin" },
          });
        }
        if (url === "/clm-mobile/v1/web-push/subscription") {
          return makeJsonRes(200, { vapidPublicKey: null, subscribed: false });
        }
        if (url === "/clm-mobile/v1/messages?board=1") {
          return makeJsonRes(200, { messages: [] });
        }
        if (url === "/clm-mobile/v1/messages" && init?.method === "POST") {
          return makeJsonRes(200, { id: "msg_1" });
        }
        return makeJsonRes(404, {});
      },
    });

    await flushTurns();
    app.clickTab("notices");
    await flushTurns();

    const bodyInput = app.el("content").querySelector("textarea")!;
    const postBtn = app.el("content").querySelectorAll("button").find((b) => b.textContent === "Post notice")!;
    postBtn.dispatch("click");
    await flushTurns(4);

    expect(bodyInput.getAttribute("aria-invalid")).toBe("true");
    const errId = bodyInput.getAttribute("aria-describedby");
    expect(errId).toBeTruthy();
    const feedback = collectA11yElements(app.el("content")).find((e) => e.id === errId);
    expect(feedback).toBeDefined();
    expect(feedback!.textContent).toBe("Enter a notice message.");
    expect(feedback!.getAttribute("role")).toBe("alert");
    expect(feedback!.getAttribute("aria-live")).toBe("assertive");
    expect(app.getActiveElement()).toBe(bodyInput);

    // Input clears error attributes
    bodyInput.value = "Meeting starts at 7:00 PM";
    bodyInput.dispatch("input");
    expect(bodyInput.getAttribute("aria-invalid")).toBeNull();
    expect(bodyInput.getAttribute("aria-describedby")).toBeNull();

    // Successful post rebuilds form, focuses title input, and announces "Notice posted."
    postBtn.dispatch("click");
    await flushTurns();

    const rebuiltTitle = app.el("content").querySelector("input")!;
    expect(app.getActiveElement()).toBe(rebuiltTitle);
    const postedFeedback = app.el("content").querySelectorAll("p").find((p) => p.textContent === "Notice posted.");
    expect(postedFeedback).toBeDefined();
    expect(postedFeedback!.getAttribute("role")).toBe("status");
    expect(postedFeedback!.getAttribute("aria-live")).toBe("polite");
    expect(postedFeedback!.getAttribute("aria-atomic")).toBe("true");
  });

  it("groups unlocked reports in fieldset/legend, renders locked months as h3, and wires report error associations", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    const app = createA11ySandbox(js, {
      paired: true,
      fetchImpl: async (url, init) => {
        if (url === "/clm-mobile/v1/me") {
          return makeJsonRes(200, {
            mode: "participant",
            isAdministrator: false,
            participant: { displayName: "Ada" },
          });
        }
        if (url === "/clm-mobile/v1/web-push/subscription") {
          return makeJsonRes(200, { vapidPublicKey: null, subscribed: false });
        }
        if (url === "/clm-mobile/v1/reports" && (!init || init.method === "GET")) {
          return makeJsonRes(200, {
            months: [
              { year: 2026, month: 11, label: "November 2026", due: true, report: null },
              {
                year: 2026,
                month: 10,
                label: "October 2026",
                due: false,
                report: { locked: true, sharedInMinistry: true },
              },
            ],
          });
        }
        if (url === "/clm-mobile/v1/reports" && init?.method === "PUT") {
          return makeJsonRes(200, { ok: true });
        }
        return makeJsonRes(404, {});
      },
    });

    await flushTurns();
    app.clickTab("reports");
    await flushTurns();

    const fieldsets = app.el("content").querySelectorAll("fieldset");
    expect(fieldsets.length).toBe(1);
    expect(fieldsets[0].className).toContain("report-fieldset");
    const legend = fieldsets[0].querySelector("legend");
    expect(legend?.textContent).toBe("November 2026");

    const lockedHeadings = app.el("content").querySelectorAll("h3");
    expect(lockedHeadings.map((h) => h.textContent)).toContain("October 2026");

    const saveBtn = fieldsets[0].querySelector("button")!;
    expect(saveBtn.getAttribute("aria-label")).toBe("Save report for November 2026");

    const inputs = fieldsets[0].querySelectorAll("input");
    const [sharedInput, auxInput, studiesInput, hoursInput] = inputs;

    // Trigger invalid Bible studies (non-integer)
    sharedInput.checked = true;
    sharedInput.dispatch("change");
    studiesInput.value = "1.5";
    saveBtn.dispatch("click");
    await flushTurns(4);

    expect(studiesInput.getAttribute("aria-invalid")).toBe("true");
    const studiesErrId = studiesInput.getAttribute("aria-describedby");
    expect(studiesErrId).toBeTruthy();
    const feedback = collectA11yElements(fieldsets[0]).find((e) => e.id === studiesErrId)!;
    expect(feedback.textContent).toBe("Bible studies must be a whole number.");
    expect(feedback.getAttribute("role")).toBe("alert");
    expect(feedback.getAttribute("aria-live")).toBe("assertive");

    // Input clears studies error
    studiesInput.value = "2";
    studiesInput.dispatch("input");
    expect(studiesInput.getAttribute("aria-invalid")).toBeNull();
    expect(studiesInput.getAttribute("aria-describedby")).toBeNull();

    // Trigger invalid hours (> 744)
    auxInput.checked = true;
    auxInput.dispatch("change");
    hoursInput.value = "900";
    saveBtn.dispatch("click");
    await flushTurns(4);

    expect(hoursInput.getAttribute("aria-invalid")).toBe("true");
    expect(hoursInput.getAttribute("aria-describedby")).toBe(studiesErrId);
    expect(feedback.textContent).toBe("Hours must be between 0 and 744.");
    expect(feedback.getAttribute("role")).toBe("alert");

    // Valid save clears error attributes and announces status politely
    hoursInput.value = "30";
    hoursInput.dispatch("input");
    expect(hoursInput.getAttribute("aria-invalid")).toBeNull();
    saveBtn.dispatch("click");
    await flushTurns();

    expect(feedback.textContent).toBe("Report saved.");
    expect(feedback.getAttribute("role")).toBe("status");
    expect(feedback.getAttribute("aria-live")).toBe("polite");
    expect(feedback.classList.contains("hidden")).toBe(false);
  });

  it("preserves unsaved admin notice and report form input during stale SWR refresh and announces updates via #status", async () => {
    const js = String(asPlain(await getClientJs()).body ?? "");
    let nowMs = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);

    let noticesVersion = 1;
    let reportsVersion = 1;
    let staleNoticesResolve: ((res: { ok: boolean; status: number; json: () => Promise<unknown> }) => void) | null = null;
    let staleReportsResolve: ((res: { ok: boolean; status: number; json: () => Promise<unknown> }) => void) | null = null;

    try {
      const app = createA11ySandbox(js, {
        paired: true,
        fetchImpl: (url, init) => {
          if (url === "/clm-mobile/v1/me") {
            return Promise.resolve(
              makeJsonRes(200, {
                mode: "admin",
                isAdministrator: true,
                participant: { displayName: "Admin" },
              }),
            );
          }
          if (url === "/clm-mobile/v1/web-push/subscription") {
            return Promise.resolve(makeJsonRes(200, { vapidPublicKey: null, subscribed: false }));
          }
          if (url === "/clm-mobile/v1/messages?board=1") {
            if (noticesVersion === 2) {
              return new Promise((resolve) => {
                staleNoticesResolve = resolve;
              });
            }
            return Promise.resolve(
              makeJsonRes(200, {
                messages: [{ id: "m1", title: "Notice v1", body: "Initial", isPinned: false }],
              }),
            );
          }
          if (url === "/clm-mobile/v1/reports" && (!init || init.method === "GET")) {
            if (reportsVersion === 2) {
              return new Promise((resolve) => {
                staleReportsResolve = resolve;
              });
            }
            return Promise.resolve(
              makeJsonRes(200, {
                months: [{ year: 2026, month: 11, label: "November 2026", due: true, report: null }],
              }),
            );
          }
          if (url === "/clm-mobile/v1/reports" && init?.method === "PUT") {
            return Promise.resolve(makeJsonRes(200, { ok: true }));
          }
          return Promise.resolve(makeJsonRes(404, {}));
        },
      });

      await flushTurns();

      // Prime notices and reports caches
      app.clickTab("notices");
      await flushTurns();
      app.clickTab("reports");
      await flushTurns();

      // Make notices cache stale and return to Notices; type unsaved draft into textarea
      nowMs += 35_000;
      noticesVersion = 2;
      app.clickTab("notices");
      const draftBody = app.el("content").querySelector("textarea")!;
      draftBody.value = "Unsaved congregation announcement";
      draftBody.dispatch("input");

      await flushTurns(4);
      expect(staleNoticesResolve).not.toBeNull();
      staleNoticesResolve!(
        makeJsonRes(200, {
          messages: [{ id: "m2", title: "Notice v2", body: "Updated", isPinned: false }],
        }),
      );
      await flushTurns();

      // Unsaved draft must stay intact, banner visible, #status announces update
      expect(app.el("content").querySelector("textarea")).toBe(draftBody);
      expect(draftBody.value).toBe("Unsaved congregation announcement");
      expect(app.el("update-banner").classList.contains("hidden")).toBe(false);
      expect(app.el("status").textContent).toContain("Updates available");

      // Clicking Load updates applies Notice v2, hides banner, updates #status, and focuses h2
      app.el("load-updates-btn").dispatch("click");
      await flushTurns();
      expect(app.el("update-banner").classList.contains("hidden")).toBe(true);
      expect(app.el("content").textContent).toContain("Notice v2");
      expect(app.el("status").textContent).toBe("View updated.");
      expect(app.getActiveElement()).toBe(app.el("content").querySelector("h2"));

      // Return to stale Reports tab; mark checkbox dirty before SWR resolves
      reportsVersion = 2;
      app.clickTab("reports");
      const fieldset = app.el("content").querySelector("fieldset")!;
      const [sharedInput] = fieldset.querySelectorAll("input");
      sharedInput.checked = true;
      sharedInput.dispatch("change");

      await flushTurns(4);
      expect(staleReportsResolve).not.toBeNull();
      staleReportsResolve!(
        makeJsonRes(200, {
          months: [{ year: 2026, month: 12, label: "December 2026", due: true, report: null }],
        }),
      );
      await flushTurns();

      // Dirty report checkbox remains intact and banner is shown
      expect(app.el("content").querySelector("fieldset")).toBe(fieldset);
      expect(sharedInput.checked).toBe(true);
      expect(app.el("update-banner").classList.contains("hidden")).toBe(false);
      expect(app.el("status").textContent).toContain("Updates available");

      // Saving the report clears dirty state and hides the pending update banner
      const saveBtn = fieldset.querySelector("button")!;
      saveBtn.dispatch("click");
      await flushTurns();
      expect(app.el("update-banner").classList.contains("hidden")).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

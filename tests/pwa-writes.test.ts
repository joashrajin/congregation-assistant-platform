import { describe, expect, it } from "vitest";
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
    expect(js).toMatch(/signedFetch\("GET",\s*"\/clm-mobile\/v1\/web-push\/subscription"\)/);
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

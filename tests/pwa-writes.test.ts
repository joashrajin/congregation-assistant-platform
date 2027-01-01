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
    expect(js).not.toMatch(/\bvar\s+/);
    expect(js).not.toMatch(/(?<!Number\.)\bisNaN\s*\(/);
    expect(js).toContain("Number.isNaN(hoursVal)");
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
    expect(() => new Function(sw)).not.toThrow();
    expect(sw).not.toMatch(/\bvar\s+/);
    expect(sw).toContain('url.pathname.indexOf("/app/") !== 0');
    expect(sw).toContain('url.pathname.indexOf("/clm-mobile/") === 0');
    expect(sw).toContain('url.pathname.indexOf("/clm-hall-bridge/") === 0');
  });
});

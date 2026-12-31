import { describe, expect, it } from "vitest";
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

  it("wires existing authenticated /clm-mobile/v1 GET endpoints with admin gating and error handling", async () => {
    const res = asPlain(await getClientJs());
    const js = String(res.body ?? "");

    // Existing read views
    expect(js).toMatch(/signedFetch\("GET",\s*"\/clm-mobile\/v1\/me"\)/);
    expect(js).toMatch(/signedFetch\("GET",\s*"\/clm-mobile\/v1\/assignments"\)/);
    expect(js).toMatch(/signedFetch\("GET",\s*"\/clm-mobile\/v1\/messages"\)/);
    expect(js).toMatch(/signedFetch\("GET",\s*"\/clm-mobile\/v1\/hall-duties"\)/);

    // Newly wired read-only parity views
    expect(js).toMatch(/signedFetch\("GET",\s*"\/clm-mobile\/v1\/schedule"\)/);
    expect(js).toMatch(/signedFetch\("GET",\s*"\/clm-mobile\/v1\/assignment-notices"\)/);
    expect(js).toMatch(/signedFetch\("GET",\s*"\/clm-mobile\/v1\/public-talks"\)/);
    expect(js).toMatch(/signedFetch\("GET",\s*"\/clm-mobile\/v1\/my-territories"\)/);

    // Pending requests view is gated to administrators
    expect(js).toContain('if (currentScheduleView === "requests" && !isAdmin)');
    expect(js).toContain('schedSubtabs.push({ key: "requests", label: "Requests" })');

    // Friendly 401/403/network error handling without leaking tokens
    expect(js).toContain("httpErr.status = res.status;");
    expect(js).toContain("function friendlyErrorMessage(err)");
    expect(js).toContain("err.status === 401");
    expect(js).toContain("err.status === 403");
    expect(js).toContain('err.name === "TypeError"');

    // Accessible sub-tabs and active tab state
    expect(js).toContain('bar.setAttribute("role", "tablist")');
    expect(js).toContain('btn.setAttribute("aria-pressed"');
    expect(js).toContain('setAttribute("aria-current", "page")');
  });
});

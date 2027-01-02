import type { RouteResponse } from "spacepress/server";

export const access = "anyone";

export async function GET(): Promise<RouteResponse> {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <meta name="robots" content="noindex,nofollow" />
  <meta name="theme-color" content="#1e3a5f" />
  <link rel="manifest" href="/app/manifest.webmanifest" />
  <title>Congregation Assistant</title>
  <style>
    :root { --bg:#f8fafc; --card:#fff; --ink:#0f172a; --muted:#475569; --accent:#1e3a5f; --accent-soft:#d3e4fa; --border:#e2e8f0; --border-control:#5c6f84; --danger:#b91c1c; --ok:#166534; }
    * { box-sizing: border-box; }
    html { scroll-padding-bottom: calc(104px + env(safe-area-inset-bottom)); }
    body { margin:0; font-family:system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--ink); padding:16px 16px calc(104px + env(safe-area-inset-bottom)); max-width:520px; margin-inline:auto; }
    h1 { font-size:1.35rem; margin:0 0 4px; }
    h2 { font-size:1.05rem; margin:0 0 8px; }
    h3 { font-size:0.95rem; margin:12px 0 6px; }
    .muted { color:var(--muted); font-size:0.875rem; margin:0 0 12px; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:14px; margin-bottom:12px; }
    label { display:block; font-size:0.85rem; font-weight:600; margin-bottom:4px; }
    input, select, textarea { width:100%; padding:10px; border:1px solid var(--border-control); border-radius:8px; font-size:1rem; margin-bottom:10px; background:#fff; color:var(--ink); font-family:inherit; }
    textarea { min-height:84px; resize:vertical; }
    input[type="checkbox"] { width:auto; margin:0 8px 0 0; }
    .check-row { display:flex; align-items:center; font-size:0.9rem; font-weight:500; margin-bottom:8px; cursor:pointer; }
    button { background:var(--accent); color:#fff; border:none; border-radius:8px; padding:10px 14px; font-size:0.95rem; font-weight:600; cursor:pointer; }
    button.secondary { background:#fff; color:var(--ink); border:1px solid var(--border-control); }
    button.danger { background:var(--danger); }
    button:disabled { opacity:0.55; cursor:not-allowed; }
    .row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
    .err { color:var(--danger); font-size:0.875rem; margin:8px 0 0; }
    .ok { color:var(--ok); font-size:0.875rem; margin:6px 0 0; }
    .err:empty, .ok:empty { margin:0; }
    .item { border-top:1px solid var(--border); padding:8px 0; }
    .item:first-child { border-top:none; }
    .report-fieldset { border:none; border-top:1px solid var(--border); margin:0; padding:8px 0; min-width:0; }
    .report-fieldset:first-child { border-top:none; }
    .report-fieldset legend { font-weight:600; padding:0; margin:0; float:left; width:100%; }
    .report-fieldset legend + * { clear:both; }
    .item-head { display:flex; align-items:center; justify-content:space-between; gap:8px; }
    .badge { display:inline-block; background:#e2e8f0; color:var(--ink); border-radius:999px; padding:2px 8px; font-size:0.72rem; font-weight:600; white-space:nowrap; }
    .subtabs { display:flex; gap:6px; flex-wrap:wrap; margin:0 0 12px; }
    .subtabs button { background:#fff; color:var(--muted); border:1px solid var(--border-control); padding:6px 10px; font-size:0.82rem; font-weight:600; border-radius:8px; }
    .subtabs button.active { background:var(--accent); color:#fff; border-color:var(--accent); }
    .inline-form { margin-top:8px; padding-top:8px; border-top:1px dashed var(--border); }
    nav { position:fixed; bottom:0; left:0; right:0; background:#fff; border-top:1px solid var(--border); display:flex; flex-wrap:wrap; justify-content:space-around; gap:2px; row-gap:4px; padding:8px 4px calc(8px + env(safe-area-inset-bottom)); }
    nav button { flex:1; background:transparent; color:var(--muted); border:1px solid transparent; padding:6px 4px; font-size:0.75rem; font-weight:600; border-radius:8px; text-align:center; }
    nav button.active { background:var(--accent-soft); color:var(--ink); border-color:var(--accent); }
    .hidden { display:none; }
  </style>
</head>
<body>
  <header>
    <h1>Congregation Assistant</h1>
    <p id="status" class="muted" aria-live="polite" role="status" aria-atomic="true">Not paired yet. Enter a one-time pairing code from Mobile devices.</p>
  </header>

  <main>
    <section id="pair-view" class="card">
      <h2>Connect this device</h2>
      <p class="muted">Generates a local P-256 device key in this browser. Your private key never leaves this device.</p>
      <label for="pair-mode">Mode</label>
      <select id="pair-mode">
        <option value="participant">Participant</option>
        <option value="admin">Administrator</option>
      </select>
      <label for="pair-code">One-time pairing code</label>
      <input id="pair-code" type="text" autocomplete="off" placeholder="Enter pairing code" />
      <label for="device-name">Device label</label>
      <input id="device-name" type="text" placeholder="My iPhone or iPad" />
      <button id="pair-btn" type="button">Pair device</button>
      <p id="pair-error" class="err" role="alert" aria-live="assertive" aria-atomic="true"></p>
    </section>

    <section id="app-view" class="hidden">
      <div id="update-banner" class="card hidden">
        <div class="item-head">
          <span id="update-banner-text">New updates are available.</span>
          <button id="load-updates-btn" class="secondary" type="button">Load updates</button>
        </div>
      </div>
      <div id="content" class="card"></div>
      <div class="row">
        <button id="refresh-btn" class="secondary" type="button">Refresh</button>
        <button id="disconnect-btn" class="danger" type="button">Disconnect device</button>
      </div>
      <p id="app-error" class="err" role="alert" aria-live="assertive" aria-atomic="true"></p>
    </section>
  </main>

  <nav id="tab-bar" class="hidden" aria-label="Companion navigation">
    <button type="button" data-tab="home" class="active" aria-current="page">Home</button>
    <button type="button" data-tab="schedule">Schedule</button>
    <button type="button" data-tab="notices">Notices</button>
    <button type="button" data-tab="reports">Reports</button>
    <button type="button" data-tab="hall">Hall</button>
    <button type="button" data-tab="lookup">Lookup</button>
  </nav>

  <script src="/app/client.js" defer></script>
</body>
</html>`;

  return {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "content-security-policy":
        "default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'",
    },
    body: html,
  };
}

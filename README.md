# Congregation Assistant Platform

Open-source multi-congregation platform and onboarding portal for **Congregation Assistant**, built with [SpacePress](https://spacepress.dev).

This repository runs on **Spacefast** for managed multi-congregation hosting (each approved congregation isolated in its own Space and database) and compiles to standard **PHP 8 WordPress plugins** (`npx spacepress build`) so any single congregation can self-host on WordPress.

## Current scope

- **Control plane (`CLM_APP_MODE=platform`, default):** Public onboarding landing page (`/`), Coordinator / Secretary application form (`/apply`), POST-confirmed email verification (`/verify`), operator review queue (`/admin/applications`), and WordPress self-hosting guide (`/self-host`).
- **Congregation mode (`CLM_APP_MODE=congregation`):** Disables onboarding pages/mutations (`404`) and turns `/` and the mobile navigation directly into the congregation's workspace.
- **Mobile-first workspace (`/workspace/*`):** People & settings (`/workspace`), meeting week scheduling (`/workspace/schedule`), notices & special events (`/workspace/notices`), meeting attendance & memorial (`/workspace/attendance`), field service reports & S-1 summary (`/workspace/reports`), shared hall bridge, maintenance cards & view-only rota link controls (`/workspace/hall`, `/workspace/hall/cards`), device pairing with scannable pure-TS ISO/IEC 18004 QR SVG codes (`/workspace/devices`), and bi-directional encrypted migration import/export (`/workspace/import`, `/workspace/export`).
- **Native `/clm-mobile/v1` API parity (111 routes):** Canonical `CLM-MOBILE-V1` P-256 ECDSA-signed endpoints covering pairing v2, token refresh, disconnect, privacy notice acknowledgement, assignments, schedules, drafts & optimistic publish, slot swaps, devices & connect links (`GET/POST/DELETE /mobile/*`, `/connect-links/*`), inbox polling, notices & proposals, special events, attendance & memorial, field service reports & group overseer views, pioneer hours & auxiliary pioneer applications, public talks/speakers/away talks, field service meetings, group visits, shepherding calls, public witnessing, territories, encrypted emergency contacts/deletion requests, shared hall duties & maintenance v2, view-only `/hall-rota`, and RFC 8291/8292 Web Push subscriptions & test delivery.
- **Shared Kingdom Hall Bridge (`/clm-hall-bridge/v1`, 7 routes):** Signed peer-to-peer bridge for cleaning/gardening rotas and shared maintenance task cards between Spacefast and WordPress congregations without sharing publisher PII (see [`docs/HALL-BRIDGE-V1.md`](docs/HALL-BRIDGE-V1.md)).
- **Companion PWA (`/app/client`):** Installable, CSP-safe (`script-src 'self'`, `textContent`-only DOM) companion web app supporting WebCrypto P-256 pairing, live tabs (Home, Schedule, Notices, Reports, Hall), field service report submission, Web Push opt-in/out + test, and admin notice quick-post.
- **Bi-directional encrypted migration (`clm-migration-v1`):** Dry-run preview and idempotent upsert importer/exporter covering core records plus optional non-encrypted `extended` modules (`fieldServiceReports`, `meetingAttendance`, `notices`, `specialEvents`, `publicTalks`, `territories`, `fieldServiceArrangements`, `groupVisits`), while keeping encrypted/key-bound tables (`shepherding_calls`, `emergency_families`, `push_subscriptions`) strictly in `deferredModules` (see [`docs/MIGRATION-BUNDLE-V1.md`](docs/MIGRATION-BUNDLE-V1.md)).
- **Legacy WordPress hash & key parity:** Domain-separated HMAC-SHA256 digests use the legacy `purpose + "\0" + raw_secret` separator (`mobile.nonce` hashes `deviceUid + "\0" + nonce`), deterministic `mobile.inbox-check-token` / `mobile.inbox-check` derivation, and `CLM_DATA_KEY` / `CLM_TOKEN_KEY` accept optional `hex:` / `base64:` prefixes.
- **`/wp-json/clm-mobile/v1/*` routing boundary:** New devices connect directly to `/clm-mobile/v1/*`. For zero-re-pair cutover of legacy WordPress-paired devices still calling `/wp-json/clm-mobile/v1/*`, place a thin reverse-proxy/Cloudflare path rewrite (`/wp-json/clm-mobile/v1/*` → `/clm-mobile/v1/*`, preserving method, body, headers, and query string) in front of the custom domain.

## Environment variables

Set two distinct 32-byte random keys (64-character hex or 44-character canonical base64, optionally prefixed with `hex:` or `base64:`) in Spacefast Environment Variables or your WordPress server environment:

| Variable | Purpose |
| --- | --- |
| `CLM_DATA_KEY` | Master key for `AES-256-GCM` + `HKDF-SHA256` envelope encryption of sensitive records. |
| `CLM_TOKEN_KEY` | Separate key for HMAC-SHA256 digests of opaque verification, pairing, hall-bridge, rota, and session tokens. |
| `CLM_APP_MODE` | Optional mode switch: `platform` (default onboarding control plane + workspace) or `congregation` (isolated congregation workspace only). |
| `CLM_VAPID_PUBLIC_KEY` | Optional base64url P-256 VAPID public key for RFC 8291/8292 Web Push delivery. |
| `CLM_VAPID_PRIVATE_KEY` | Optional base64url P-256 VAPID private key for RFC 8291/8292 Web Push delivery (fails closed / skips fan-out when unset). |
| `CLM_VAPID_SUBJECT` | Optional `mailto:` or `https:` VAPID contact subject. |

Both `CLM_DATA_KEY` and `CLM_TOKEN_KEY` must be present and distinct. The platform fails closed (never falls back to WordPress salts, database rows, or default values).

Example generation:

```bash
openssl rand -hex 32   # use one value for CLM_DATA_KEY
openssl rand -hex 32   # use a second, distinct value for CLM_TOKEN_KEY
```

## Local commands

```bash
npm install           # Installs dependencies and sets up Lefthook git hooks automatically (via prepare)
npm run format        # Format TypeScript, TSX, CSS, and non-generated JSON files with Biome
npm run format:check  # Verify formatting without modifying files
npm run lint          # Run Biome static linter
npm run lint:fix      # Apply safe Biome lint fixes
npm run wp:build      # Generate SpacePress declarations and compile standalone PHP 8 WordPress plugins to sp/dist/
npm run typecheck     # TypeScript type check (tsc --noEmit; run after npm run wp:build on clean checkouts)
npm run check         # SpacePress compiler check
npm test              # Vitest unit tests
npm run sf:check      # Spacefast deployment check (requires network access to api.spacefast.com)
```

### Git hooks (Lefthook)

Running `npm install` automatically installs the git hooks configured in `lefthook.yml`:

- **`pre-commit`**: Runs strict Biome lint/format checks on staged files (excluding `sp/_generated/`, `sp/dist/`, and `package-lock.json`), then runs `npm run typecheck` and `npm test`.
- **`pre-push`**: Runs full verification (`npm run lint`, `npm run format:check`, `npm run wp:build`, `npm run typecheck`, `npm run check`, `npm test`, and `npm run sf:check`) before commits reach `main`.

See [`docs/SPACEPRESS-COMPILER-NOTES.md`](docs/SPACEPRESS-COMPILER-NOTES.md) for verified SpacePress `1.0.1` compiler guardrails.

## Dual-target deployment

- **Spacefast:** Push to a GitHub-connected Space or run `npx sf publish --space <id> --wait --api-url https://api.spacefast.com`.
- **Self-hosted WordPress (recommended — verified GitHub Releases):** Download the four plugin ZIP archives (`spacepress-app-congregation-assistant.zip`, `spacepress-runtime.zip`, `spacepress-admin.zip`, and `spacepress-identity.zip`) and `SHA256SUMS.txt` from the [latest GitHub Release](https://github.com/joashrajin/congregation-assistant-platform/releases/latest) (WordPress 7.2+, PHP 8.5+, MySQL 8.0+ / MariaDB 10.11+ / SQLite 3.37+). Verify checksums and GitHub build provenance attestations before installing:

```bash
sha256sum -c SHA256SUMS.txt
for file in spacepress-*.zip SHA256SUMS.txt; do
  gh attestation verify "$file" --repo joashrajin/congregation-assistant-platform
done
```

  Then install the four ZIPs into your WordPress site's `wp-content/plugins/` directory and activate them via `wp plugin activate --context=cli`.
- **Self-hosted WordPress (optional fallback — build from source):** If you prefer to compile locally instead of using a GitHub Release bundle, run `npm run wp:build` and deploy the generated plugins from `sp/dist/wp-content/plugins/`.

## Next steps

- Live end-to-end verification against physical Android devices and a paired WordPress site using [`docs/LIVE-TESTING-CHECKLIST.md`](docs/LIVE-TESTING-CHECKLIST.md).
- Optional `/app/**` public path grant in Spacefast to expose `/app/client` for browser pairing, and optional VAPID keys to enable live Web Push fan-out.
- Optional future additions: automated Space provisioning after approval, desktop `/workspace/*` pages for Cluster 1 modules, and printable PDF/HTML export sheets (S-1, S-89, S-13, hall rota).

## License

GNU General Public License v2.0 or later (`GPL-2.0-or-later`).

This program is free software; you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation; either version 2 of the License, or (at your option) any later version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.

[`LICENSE`](LICENSE) has the full text of version 2.

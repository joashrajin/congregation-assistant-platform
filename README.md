# Congregation Assistant Platform

Open-source multi-congregation platform and onboarding portal for **Congregation Assistant**, built with [SpacePress](https://spacepress.dev).

This repository runs on **Spacefast** for managed multi-congregation hosting (each approved congregation isolated in its own Space and database) and compiles to standard **PHP 8 WordPress plugins** (`npx spacepress build`) so any single congregation can self-host on WordPress.

## Current scope (Milestones 1–3)

- **Control plane (`CLM_APP_MODE=platform`, default):** Public onboarding landing page (`/`), Coordinator / Secretary application form (`/apply`), POST-confirmed email verification (`/verify`), operator review queue (`/admin/applications`), and WordPress self-hosting guide (`/self-host`).
- **Congregation mode (`CLM_APP_MODE=congregation`):** Disables onboarding pages/mutations (`404`) and turns `/` and the mobile navigation directly into the congregation's workspace (`Workspace`, `Schedule`, `Devices`, `Account`).
- **Mobile-first workspace:** People & settings (`/workspace`), meeting week scheduling (`/workspace/schedule`), and device pairing with scannable pure-TS ISO/IEC 18004 QR SVG codes (`/workspace/devices`).
- **Native `/clm-mobile/v1` API parity:** Canonical `CLM-MOBILE-V1` P-256 ECDSA-signed endpoints supporting pairing v2, token refresh, disconnect, privacy notice acknowledgement, personal assignments (`GET /assignments`), interactive admin schedules (`GET /schedule`), candidate lookups with same-week conflict tokens (`GET /parts/{id}/candidates`), slot swaps (`PUT /assignment-slots`), connected device list/revoke (`GET /devices`, `POST /devices/{id}/revoke`), and inbox polling (`GET /inbox`, `POST /inbox/read-all`, `POST /inbox/{id}/read`, `POST /inbox/version`). Both Spacefast and self-hosted WordPress serve `/clm-mobile/v1/*` directly with zero redirects. Because SpacePress reserves `/wp-json/*` for WordPress core REST (bypassing `functions/` Workers), Spacefast local `rewrites` drop query strings, and proxy rules allow only `GET`/`HEAD`, migrated WordPress-paired devices calling `/wp-json/clm-mobile/v1/*` should either sit behind a thin reverse-proxy/Cloudflare path rewrite (`/wp-json/clm-mobile/v1/*` → `/clm-mobile/v1/*`, preserving method, body, headers, and query string) or re-pair once to `/clm-mobile/v1`.
- **Legacy WordPress hash & key parity:** Domain-separated HMAC-SHA256 digests use the legacy `purpose + "\0" + raw_secret` separator (`mobile.nonce` hashes `deviceUid + "\0" + nonce`), deterministic `mobile.inbox-check-token` / `mobile.inbox-check` derivation, and `CLM_DATA_KEY` / `CLM_TOKEN_KEY` accept optional `hex:` / `base64:` prefixes.
- **Encrypted migration importer (`/workspace/import`):** Dry-run preview and idempotent upsert importer for `clm-migration-v1` encrypted backups (see [`docs/MIGRATION-BUNDLE-V1.md`](docs/MIGRATION-BUNDLE-V1.md)).

## Environment variables

Set two distinct 32-byte random keys (64-character hex or 44-character canonical base64, optionally prefixed with `hex:` or `base64:`) in Spacefast Environment Variables or your WordPress server environment:

| Variable | Purpose |
| --- | --- |
| `CLM_DATA_KEY` | Master key for `AES-256-GCM` + `HKDF-SHA256` envelope encryption of sensitive records. |
| `CLM_TOKEN_KEY` | Separate key for HMAC-SHA256 digests of opaque verification, pairing, and session tokens. |
| `CLM_APP_MODE` | Optional mode switch: `platform` (default onboarding control plane + workspace) or `congregation` (isolated congregation workspace only). |

Both keys must be present and distinct. The platform fails closed (never falls back to WordPress salts, database rows, or default values).

Example generation:

```bash
openssl rand -hex 32   # use one value for CLM_DATA_KEY
openssl rand -hex 32   # use a second, distinct value for CLM_TOKEN_KEY
```

## Local commands

```bash
npm install
npm test            # Vitest unit tests (crypto, validation, mobile-auth, app-mode, QR decode via jsqr, migration bundle)
npm run wp:build    # Generate SpacePress declarations and compile standalone PHP 8 WordPress plugins to sp/dist/
npm run typecheck   # Generate SpacePress declarations before running TypeScript type check (tsc --noEmit)
npm run check       # SpacePress compiler check
npm run sf:check    # Spacefast deployment check
```

## Dual-target deployment

- **Spacefast:** Push to a GitHub-connected Space or run `npx sf publish --space <id> --wait --api-url https://api.spacefast.com`.
- **Self-hosted WordPress:** Run `npm run wp:build` and deploy the generated plugins in `sp/dist/wp-content/plugins/` (WordPress 7.2+, PHP 8.5+, MySQL 8.0+ / MariaDB 10.11+ / SQLite 3.37+).

## Roadmap

- **Next:** Companion `wp clm export-migration` CLI exporter in the legacy WordPress plugin, automated Space provisioning after approval, and additional congregation modules (web push / `/clm/app/`, support roster, service schedule, public talks, field service, attendance).

## License

GNU General Public License v2.0 or later (`GPL-2.0-or-later`).

This program is free software; you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation; either version 2 of the License, or (at your option) any later version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.

[`LICENSE`](LICENSE) has the full text of version 2.

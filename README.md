# Congregation Assistant Platform

Open-source multi-congregation platform and onboarding portal for **Congregation Assistant**, built with [SpacePress](https://spacepress.dev).

This repository runs on **Spacefast** for managed multi-congregation hosting (each approved congregation isolated in its own Space and database) and compiles to standard **PHP 8 WordPress plugins** (`npx spacepress build`) so any single congregation can self-host on WordPress.

## Milestone 1 scope

- Public landing page (`/`) explaining the onboarding-by-request workflow and single-congregation self-hosting option.
- Coordinator / Secretary onboarding application form (`/apply`) with slug reservation checks, coordinator verification details when a Secretary applies, explicit operator/privacy agreement acceptance (`2026-12-v1`), and rate-limited server-side validation.
- Email ownership verification (`/verify`) using keyed HMAC-SHA256 token digests (`CLM_TOKEN_KEY`) with 24-hour expiry and POST confirmation so link prefetchers cannot consume tokens.
- Operator review queue (`/admin/applications`, restricted to `admin`) with key/crypto readiness status, application approval/decline actions, congregation directory metadata, and privacy-safe audit logs.
- Envelope encryption module (`sp/lib/crypto.ts`) implementing `AES-256-GCM` with `HKDF-SHA256` key derivation and context-bound AAD (`v1|<keyId>|<purpose>|<recordId>`), fail-closed when server keys are missing or non-distinct.
- Single-congregation WordPress self-hosting guide (`/self-host`).

## Environment variables

Set two distinct 32-byte random keys (64-character hex or 44-character base64) in Spacefast Environment Variables or your WordPress server environment:

| Variable | Purpose |
| --- | --- |
| `CLM_DATA_KEY` | Master key for `AES-256-GCM` + `HKDF-SHA256` envelope encryption of sensitive records. |
| `CLM_TOKEN_KEY` | Separate key for HMAC-SHA256 digests of opaque verification and session tokens. |

Both keys must be present and distinct. The platform fails closed (never falls back to WordPress salts, database rows, or default values).

Example generation:

```bash
openssl rand -hex 32   # use one value for CLM_DATA_KEY
openssl rand -hex 32   # use a second, distinct value for CLM_TOKEN_KEY
```

## Local commands

```bash
npm install
npm test            # Vitest unit tests for crypto and validation modules
npm run typecheck   # TypeScript type check
npm run check       # SpacePress compiler check
npm run wp:build    # Compile standalone PHP 8 WordPress plugins to sp/dist/
npm run sf:check    # Spacefast deployment check
```

## Dual-target deployment

- **Spacefast:** Push to a GitHub-connected Space or run `npx sf publish --space <id> --wait --api-url https://api.spacefast.com`.
- **Self-hosted WordPress:** Run `npm run wp:build` and deploy the generated plugins in `sp/dist/wp-content/plugins/` (WordPress 7.2+, PHP 8.5+, MySQL 8.0+ / MariaDB 10.11+ / SQLite 3.37+).

## Roadmap

- **Milestone 2:** Automated Space provisioning webhook/worker after approval, operator written-agreement tracking, and domain/TLS onboarding status.
- **Milestone 3:** Congregation Workspace schema (core publishers, meetings, assignments, territories) compiled for both Spacefast and self-hosted WordPress.
- **Milestone 4:** `/wp-json/clm-mobile/v1/*` contract compatibility bridge with the native Android app and PWA fixtures.

## License

GNU General Public License v2.0 or later (`GPL-2.0-or-later`).

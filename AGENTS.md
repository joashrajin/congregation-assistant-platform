# Repository guide for agents

This repository holds **Congregation Assistant Platform**, built with **SpacePress** (`^1.0.1`) so the same TypeScript codebase deploys to **Spacefast** and compiles cleanly to standard **PHP 8 WordPress plugins** for single-congregation self-hosting.

## Dual-target requirement

Every change must pass linting, formatting, and all five dual-target checks before pushing to `main`, in the dependency-safe order run by CI (`.github/workflows/ci.yml`):

1. `npm run format` / `npm run format:check` (`biome format --write .` / `biome format .` — enforces 2-space indentation, double quotes, and semicolons across `.ts`, `.tsx`, `.css`, and non-generated `.json` files, excluding `sp/_generated/`, `sp/dist/`, and `package-lock.json`)
2. `npm run lint` / `npm run lint:fix` (`biome lint .` / `biome lint --write .` — enforces strict Biome static lint rules)
3. `npm run wp:build` (`spacepress build` — verifies standalone PHP plugin compilation into `sp/dist/` and generates gitignored `sp/_generated/*.d.ts` and `sp/_generated/types/**/*.d.ts` required by TypeScript on clean checkouts)
4. `npm run typecheck` (`tsc --noEmit` — run after `npm run wp:build` on clean checkouts)
5. `npm run check` (`spacepress check`)
6. `npm test` (Vitest unit tests)
7. `npm run sf:check` (`sf check --api-url https://api.spacefast.com` — verifies Spacefast deployment readiness; requires outbound HTTPS access to `api.spacefast.com`)

Local git hooks are managed by **Lefthook** (`lefthook.yml`) and installed automatically by `npm install` (via the `prepare` script: `lefthook install`):

- `pre-commit` runs strict Biome checks on staged files (excluding `sp/_generated/`, `sp/dist/`, `package-lock.json`, `node_modules/`, `.spacefast/`, `.spacepress/`, and `.sp/`), followed by `npm run typecheck` and `npm test`.
- `pre-push` runs full verification (`npm run lint`, `npm run format:check`, `npm run wp:build`, `npm run typecheck`, `npm run check`, `npm test`, and `npm run sf:check`) so unchecked commits do not deploy to Spacefast.

GitHub Actions runs the dual-target sequence in `.github/workflows/ci.yml` on every pull request and push to `main` using Node.js 22 and `npm ci`. Pull request runs cancel superseded in-progress runs for the same PR, while `main` push runs always finish. Keep `package-lock.json` in sync whenever `package.json` dependencies change so `npm ci` stays deterministic (and configure `main` branch protection in GitHub repository settings to require the `verify` check before merge).

Do not add a top-level `"build"` script to `package.json`: Spacefast's publish detector interprets `"build"` as a generic static-site Node build expecting a static output folder instead of deploying `spacepress.config.ts` + `sp/` directly as a managed SpacePress app.

## WordPress release pipeline

- Tag pushes matching `v*.*.*` trigger `.github/workflows/release-wordpress.yml` to build, verify, checksum, attest, and publish the four standalone WordPress plugin ZIPs (`spacepress-app-congregation-assistant.zip`, `spacepress-runtime.zip`, `spacepress-admin.zip`, and `spacepress-identity.zip`) plus `SHA256SUMS.txt` to GitHub Releases.
- The workflow keeps `contents: read` at the workflow level and splits work into a read-only `build` job (`npm ci`, `npm run wp:build`, `npm run typecheck`, `npm run check`, `npm test`, archive verification, deterministic `SHA256SUMS.txt` generation, and run-unique artifact upload) followed by a `publish` job (`contents: write`, `id-token: write`, `attestations: write`) that verifies checksums, generates `actions/attest-build-provenance` attestations for all five files, and creates the GitHub Release (automatically marking tags containing a hyphen such as `v0.2.0-rc.1` as prereleases).
- Always pass `github.ref_name` through `env:` mappings in workflow shell steps (never interpolate `${{ github.ref_name }}` directly inside `run:`) and validate tags against the strict semver regex before building or publishing.
- To cut a release after `main` is green: `git tag vX.Y.Z && git push origin vX.Y.Z` (or `vX.Y.Z-rc.1` for a prerelease). Local verification parity commands before tagging: `npm run wp:build`, `npm run typecheck`, `npm run check`, `npm test`, and `npm run sf:check`; operators verify published bundles with `sha256sum -c SHA256SUMS.txt` and `gh attestation verify <file> --repo joashrajin/congregation-assistant-platform`.

## SpacePress compiler rules

- Read runtime secrets in handlers and server libs ONLY via static `process.env.NAME` (never `env("...")`, never dynamic `process.env[key]`, never WordPress salts like `AUTH_KEY`).
- Declare explicit element types on empty arrays (`const items: string[] = []`). Avoid `items.push(...more)`; use `[...items, ...more]` or a loop.
- Always check `db.<kind>.get(...)` for null/undefined before reading properties.
- Derive actor identity strictly from `ctx.user` inside mutations/queries; never trust client-supplied user IDs.
- Use `db.system.<kind>.*` only inside validated/authorized mutations, never in unauthenticated queries.
- Never edit files inside `sp/_generated/` by hand. Commit `sp/_generated/migrations/` and `sp/_generated/wp-plugins.lock.json`. Do NOT commit `sp/dist/`, `.spacefast/`, `.spacepress/`, `.sp/`, `node_modules/`, or `.env*`.

## Security and privacy invariants

- `CLM_DATA_KEY` and `CLM_TOKEN_KEY` must be independent 32-byte keys provided via runtime environment variables. Fail closed if missing, invalid, or identical.
- Never store raw verification tokens, pairing codes, access/refresh tokens, or inbox version tokens; store only domain-separated HMAC-SHA256 digests produced with `CLM_TOKEN_KEY`.
- Never write emails, personal names, secrets, or tokens into `audit_events` summaries or logs.
- Keep verification endpoints as POST mutations (not GET mutations) so email link prefetchers cannot consume tokens.
- Keep `/verify`, `/admin/applications`, and `/workspace/**` marked `noindex`.
- Never edit or delete existing folders under `sp/_generated/migrations/`; schema changes must be forward-only.

## Mobile-first & `/clm-mobile/v1` compatibility

- Keep every day-to-day workflow thumb-first (44–48px touch targets, stacked cards instead of wide tables, no `wp-admin` required). Territory KMZ polygon splitting is the expected desktop-assisted exception.
- Preserve exact `/clm-mobile/v1` wire compatibility (canonical `CLM-MOBILE-V1` request signing, canonical P-256 SPKI verification, `purpose + "\0" + rawSecret` HMAC separator matching legacy `Crypto::token_hash`, deterministic `mobile.inbox-check-token` / `mobile.inbox-check`, `clm_`-prefixed errors, `9999-12-31 23:59:59` refresh expiry) so existing Android and iPhone/iPad apps stay usable against this backend.
- Keep `sp/lib/qr-svg.ts` dependency-free pure TypeScript so both Spacefast and PHP 8 WordPress builds emit scannable QR pairing SVGs.
- Respect `CLM_APP_MODE` (`platform` default vs `congregation`) across onboarding pages, mutations, navigation, and `/`.
- Space `spc_f31f21d13c8d4a7097aa2114761311d5` is connected to GitHub push-to-deploy on `main`; push commits to `origin/main` rather than running `sf publish` directly.

# Architecture

## Mobile-first design & zero `wp-admin`

Every routine congregation and operator task runs inside the SpacePress app UI itself (no WordPress `wp-admin` required) using a phone-first layout that matches the existing **Congregation Assistant** Android and iPhone/iPad apps (`#0e4c8a` / `#9cccf8` palette, sticky top bar, fixed mobile bottom navigation bar, 44–48px touch targets, stacked cards instead of horizontal tables, and standalone PWA manifest/icons).

- **Phone-first (daily work):** Operator onboarding queue, provisioning tracking, people management, meeting week scheduling & assignment notifications, pairing codes, connected devices, and existing Android / iPhone/iPad client workflows.
- **Desktop-assisted (occasional authoring):** Territory KMZ/KML polygon splitting and boundary drawing, plus bulk initial CSV imports.

## Control plane vs congregation instances

The platform separates onboarding from congregation data:

1. **Control plane (this app):** Public onboarding portal (`/`, `/apply`, `/verify`, `/self-host`) and operator review queue (`/admin/applications`). Stores onboarding applications, non-PII congregation directory metadata (`slug`, `name`, `country`, `timezone`, `status`, `spaceId`, `siteUrl`, `publicSigningKey`), and privacy-safe `audit_events`.
2. **Congregation workspace & `/clm-mobile/v1` backend:** Phone-first admin screens (`/workspace`, `/workspace/schedule`, `/workspace/devices`) plus native P-256 ECDSA-signed `/clm-mobile/v1/*` endpoints so the existing Android app (`PairingPayloadParser.kt` accepts `https://<site>/clm-mobile/v1`) and iPhone/iPad PWA keep their exact shape while running on the upgraded backend.

## Onboarding and approval flow

1. A Coordinator or Secretary submits `/apply` with congregation details, role, contact email, optional verification notes, and acceptance of operator terms (`2026-12-v1`). When a Secretary applies, the Coordinator's name and email are also required.
2. `submitApplication` validates inputs, checks slug availability across `congregations` and active `congregation_applications`, generates a 32-byte random token, stores only `HMAC-SHA256(CLM_TOKEN_KEY, token)` with a 24-hour expiry, records an `audit_events` entry without PII, and emails a verification link to the applicant.
3. Opening `/verify?token=...` renders a confirmation button; submitting the form runs the `verifyApplicationEmail` POST mutation so automated GET prefetchers cannot consume the token. Upon match and expiry check, the token hash is cleared and status moves from `pending_verification` to `pending_review`.
4. An administrator reviews verified applications at `/admin/applications`, can resend verification tokens for unverified requests, approves or declines applications via `reviewApplication`, and records Space provisioning metadata (`status`, `spaceId`, `siteUrl`, `publicSigningKey`) via `recordCongregationProvisioning`.

## Application modes (`CLM_APP_MODE`)

`sp/lib/app-mode.ts` reads static `process.env.CLM_APP_MODE`:
- **`platform` (default):** Enables the onboarding portal (`/apply`, `/verify`, `/admin/applications`, `/self-host`) and onboarding mutations alongside `/workspace/**`.
- **`congregation`:** Disables onboarding pages (`notFound()`) and onboarding mutations (`404`), displays the congregation's name on `/`, and routes top/bottom navigation directly to `/workspace`, `/workspace/schedule`, `/workspace/devices`, and `/account`.

## Native `/clm-mobile/v1` wire compatibility

- Pairing (`POST /clm-mobile/v1/pair`) accepts contract version `2` with a 43-char pairing code and canonical P-256 SPKI public key (trailing bytes rejected via re-export comparison). `/workspace/devices` renders a scannable pure-TypeScript ISO/IEC 18004 QR Code SVG (`sp/lib/qr-svg.ts`, Byte mode, Level M, Versions 1–14) with manual fallback details collapsed below.
- Authenticated routes (`GET /me`, `POST /token/refresh`, `POST /disconnect`, `POST /privacy-notice/acknowledgement`, `GET /assignments`, `GET /schedule`, `GET /parts/{id}/candidates`, `PUT /assignment-slots`, `GET /devices`, `POST /devices/{id}/revoke`, `GET /inbox`, `POST /inbox/read-all`, `POST /inbox/{id}/read`) verify `CLM-MOBILE-V1` 8-line canonical request signatures with `ECDSA-SHA256`, ±300s timestamp skew check, replay protection via `mobile_request_nonces`, and keyed HMAC-SHA256 token digests (`CLM_TOKEN_KEY`).
- Renewing a login (`POST /token/refresh`) keeps the digest of the token it was made with in `mobile_devices.previousRefreshTokenHash`. That one token may renew again, without a time limit, until the phone first uses the new access token; then it is cleared. A phone that lost the answer therefore stays signed in, as with the WordPress plugin.
- Shepherding calls record who they visit (`shepherding_calls.participantId`, `householdParticipantId` in the API). The Coordinator sees every call and is the only one who can delete one in the app; website administrators also see and delete them on `/workspace/care`. Another elder's list, overview and saves leave out calls on himself or his Emergency family, and calls with nobody on record (`sp/lib/mobile-shepherding.ts`).
- Interactive swapping on `PUT /clm-mobile/v1/assignment-slots` requires `schedule:swap` + admin mode, enforces optimistic concurrency against `expectedParticipantId`/`expectedAssignmentId`, requires a constant-time-verified `sameWeekConflictToken` (`mobile.same-week-conflict`) when assigning a duplicate same-week slot, rotates `meeting_weeks.rowVersion`, creates privacy-safe `mobile_notifications`, and logs `mobile.slot_swapped` to `audit_events`.
- Background inbox polling (`POST /clm-mobile/v1/inbox/version`) derives deterministic tokens (`mobile.inbox-check-token`) and hashes them under `mobile.inbox-check`, matching the legacy WordPress plugin.
- **`/wp-json/clm-mobile/v1/*` routing boundary (verified on Spacefast `v8`):** SpacePress reserves `/wp-json/*` for WordPress core REST, Spacefast routes `/wp-json/*` to WordPress ahead of `functions/` Workers (and adding `functions/` switches publish mode to `spacepress+functions`, exposing repo-root static files), Spacefast local `rewrites` drop query strings, and Spacefast `proxy` rules allow only `GET`/`HEAD`. New devices connect directly to `/clm-mobile/v1/*` (accepted natively by Android's `PairingPayloadParser` with zero redirects). For zero-re-pair cutover of legacy WordPress-paired devices that still call `/wp-json/clm-mobile/v1/*`, put a thin reverse-proxy/Cloudflare path rewrite in front of the congregation's custom domain rewriting `/wp-json/clm-mobile/v1/*` → `/clm-mobile/v1/*` while preserving method, body, headers, and query string (or re-pair once to `/clm-mobile/v1`).

## Encrypted WordPress migration (`clm-migration-v1`)

`sp/lib/migration-bundle.ts`, `sp/lib/migration-export.ts`, `sp/lib/migration-extended.ts`, `/workspace/import`, and `/workspace/export` implement the bi-directional authenticated encrypted migration format documented in [`docs/MIGRATION-BUNDLE-V1.md`](MIGRATION-BUNDLE-V1.md): dry-run preview (`previewMigrationBundle`), idempotent UID-keyed upsert (`applyMigrationBundle`), and export (`exportMigrationBundle`) covering settings, participants, meeting weeks, meeting parts, active paired `mobile_devices`, and optional non-encrypted `extended` modules (`fieldServiceReports`, `meetingAttendance`, `notices`, `specialEvents`, `publicTalks`, `territories`, `fieldServiceArrangements`, `groupVisits`). Encrypted/key-bound tables (`shepherding_calls`, `emergency_families`, `push_subscriptions`) stay strictly in `deferredModules`.

## Web Push & companion PWA (`/app/client`)

- **Web Push (`sp/lib/web-push-sender.ts`, `sp/lib/web-push-fanout.ts`):** Zero-dependency RFC 8291 (`aes128gcm` via `node:crypto` `webcrypto.subtle` ECDH P-256) and RFC 8292 (VAPID ES256 JWT) sender over SSRF-guarded `safeOutboundFetch`. `fanOutWebPush` skips immediately with zero DB reads when VAPID env vars are unset, filters by category preference flags (`notifyMessages`, `notifyAssignments`, `notifyInbox`, `notifyReports`), optional `participantIds` allowlist, and `excludeDeviceUid`, delivers in bounded 4-way batches, auto-purges `404`/`410` subscriptions, and never logs endpoints, keys, or payloads. Wired best-effort into `POST /clm-mobile/v1/messages`, `POST /clm-mobile/v1/schedule-drafts/publish`, and `POST /clm-mobile/v1/assignment-notices`.
- **Companion PWA (`sp/app/app/manifest.webmanifest`, `/app/client`, `/app/client.js`, `/app/sw.js`):** Strict CSP (`script-src 'self'`), `textContent`-only DOM rendering (zero `innerHTML`), shell-only service worker caching strictly under `/app/` (never caching `/clm-mobile/*` or `/clm-hall-bridge/*`), WebCrypto P-256 pairing with exact 8-line `CLM-MOBILE-V1` canonical signing (`p1363ToDer`), read tabs (Home, Schedule, Notices, Reports, Hall), field service report submission, Web Push opt-in/out + test, and admin notice quick-post.

## Cryptographic design (`sp/lib/crypto.ts` & `sp/lib/mobile-auth.ts`)

- **Keys:** `CLM_DATA_KEY` and `CLM_TOKEN_KEY`, each 32 bytes (64-char hex or canonical base64, with optional `hex:` / `base64:` prefix parity with WordPress `Crypto::decode_key`), read strictly from `process.env`, trimmed, checked for equality via `timingSafeEqual`, and rejected if missing, malformed, or identical.
- **Envelope encryption:** `HKDF-SHA256` derives a 32-byte subkey per `(keyId, purpose)` with salt `clm-platform:<keyId>` and info `<purpose>`. `AES-256-GCM` encrypts with a fresh 12-byte random IV and additional authenticated data `v1|<keyId>|<purpose>|<recordId>`.
- **Opaque tokens & legacy parity:** Generated with `randomBytes(32).toString("base64url")` (43 chars). Stored only as domain-separated HMAC-SHA256 hex digests (`purpose + "\0" + rawSecret`, and `deviceUid + "\0" + nonce` for `mobile.nonce`) keyed by `CLM_TOKEN_KEY` and compared in constant time, matching legacy WordPress `Crypto::token_hash`. Mobile-created `mobile_pairing_grants.createdByUserId` values use a negative sentinel (`mobileMakerKey`) so mobile `participants.id` values never collide with positive web `users.id` values.

## Dual-target self-hosting parity

Core logic relies strictly on SpacePress APIs and the compiled `node:crypto` subset (`createCipheriv`, `createDecipheriv`, `createHash`, `createHmac`, `createPrivateKey`, `createPublicKey`, `createSign`, `createVerify`, `hkdfSync`, `randomBytes`, `randomUUID`, `timingSafeEqual`, `webcrypto`) with no Spacefast-only JS Worker dependencies. Running `npm run wp:build` outputs standard PHP 8 WordPress plugins into `sp/dist/wp-content/plugins/`.

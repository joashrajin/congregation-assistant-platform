# Architecture

## Control plane vs congregation instances

The platform separates onboarding from congregation data:

1. **Control plane (this app):** Public onboarding portal (`/`, `/apply`, `/verify`, `/self-host`) and operator review queue (`/admin/applications`). Stores only onboarding applications, non-PII congregation directory metadata (`slug`, `name`, `country`, `timezone`, `status`, `spaceId`, `siteUrl`, `publicSigningKey`), and privacy-safe `audit_events`. No publisher records, meeting assignments, or congregation notes live here.
2. **Congregation Spaces (Milestone 2+):** Each approved congregation receives its own isolated Space and database (on Spacefast) or runs the compiled plugin bundle on its own WordPress site (self-hosted).

## Onboarding and approval flow

1. A Coordinator or Secretary submits `/apply` with congregation details, role, contact email, optional verification notes, and acceptance of operator terms (`2026-12-v1`). When a Secretary applies, the Coordinator's name and email are also required.
2. `submitApplication` validates inputs, checks slug availability across `congregations` and active `congregation_applications`, generates a 32-byte random token, stores only `HMAC-SHA256(CLM_TOKEN_KEY, token)` with a 24-hour expiry, records an `audit_events` entry without PII, and emails a verification link to the applicant.
3. Opening `/verify?token=...` renders a confirmation button; submitting the form runs the `verifyApplicationEmail` POST mutation so automated GET prefetchers cannot consume the token. Upon match and expiry check, the token hash is cleared and status moves from `pending_verification` to `pending_review`.
4. An administrator reviews verified applications at `/admin/applications` and approves or declines them via `reviewApplication`. Approval creates a `congregations` directory record with status `provisioning` and logs an `audit_events` entry.

## Cryptographic design (`sp/lib/crypto.ts`)

- **Keys:** `CLM_DATA_KEY` and `CLM_TOKEN_KEY`, each 32 bytes (64-char hex or base64), read strictly from `process.env`, trimmed, checked for equality via `timingSafeEqual`, and rejected if missing, malformed, or identical.
- **Envelope encryption:** `HKDF-SHA256` derives a 32-byte subkey per `(keyId, purpose)` with salt `clm-platform:<keyId>` and info `<purpose>`. `AES-256-GCM` encrypts with a fresh 12-byte random IV and additional authenticated data `v1|<keyId>|<purpose>|<recordId>`. Format: `v1:<keyId>:<ivB64>:<tagB64>:<ctB64>`.
- **Opaque tokens:** Generated with `randomBytes(32).toString("base64url")`. Stored only as HMAC-SHA256 hex digests keyed by `CLM_TOKEN_KEY` and compared in constant time.

## Dual-target self-hosting parity

Core logic relies strictly on SpacePress APIs and the compiled `node:crypto` subset (`createCipheriv`, `createDecipheriv`, `createHmac`, `hkdfSync`, `randomBytes`, `timingSafeEqual`) with no Spacefast-only JS Worker dependencies. Running `npm run wp:build` outputs standard PHP 8 WordPress plugins into `sp/dist/wp-content/plugins/`.

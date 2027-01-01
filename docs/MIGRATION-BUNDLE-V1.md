# Encrypted Migration Bundle Specification (`clm-migration-v1`)

This document defines the authenticated encrypted archive format used to migrate a single congregation from the WordPress plugin (`clm-overseer-suite`) to **Congregation Assistant Platform** without forcing paired mobile devices to reconnect from scratch.

## Goals & security invariants

1. **No raw credentials or WordPress passwords:** The bundle never carries WordPress password hashes, raw pairing codes, raw access/refresh tokens, request nonces, or unused pairing grants.
2. **Fresh data-encryption key per Space:** The destination Space generates its own fresh `CLM_DATA_KEY`. Any encrypted data fields exported from WordPress are decrypted at export time using the old site's `CLM_DATA_KEY` + `clm_overseer_suite_site_uuid`, wrapped inside the one-time transfer envelope below, and re-encrypted under the destination Space's own `CLM_DATA_KEY` during import.
3. **Zero re-pairing via `CLM_TOKEN_KEY` carryover:** Mobile token digests (`mobile.access`, `mobile.refresh`, `mobile.inbox-check`, `mobile.nonce`) depend solely on `CLM_TOKEN_KEY` (with the legacy `purpose + "\0" + rawSecret` separator). Copying the old site's `CLM_TOKEN_KEY` (bare or `hex:`/`base64:`-prefixed) into Space Variables lets imported `mobile_devices` rows keep authenticating seamlessly.
4. **Same hostname & zero redirects:** Point the congregation's custom domain at the new Space before cutover so existing Android apps keep talking to the same origin with no HTTP redirects. Because SpacePress reserves `/wp-json/*` for WordPress core REST (bypassing `functions/` Workers), Spacefast local `rewrites` drop query strings, and proxy rules allow only `GET`/`HEAD`, use a thin reverse-proxy/Cloudflare path rewrite (`/wp-json/clm-mobile/v1/*` → `/clm-mobile/v1/*`, preserving method, body, headers, and query string) in front of the custom domain — or re-pair once to `/clm-mobile/v1`.

## Outer encrypted envelope

A `.clm-migration.enc` file is a UTF-8 JSON object (maximum 5 MiB):

```json
{
  "format": "clm-migration-v1",
  "alg": "A256GCM",
  "kdf": "hkdf-sha256",
  "salt": "<base64url of 16 random bytes>",
  "iv": "<base64url of 12 random bytes>",
  "tag": "<base64url of 16-byte GCM auth tag>",
  "ct": "<base64url of AES-256-GCM ciphertext>"
}
```

- **Transfer key:** A random 32-byte one-time key encoded as 64 hex chars, 44 canonical base64 chars, or prefixed with `hex:` / `base64:`. Never store or reuse the transfer key after import.
- **Key derivation:** `HKDF-SHA256(ikm = transferKey, salt = decodedSalt, info = "clm-migration-v1:bundle", len = 32)`.
- **Authenticated encryption:** `AES-256-GCM` with `aad = "clm-migration-v1|A256GCM"` and 16-byte tag.

## Inner JSON payload (`MigrationBundleV1`)

```json
{
  "schemaVersion": 1,
  "exportedAt": "2026-12-25T12:00:00.000Z",
  "sourceSite": {
    "congregationName": "Central Congregation",
    "timezone": "Africa/Johannesburg",
    "midweekMeetingDay": "thursday",
    "weekendMeetingDay": "sunday",
    "publicTalkLabel": "Public talk",
    "privacyNoticeEnabled": false,
    "privacyNoticeRevision": 1,
    "privacyNoticeText": null,
    "privacyNoticeButtonLabel": "I have read and understand"
  },
  "participants": [
    {
      "participantUid": "p_12345678",
      "displayName": "Chris Coordinator",
      "groupLabel": "Group 1",
      "roleKind": "coordinator",
      "active": true,
      "privacyNoticeRevisionAck": 1
    }
  ],
  "meetingWeeks": [
    {
      "weekUid": "w_12345678",
      "weekDate": "JANUARY 4",
      "bibleReading": "Genesis 1-3",
      "meetingDate": "2027-01-07",
      "weekendDate": "2027-01-10",
      "scheduleMonth": "2027-01",
      "cancelled": false,
      "circuitVisit": false,
      "rescheduled": false,
      "archived": false,
      "rowVersion": "0123456789abcdef"
    }
  ],
  "meetingParts": [
    {
      "partUid": "pt_12345678",
      "weekUid": "w_12345678",
      "section": "treasures",
      "partNumber": 1,
      "title": "Opening Comments",
      "duration": 1,
      "partType": "openingComments",
      "requiresAssistant": false,
      "assignedParticipantUid": "p_12345678",
      "assistantParticipantUid": null
    }
  ],
  "mobileDevices": [
    {
      "deviceUid": "dev_12345678",
      "participantUid": "p_12345678",
      "mode": "admin",
      "platform": "android",
      "deviceName": "Pixel 8",
      "appVersion": "0.69.0",
      "publicKeySpkiB64": "<canonical base64 DER P-256 SPKI>",
      "scopes": ["schedule:read", "assignments:self"],
      "accessTokenHash": "<64 lowercase hex>",
      "accessExpiresAt": "2026-12-25 12:15:00",
      "refreshTokenHash": "<64 lowercase hex>",
      "refreshExpiresAt": "9999-12-31 23:59:59",
      "inboxVersionTokenHash": "<64 lowercase hex or null>",
      "lastSeenAt": "2026-12-25 11:58:00"
    }
  ],
  "deferredModules": [
    { "module": "web_push_subscriptions", "count": 42 },
    { "module": "field_service_reports", "count": 1200 }
  ]
}
```

### Validation & bounds

- `participants`: up to 2,000 rows, unique `participantUid` (`^[A-Za-z0-9_-]{8,64}$`).
- `meetingWeeks`: up to 500 rows, unique `weekUid`, valid ISO dates, `scheduleMonth` `YYYY-MM`.
- `meetingParts`: up to 5,000 rows, unique `partUid`, valid `weekUid` and participant references inside the same bundle.
- `mobileDevices`: up to 500 rows, unique `deviceUid`, canonical P-256 SPKI key (re-export verified), 64-hex `accessTokenHash`/`refreshTokenHash`, optional 64-hex `inboxVersionTokenHash`, non-empty `scopes` array.
- `deferredModules`: up to 50 entries; accepts either an array of `{ module, count }` or an object map `{ "<module>": <count> }` and normalizes to an array for dry-run reporting.

## Companion WordPress exporter contract (`wp clm export-migration`)

A future command in `clm-overseer-suite` should emit this exact envelope:

- Query active `participants`, `meeting_weeks`, `meeting_parts` + primary/assistant `assignments`, and non-revoked `mobile_devices` rows.
- Include counts of modules not yet active on the destination Space (such as `web_push_subscriptions`, `field_service_reports`, `public_talks`, `territories`, `meeting_attendance`, `emergency_records`) in `deferredModules`.
- Encrypt with a freshly generated 32-byte transfer key printed once to stdout/stderr (never persisted in WordPress options or database tables).
- Leave the original WordPress database untouched (read-only export).

## Bi-Directional Export (Spacefast -> WordPress / Spacefast)

Administrators can export a congregation back out from **`/workspace/export`** (`exportMigrationBundle` in `sp/workspace-actions.ts` / `buildMigrationBundleFromDb` in `sp/lib/migration-export.ts`).

- Uses the identical `clm-migration-v1` envelope (`HKDF-SHA256` with `info = "clm-migration-v1:bundle"` + `AES-256-GCM` with `aad = "clm-migration-v1|A256GCM"`).
- Exports `sourceSite`, `participants`, `meetingWeeks`, `meetingParts`, and active `mobileDevices` only.
- Never exports revoked devices, nonces, pairing grants, passwords, or raw access/refresh tokens.
- Records counts of extended modules (`field_service_reports`, `meeting_attendance`, `notices`, `special_events`, `public_talks`, `territories`, `field_service_arrangements`, `group_visits`, `web_push_subscriptions`) and key-bound encrypted modules (`shepherding_calls_encrypted`, `emergency_records_encrypted`) in `deferredModules`.
- Transfer keys are never stored on the server.

## Optional `extended` section (backwards-compatible)

Bundles may optionally include an `extended` object containing the 8 non-encrypted congregation modules. Existing WordPress or Spacefast `clm-migration-v1` bundles that omit `extended` remain 100% valid.

| Field | Table | Max rows | Natural key / UID |
| --- | --- | --- | --- |
| `fieldServiceReports` | `service_reports` | 5,000 | `reportKey` |
| `meetingAttendance` | `attendance_records` | 2,000 | `recordKey` |
| `notices` | `notices` | 500 | `noticeUid` |
| `specialEvents` | `special_events` | 500 | `eventUid` |
| `publicTalks` | `public_talks` | 500 | `talkUid` |
| `territories` | `territories` | 500 | `territoryUid` |
| `fieldServiceArrangements` | `field_service_arrangements` | 200 | `arrangementUid` |
| `groupVisits` | `group_visits` | 200 | `visitUid` |

- Participant foreign keys are serialized strictly as `participantUid` strings and validated against the bundle's `participants` list, then mapped back to local `participantId` values on import via `applyMigrationExtendedModules` in `sp/lib/migration-extended.ts`.
- Duplicate natural keys/UIDs within any array are rejected during validation.
- Encrypted or key-bound tables (`shepherding_calls`, `emergency_families`), `web_push_subscriptions`, revoked devices, raw tokens, and nonces are **never** included in `extended` and remain counted only in `deferredModules`.

## Deferred Modules Audit & Re-encryption Matrix

`buildMigrationBundleFromDb` in `sp/lib/migration-export.ts` records every non-core module with a non-zero row count inside `deferredModules` so legacy importers that ignore `bundle.extended` still receive a complete manifest. The table below audits every entry emitted in `deferredModules` alongside permanently excluded sensitive artifacts.

### 1. Already migrated in `extended` (8 non-encrypted modules)

These modules are actively serialized into `bundle.extended` by `serializeExtendedModulesFromRows` (`sp/lib/migration-extended.ts`) and idempotently imported by `applyMigrationExtendedModules`. Their counts remain mirrored in `deferredModules` strictly for backwards compatibility with older importers.

| `deferredModules` key | `bundle.extended` field | Table | Natural key / UID | Max rows | Status |
| --- | --- | --- | --- | --- | --- |
| `field_service_reports` | `fieldServiceReports` | `service_reports` | `reportKey` | 5,000 | Migrated in `extended` |
| `meeting_attendance` | `meetingAttendance` | `attendance_records` | `recordKey` | 2,000 | Migrated in `extended` |
| `notices` | `notices` | `notices` | `noticeUid` | 500 | Migrated in `extended` |
| `special_events` | `specialEvents` | `special_events` | `eventUid` | 500 | Migrated in `extended` |
| `public_talks` | `publicTalks` | `public_talks` | `talkUid` | 500 | Migrated in `extended` |
| `territories` | `territories` | `territories` | `territoryUid` | 500 | Migrated in `extended` |
| `field_service_arrangements` | `fieldServiceArrangements` | `field_service_arrangements` | `arrangementUid` | 200 | Migrated in `extended` |
| `group_visits` | `groupVisits` | `group_visits` | `visitUid` | 200 | Migrated in `extended` |

### 2. Re-encryption candidates (currently deferred)

These modules store envelope-encrypted PII/pastoral data bound to the originating site's `CLM_DATA_KEY` (and, on WordPress, `clm_overseer_suite_site_uuid`). Copying their raw ciphertext across origins would either fail decryption or encourage key reuse across Spaces.

| `deferredModules` key | Table | Sensitivity | Status |
| --- | --- | --- | --- |
| `shepherding_calls_encrypted` | `shepherding_calls` | Encrypted pastoral care notes | Deferred until strict envelope translation |
| `emergency_records_encrypted` | `emergency_families` | Encrypted emergency contact records | Deferred until strict envelope translation |

**Required re-encryption design before enabling:**

1. **Source decrypt (WP or Spacefast):** Decrypt each record in memory using the *source* site's `CLM_DATA_KEY` (and `clm_overseer_suite_site_uuid` on WordPress). Never export the source `CLM_DATA_KEY` or raw source ciphertext in the bundle.
2. **Transfer-bundle encrypt:** Serialize normalized plaintext records (with `participantUid` references, never numeric IDs) inside the one-time `clm-migration-v1` envelope (`HKDF-SHA256` with `info = "clm-migration-v1:bundle"` + `AES-256-GCM` with `aad = "clm-migration-v1|A256GCM"`).
3. **Destination re-encrypt (Spacefast `CLM_DATA_KEY`):** Validate bounds, schema, and `participantUid` references during dry-run; on apply, re-encrypt every record using the destination Space's fresh `CLM_DATA_KEY` before writing to the database.
4. **Why deferred today:** Both the WordPress exporter (`wp clm export-migration`) and the Spacefast importer/exporter must implement identical, strictly validated envelope translation schemas and round-trip tests before encrypted modules leave `deferredModules`.

### 3. Permanently excluded by security design

These items are **never** exported into `bundle.extended` or any future re-encryption envelope:

| Item / key | Reason for permanent exclusion |
| --- | --- |
| `web_push_subscriptions` (`push_subscriptions`) | Bound to origin-specific VAPID keys and browser push endpoints; counted in `deferredModules` for operator awareness only. Devices must re-subscribe on the destination Space. |
| Revoked `mobile_devices` rows | Excluded from `bundle.mobileDevices` during export (counted only in `counts.skippedRevokedDevices`). |
| Raw tokens, request nonces, and pairing grants | Only HMAC-SHA256 digests (`accessTokenHash`, `refreshTokenHash`, `inboxVersionTokenHash`) are carried for active devices; raw bearer tokens, `mobile.nonce` entries, and unused pairing codes are never exported. |
| WordPress password hashes & server secrets | Never read or placed in a migration bundle; administrators authenticate via the destination Space's own accounts. |

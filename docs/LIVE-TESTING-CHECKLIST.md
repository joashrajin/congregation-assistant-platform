# Live End-to-End Testing Checklist

Use generic test congregations (for example **Riverside** and **Lakeside**) and dedicated test accounts when verifying a freshly deployed Spacefast Space.

## 1. Security & Public Path Boundaries

1. Confirm unauthenticated `GET /` and `GET /workspace/` return `403` when gated by Spacefast path grants.
2. Confirm `GET /clm-mobile/v1/messages/version` returns `200` with a 32-character hex version token.
3. Confirm unsigned requests to protected routes return `401 clm_mobile_auth_failed`:
   - `/clm-mobile/v1/me`
   - `/clm-mobile/v1/assignments`
   - `/clm-mobile/v1/schedule`
   - `/clm-mobile/v1/messages`
   - `/clm-mobile/v1/special-events`
   - `/clm-mobile/v1/attendance`
   - `/clm-mobile/v1/attendance/service-year`
   - `/clm-mobile/v1/attendance/memorial`
   - `/clm-mobile/v1/reports`
   - `/clm-mobile/v1/field-service`
   - `/clm-mobile/v1/hall-duties`
   - `/clm-mobile/v1/hall-duties/fill`
   - `/clm-mobile/v1/maintenance`
   - `/clm-mobile/v1/maintenance/candidates`
   - `/clm-mobile/v1/push/status`

## 2. Physical Android Device Pairing

1. Open `/workspace/devices` on the Spacefast workspace.
2. Generate a one-time pairing code for a test publisher and a test Coordinator.
3. Scan the QR code from the Android app.
4. Verify `/me` returns the participant profile, `maintenance`, `canViewAttendance`, `canEditAttendance`, and `groupLeader` (when assigned as a participant-mode group overseer).
5. If a congregation privacy notice is enabled, verify protected endpoints return `403 clm_privacy_notice_required` until acknowledged via `/privacy-notice/acknowledgement`.
6. Submit a test field service report, enter a meeting attendance count, view a notice, and confirm changes appear in `/workspace/reports`, `/workspace/attendance`, and `/workspace/notices`.

## 3. WordPress <-> Spacefast Hall Bridge Verification

1. On the host site (WordPress or Spacefast), generate a one-time pairing payload in `/workspace/hall`.
2. On the partner Spacefast Space, paste the pairing payload and tap **Join shared hall**.
3. Tap **Sync now** and confirm cleaning duties and maintenance task cards pull cleanly without publisher PII.
4. Update one cleaning week or run **fill** via `/clm-mobile/v1/hall-duties/fill` and confirm the peer receives the push update.
5. Verify a partner peer receives `403 clm_bridge_forbidden` if attempting to overwrite host-owned duties or cards.

## 4. View-Only Hall Rota Link & Extended Migration

1. Open `/workspace/hall`, click **Create / rotate rota link**, copy the one-time key, and verify `POST /clm-mobile/v1/hall-rota` with `{ "key": "<key>" }` returns `200` with congregation names only and strict `no-store`/`noindex` headers.
2. Rotate the link and verify the old key returns `404`; turn it off and verify the current key returns `404`.
3. Open `/workspace/export`, generate an encrypted `clm-migration-v1` backup, and verify `/workspace/import` dry-run preview shows both core and `extended` module counts (with encrypted/key-bound tables listed strictly under `deferredModules`).

## 5. Push Notifications & Companion PWA (Optional)

1. Confirm `POST /clm-mobile/v1/push/subscribe` and `PUT /clm-mobile/v1/web-push/subscription` return `503` when `CLM_VAPID_PUBLIC_KEY` and `CLM_VAPID_PRIVATE_KEY` are unset.
2. After setting both VAPID environment variables, confirm `GET /clm-mobile/v1/push/status` and `GET /clm-mobile/v1/web-push/subscription` expose `vapidPublicKey` and `reportRemindersAvailable: true`, and test delivery via `POST /clm-mobile/v1/web-push/test`.
3. If you grant public access to `/app/**` in Spacefast, open `/app/client`, pair a test device, verify all 5 tabs load cleanly, submit a test field service report, toggle Web Push, and (as admin) post a test notice.
4. Confirm unsigned requests to Phase 2 admin/pairing routes (`/mobile/participants`, `/mobile/devices`, `/mobile/pairing-people`, `/mobile/pairing-targets`, `/mobile/pairings`, `/mobile/connect-links`, `/connect-links`) return `401`.

## Automated read-only smoke check

Run the zero-dependency Node 22 smoke harness to verify public boundary and fail-closed auth checks with safe `GET`-only requests (no mutations, no secrets logged, `redirect: "manual"`):

```bash
node scripts/smoke-live.mjs --base-url https://riverside.example.org
```

- Pass `--expect-private-root` when `/` is intentionally gated behind Spacefast path grants (`403`).
- `SMOKE_BASE_URL` can be set instead of `--base-url`.
- Plain `http://` is rejected unless `--allow-http-localhost` is passed with `localhost` or `127.0.0.1`.
- Exits `0` when all checks pass and `1` otherwise.


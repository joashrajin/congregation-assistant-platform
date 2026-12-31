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

## 4. Push Notifications (Optional)

1. Confirm `POST /clm-mobile/v1/push/subscribe` returns `503 clm_push_not_configured` when `CLM_VAPID_PUBLIC_KEY` and `CLM_VAPID_PRIVATE_KEY` are unset.
2. After setting both VAPID environment variables, confirm `GET /clm-mobile/v1/push/status` exposes `vapidPublicKey` and `reportRemindersAvailable: true`.

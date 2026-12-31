# Shared Kingdom Hall Bridge Specification (`clm-hall-bridge/v1`)

This document defines the signed, zero-PII server-to-server protocol that lets multiple congregations sharing one Kingdom Hall stay in sync across **WordPress** (`clm-overseer-suite`) and **Spacefast / SpacePress** (`congregation-assistant-platform`).

It covers:
- **Hall cleaning & gardening rotas** (`hall_duties`)
- **Maintenance Task Cards** (`maintenance_cards` and `maintenance_assignments`, aligned with `congregation-assistant` PR #749)

## 1. Topology & URL mounting

One congregation acts as the **Hall Host** (e.g. **Riverside** on WordPress, or whichever congregation coordinates the Operating Committee). Partner congregations sharing the same hall (e.g. **Lakeside South** on Spacefast, plus up to 3 others) link to the Host.

Because every peer stores the partner's base URL, the exact same protocol runs unchanged for every combination:
- **WordPress ↔ Spacefast** (e.g. Riverside WP ↔ Lakeside South Spacefast today)
- **Spacefast ↔ Spacefast** (after Riverside migrates to Spacefast)
- **WordPress ↔ WordPress** (self-hosted halls)

| Platform | Base path | Exposure |
| --- | --- | --- |
| **WordPress plugin** (`clm-overseer-suite`) | `https://<site>/wp-json/clm-hall-bridge/v1` | Standard WP REST namespace |
| **Spacefast / SpacePress** | `https://<site>/clm-hall-bridge/v1` | Dedicated `sp/app/clm-hall-bridge/v1/...` routes behind a path-scoped public grant (avoids Spacefast's `/wp-json/*` interception while keeping the rest of the Space private) |

## 2. Pairing, keys, and request signing

1. **One-time pairing handshake:**
   - The Hall Host's Coordinator generates a short-lived single-use pairing code (32 random bytes, base64url, expires after 15 minutes) containing `{ hostBaseUrl, hostPeerId, hallUid, token }`.
   - The Partner's Coordinator pastes it into their workspace. The Partner calls `POST <hostBaseUrl>/pair/complete` once with `{ token, partnerPeerId, partnerName, partnerBaseUrl }`.
   - Both sites receive and store a distinct **256-bit per-peer shared secret** (`bridgeSecret`), encrypted at rest with each site's `CLM_DATA_KEY`.
   - Either Coordinator can rotate the secret or call `POST /disconnect` at any time. Disconnecting revokes the secret immediately; historical local rows are kept.

2. **Canonical request signing (`CLM-HALL-BRIDGE-V1`):**
   Every call after pairing sends these headers:
   - `X-CLM-Bridge-Version: 1`
   - `X-CLM-Bridge-Peer: <senderPeerId>`
   - `X-CLM-Bridge-Timestamp: <unixSeconds>`
   - `X-CLM-Bridge-Nonce: <base64url 16+ random bytes>`
   - `X-CLM-Bridge-Signature: <hex HMAC-SHA256>`

   The canonical message string (LF-separated, UTF-8) is:
   ```text
   CLM-HALL-BRIDGE-V1
   <METHOD_UPPER>
   <PATH_AND_QUERY>
   <TIMESTAMP>
   <NONCE>
   <SHA256_HEX_OF_RAW_BODY>
   ```
   - `SHA256_HEX_OF_RAW_BODY` is the lowercase hex SHA-256 of the exact request body bytes (for `GET`/`DELETE` with empty body, the SHA-256 of `""`).
   - Receivers reject requests if timestamp skew exceeds `±300` seconds, if the nonce was already seen within the skew window, or if constant-time signature verification fails.
   - All rejections fail closed with `401 clm_bridge_auth_failed` (never leaking whether a peer ID exists).

## 3. Strict zero-PII boundary

Publisher names, group rosters, phone numbers, and helper requests **never** cross the bridge. Each site maps `peerId` to its own local `hallCongregations` integer ID (and its own congregation name to `null` / self).

| Resource | Sent across the bridge | Kept strictly local |
| --- | --- | --- |
| **Hall roster** | `hallUid`, `hallName`, `peers[]` (`peerId`, `name`, `role: "host" \| "partner"`) | Internal `hallCongregations` integer IDs, site credentials |
| **Cleaning rota** (`hall_duties`) | `weekStart`, `duty` (`cleaning` \| `gardening`), `holderPeerId`, `rowVersion`, `updatedAt` | `group_id`, group labels, publisher lists, cleaning coordinator flags |
| **Maintenance cards** (`maintenance_cards`) | `bridgeCardId`, `code` (`TIC-*`), `title`, `category`, `frequencyMonths`, `scheduledMonths`, `isHighRisk`, `defaultHolderPeerId`, `reminders`, `checklist` (sections/items/notes), `active`, `sortOrder`, `rowVersion`, `updatedAt` | `source_media_id` (original PDF binary), `created_by` WP user ID |
| **Maintenance assignments** (`maintenance_assignments`) | `bridgeAssignmentId`, `bridgeCardId`, `code`, `scheduledMonth`, `dueDate`, `holderPeerId`, `previousHolderPeerId`, `status`, `checklistState` (`itemId`, `status`, `updatedAt` **only**), `completedDate`, `durationMinutes`, `volunteerCount`, `repairNotes` (non-PII), `completedAt`, `recordedAt`, `rowVersion`, `updatedAt` | `main_assignee_id`, `mainAssigneeName`, `helper_ids_json`, `helpers[]`, `completed_by_participant_id`, `checklistState[].participantId`, `instructions_note`, and all `maintenance_helper_requests` |

> **Note on `repairNotes`:** UI forms on both platforms remind editors not to enter individual names, phone numbers, or addresses in maintenance repair notes, because those notes sync across the shared hall.

## 4. Linked cards & reassignment semantics

Shared task cards are linked across both congregations by stable **`bridgeCardId`** (and matched on initial link by standard `PMP-1` `code`, e.g. `TIC-EL-1`, so neither site duplicates standard cards). Every scheduled occurrence is linked by **`bridgeAssignmentId`**.

Because the congregations share the cards and may reassign ownership at any time:

1. **Card-level default reassignment (`defaultHolderPeerId`):**
   - Updating a card's default congregation (e.g. from `riverside` to `lakeside-south`) increments `rowVersion` on the Host and pushes the updated card to all partners.
   - The card stays visible in **both** congregations' Yearly Schedule and Task Card Library.
   - It automatically moves out of the old holder's monthly **Due** list / Inbox reminders and into the new holder's.
   - Existing open occurrences keep their own `holderPeerId` unless explicitly reassigned.

2. **Occurrence-level reassignment (`holderPeerId`):**
   - When the Host changes an open assignment's `holderPeerId` (e.g. `riverside` → `lakeside-south`), it sets `previousHolderPeerId`, increments `rowVersion`, and pushes the updated assignment to both congregations.
   - **Previous holder site:** marks its local team assignment as `reassigned` (or read-only archived), stops local Due/reminder notifications, preserves local audit history, and clears active team edit permissions without deleting the historical row.
   - **New holder site:** receives the occurrence in its active **Managed / Due** queue so its KHC or Coordinator can assign a local main assignee and helpers.
   - **Shared progress continuity:** stripped `checklistState` (`done` / `na` + `updatedAt`) travels with the occurrence so work already ticked isn't lost during a handover.

3. **Portal recording:**
   - When the assigned congregation completes the card (`status: "completed"` with `completedDate`, `durationMinutes`, `volunteerCount`, non-PII `repairNotes`), the completion syncs immediately to the Host.
   - The Host marks it **Recorded in portal** (`status: "recorded"`, `recordedAt`), which syncs back to the partner as read-only so both sites show the same closed state.

## 5. Endpoints

All endpoints below are relative to the peer's base path (`/wp-json/clm-hall-bridge/v1` or `/clm-hall-bridge/v1`).

| Method & path | Caller | Purpose |
| --- | --- | --- |
| `POST /pair/complete` | Partner → Host | Exchange single-use pairing code for peer IDs and shared `bridgeSecret` |
| `GET /snapshot[?from=&weeks=]` | Partner → Host | Full initial/manual pull: `hall`, `peers`, `hallDuties`, `maintenanceCards`, `maintenanceAssignments`, `watermark` |
| `GET /changes?since=<watermark>` | Partner → Host | Incremental pull of rows changed after `watermark` (used by 15–30 min cron) |
| `POST /sync/push` | Host → Partner or Partner → Host | Push signed batch of changed `hallDuties`, `maintenanceCards`, and/or `maintenanceAssignments` |
| `POST /maintenance/assignments/{bridgeAssignmentId}/checklist` | Holder → Host | Locked per-item checklist tick merge (`itemId`, `status`, `updatedAt`, `expectedVersion`) |
| `POST /maintenance/assignments/{bridgeAssignmentId}/complete` | Holder → Host | Submit completion (`completedDate`, `durationMinutes`, `volunteerCount`, `repairNotes`, `expectedVersion`) |
| `POST /disconnect` | Either peer | Revoke the peer link and stop sync immediately |

## 6. Sync cadence & conflict resolution

- **Push + Pull:** Every write enqueues an immediate signed push (`job()` on SpacePress, async action hook on WordPress) so changes appear within seconds. A `cron()` job runs `GET /changes?since=<watermark>` every 15–30 minutes so temporary outages self-heal automatically.
- **Optimistic locking:** Mutations include `expectedVersion`. If the receiver's `rowVersion` is newer, it responds with HTTP `409` and error code `bridge_version_conflict`, returning the authoritative `current` record so the sender can merge and retry safely.
- **Checklist merge:** `checklistState` updates merge **per `itemId`** under a row lock. For the same `itemId`, the newer ISO-8601 `updatedAt` wins (ties broken deterministically by `status` order: `done` > `na` > `""`).
- **Idempotency:** Repeating the same push payload with the same `rowVersion` returns `200 { applied: 0, skipped: n }` with no side effects.

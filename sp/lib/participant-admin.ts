import type { Db } from "spacepress/server";
import { runBridgeWriteWaves } from "./hall-bridge-client";
import { defaultPlanForParticipant, parseScopesJson } from "./mobile-auth";
import { parseStringListJson } from "./mobile-requests";
import { purgePushSubscriptions } from "./web-push-fanout";

const PURGE_PAGE_SIZE = 200;
const PURGE_WAVE_SIZE = 4;

/** Whether a device or pairing code may do more than a role allows. */
export function exceedsRolePlan(
  mode: string,
  scopesJson: string,
  clientType: "android" | "web",
  roleKind: string,
): boolean {
  const plan = defaultPlanForParticipant(roleKind, clientType);
  if (mode === "admin" && plan.mode !== "admin") return true;
  const scopes = parseScopesJson(scopesJson);
  for (let i = 0; i < scopes.length; i += 1) {
    const scope = scopes[i];
    if (scope && !plan.scopes.includes(scope)) return true;
  }
  return false;
}

/**
 * Revoke the unused pairing codes and connected devices of a person that may do
 * more than their next role allows. Codes go first, so none can be used to
 * connect another device while the devices are revoked.
 */
export async function revokeAccessBeyondRole(
  db: Db,
  participantId: number,
  nextRoleKind: string,
): Promise<number> {
  const nowIso = new Date().toISOString();

  const grants = await db.system.mobile_pairing_grants.list({
    where: { participantId },
    limit: 500,
  });
  for (let i = 0; i < grants.length; i += 1) {
    const grant = grants[i];
    if (!grant || grant.revokedAt || grant.consumedAt) continue;
    if (exceedsRolePlan(grant.mode, grant.scopesJson, grant.clientType, nextRoleKind)) {
      await db.system.mobile_pairing_grants.update(grant.id, { revokedAt: nowIso });
    }
  }

  let revokedDevices = 0;
  const devices = await db.system.mobile_devices.list({ where: { participantId }, limit: 500 });
  for (let i = 0; i < devices.length; i += 1) {
    const device = devices[i];
    if (!device || device.revokedAt) continue;
    if (exceedsRolePlan(device.mode, device.scopesJson, device.platform, nextRoleKind)) {
      await db.system.mobile_devices.update(device.id, { revokedAt: nowIso });
      await purgePushSubscriptions(db, { deviceUid: device.deviceUid });
      revokedDevices += 1;
    }
  }
  return revokedDevices;
}

async function isInEmergencyFamily(db: Db, participantUid: string): Promise<boolean> {
  let offset = 0;
  let more = true;
  while (more) {
    const families = await db.system.emergency_families.list({
      orderBy: { id: "asc" },
      limit: PURGE_PAGE_SIZE,
      offset,
      columns: { id: true, memberParticipantUidsJson: true },
    });
    for (let i = 0; i < families.length; i += 1) {
      const family = families[i];
      if (family && parseStringListJson(family.memberParticipantUidsJson).includes(participantUid)) {
        return true;
      }
    }
    offset += families.length;
    more = families.length === PURGE_PAGE_SIZE;
  }
  return false;
}

/**
 * The congregation records a person is still on. Each keeps them from being
 * deleted, because deleting would change or orphan the record.
 */
export async function listParticipantHistory(
  db: Db,
  participantId: number,
  participantUid: string,
): Promise<string[]> {
  const found: string[] = [];

  const [assigned, assisting, reports, chairman] = await Promise.all([
    db.system.meeting_parts.list({ where: { assignedParticipantId: participantId }, limit: 1 }),
    db.system.meeting_parts.list({ where: { assistantParticipantId: participantId }, limit: 1 }),
    db.system.service_reports.list({ where: { participantId }, limit: 1 }),
    db.system.public_talks.list({ where: { chairmanParticipantId: participantId }, limit: 1 }),
  ]);
  const [reader, host, awayTalks, conducting] = await Promise.all([
    db.system.public_talks.list({
      where: { watchtowerReaderParticipantId: participantId },
      limit: 1,
    }),
    db.system.public_talks.list({
      where: { hospitalityHostParticipantId: participantId },
      limit: 1,
    }),
    db.system.away_talks.list({ where: { speakerParticipantId: participantId }, limit: 1 }),
    db.system.field_service_dates.list({
      where: { conductorParticipantId: participantId },
      limit: 1,
    }),
  ]);
  const [visits, calls, territories, openRequests] = await Promise.all([
    db.system.group_visits.list({ where: { overseerParticipantId: participantId }, limit: 1 }),
    db.system.shepherding_calls.list({ where: { participantId }, limit: 1 }),
    db.system.territories.list({ where: { assigneeParticipantId: participantId }, limit: 1 }),
    db.system.emergency_deletion_requests.list({
      where: { requestedByParticipantId: participantId, status: "open" },
      limit: 1,
    }),
  ]);

  if (assigned.length > 0 || assisting.length > 0) found.push("meeting schedule parts");
  if (reports.length > 0) found.push("field service reports");
  if (chairman.length > 0 || reader.length > 0 || host.length > 0) found.push("public talks");
  if (awayTalks.length > 0) found.push("away talks");
  if (conducting.length > 0) found.push("field service meetings");
  if (visits.length > 0) found.push("group visits");
  if (calls.length > 0) found.push("shepherding calls");
  if (territories.length > 0) found.push("territories");
  if (await isInEmergencyFamily(db, participantUid)) found.push("emergency contacts");
  if (openRequests.length > 0) found.push("open emergency deletion requests");
  return found;
}

/**
 * Delete a person without history, with their devices and everything they
 * entered for themselves. The person is deleted last: if a step fails, they are
 * still listed and the deletion can be repeated.
 */
export async function purgeParticipant(
  db: Db,
  participantId: number,
  participantUid: string,
): Promise<void> {
  let more = true;

  // Push subscriptions reference the devices, so they have to go first.
  while (more) {
    const rows = await db.system.push_subscriptions.list({
      where: { participantId },
      limit: PURGE_PAGE_SIZE,
      columns: { id: true },
    });
    const tasks: (() => Promise<unknown>)[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row) tasks.push(async () => await db.system.push_subscriptions.purge(row.id));
    }
    await runBridgeWriteWaves(tasks, PURGE_WAVE_SIZE);
    more = rows.length === PURGE_PAGE_SIZE;
  }

  more = true;
  while (more) {
    const devices = await db.system.mobile_devices.list({
      where: { participantId },
      limit: PURGE_PAGE_SIZE,
      columns: { id: true, deviceUid: true },
    });
    for (let d = 0; d < devices.length; d += 1) {
      const device = devices[d];
      if (!device) continue;
      let moreNonces = true;
      while (moreNonces) {
        const nonces = await db.system.mobile_request_nonces.list({
          where: { deviceUid: device.deviceUid },
          limit: PURGE_PAGE_SIZE,
          columns: { id: true },
        });
        const tasks: (() => Promise<unknown>)[] = [];
        for (let i = 0; i < nonces.length; i += 1) {
          const nonce = nonces[i];
          if (nonce) tasks.push(async () => await db.system.mobile_request_nonces.purge(nonce.id));
        }
        await runBridgeWriteWaves(tasks, PURGE_WAVE_SIZE);
        moreNonces = nonces.length === PURGE_PAGE_SIZE;
      }
      await db.system.mobile_devices.purge(device.id);
    }
    more = devices.length === PURGE_PAGE_SIZE;
  }

  more = true;
  while (more) {
    const rows = await db.system.mobile_pairing_grants.list({
      where: { participantId },
      limit: PURGE_PAGE_SIZE,
      columns: { id: true },
    });
    const tasks: (() => Promise<unknown>)[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row) tasks.push(async () => await db.system.mobile_pairing_grants.purge(row.id));
    }
    await runBridgeWriteWaves(tasks, PURGE_WAVE_SIZE);
    more = rows.length === PURGE_PAGE_SIZE;
  }

  more = true;
  while (more) {
    const rows = await db.system.mobile_notifications.list({
      where: { participantId },
      limit: PURGE_PAGE_SIZE,
      columns: { id: true },
    });
    const tasks: (() => Promise<unknown>)[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row) tasks.push(async () => await db.system.mobile_notifications.purge(row.id));
    }
    await runBridgeWriteWaves(tasks, PURGE_WAVE_SIZE);
    more = rows.length === PURGE_PAGE_SIZE;
  }

  more = true;
  while (more) {
    const rows = await db.system.pioneer_hour_entries.list({
      where: { participantId },
      limit: PURGE_PAGE_SIZE,
      columns: { id: true },
    });
    const tasks: (() => Promise<unknown>)[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row) tasks.push(async () => await db.system.pioneer_hour_entries.purge(row.id));
    }
    await runBridgeWriteWaves(tasks, PURGE_WAVE_SIZE);
    more = rows.length === PURGE_PAGE_SIZE;
  }

  more = true;
  while (more) {
    const rows = await db.system.pioneer_hour_goals.list({
      where: { participantId },
      limit: PURGE_PAGE_SIZE,
      columns: { id: true },
    });
    const tasks: (() => Promise<unknown>)[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row) tasks.push(async () => await db.system.pioneer_hour_goals.purge(row.id));
    }
    await runBridgeWriteWaves(tasks, PURGE_WAVE_SIZE);
    more = rows.length === PURGE_PAGE_SIZE;
  }

  more = true;
  while (more) {
    const rows = await db.system.auxiliary_pioneer_applications.list({
      where: { participantId },
      limit: PURGE_PAGE_SIZE,
      columns: { id: true },
    });
    const tasks: (() => Promise<unknown>)[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row) tasks.push(async () => await db.system.auxiliary_pioneer_applications.purge(row.id));
    }
    await runBridgeWriteWaves(tasks, PURGE_WAVE_SIZE);
    more = rows.length === PURGE_PAGE_SIZE;
  }

  more = true;
  while (more) {
    const rows = await db.system.pioneer_profiles.list({
      where: { participantId },
      limit: PURGE_PAGE_SIZE,
      columns: { id: true },
    });
    const tasks: (() => Promise<unknown>)[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row) tasks.push(async () => await db.system.pioneer_profiles.purge(row.id));
    }
    await runBridgeWriteWaves(tasks, PURGE_WAVE_SIZE);
    more = rows.length === PURGE_PAGE_SIZE;
  }

  more = true;
  while (more) {
    const rows = await db.system.notice_proposals.list({
      where: { authorParticipantId: participantId },
      limit: PURGE_PAGE_SIZE,
      columns: { id: true },
    });
    const tasks: (() => Promise<unknown>)[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row) tasks.push(async () => await db.system.notice_proposals.purge(row.id));
    }
    await runBridgeWriteWaves(tasks, PURGE_WAVE_SIZE);
    more = rows.length === PURGE_PAGE_SIZE;
  }

  more = true;
  while (more) {
    const rows = await db.system.assignment_notices.list({
      where: { participantId },
      limit: PURGE_PAGE_SIZE,
      columns: { id: true },
    });
    const tasks: (() => Promise<unknown>)[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row) tasks.push(async () => await db.system.assignment_notices.purge(row.id));
    }
    await runBridgeWriteWaves(tasks, PURGE_WAVE_SIZE);
    more = rows.length === PURGE_PAGE_SIZE;
  }

  more = true;
  while (more) {
    const rows = await db.system.away_dates.list({
      where: { participantId },
      limit: PURGE_PAGE_SIZE,
      columns: { id: true },
    });
    const tasks: (() => Promise<unknown>)[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row) tasks.push(async () => await db.system.away_dates.purge(row.id));
    }
    await runBridgeWriteWaves(tasks, PURGE_WAVE_SIZE);
    more = rows.length === PURGE_PAGE_SIZE;
  }

  more = true;
  while (more) {
    const rows = await db.system.territory_requests.list({
      where: { participantId },
      limit: PURGE_PAGE_SIZE,
      columns: { id: true },
    });
    const tasks: (() => Promise<unknown>)[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row) tasks.push(async () => await db.system.territory_requests.purge(row.id));
    }
    await runBridgeWriteWaves(tasks, PURGE_WAVE_SIZE);
    more = rows.length === PURGE_PAGE_SIZE;
  }

  more = true;
  while (more) {
    const rows = await db.system.public_witnessing_bookings.list({
      where: { participantUid },
      limit: PURGE_PAGE_SIZE,
      columns: { id: true },
    });
    const tasks: (() => Promise<unknown>)[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row) tasks.push(async () => await db.system.public_witnessing_bookings.purge(row.id));
    }
    await runBridgeWriteWaves(tasks, PURGE_WAVE_SIZE);
    more = rows.length === PURGE_PAGE_SIZE;
  }

  more = true;
  while (more) {
    const rows = await db.system.emergency_deletion_requests.list({
      where: { requestedByParticipantId: participantId },
      limit: PURGE_PAGE_SIZE,
      columns: { id: true },
    });
    const tasks: (() => Promise<unknown>)[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row) tasks.push(async () => await db.system.emergency_deletion_requests.purge(row.id));
    }
    await runBridgeWriteWaves(tasks, PURGE_WAVE_SIZE);
    more = rows.length === PURGE_PAGE_SIZE;
  }

  // Reports they entered for others stay; only who sent them is cleared.
  more = true;
  while (more) {
    const rows = await db.system.service_reports.list({
      where: { submittedByParticipantId: participantId },
      limit: PURGE_PAGE_SIZE,
      columns: { id: true },
    });
    const tasks: (() => Promise<unknown>)[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row) {
        tasks.push(
          async () =>
            await db.system.service_reports.update(row.id, { submittedByParticipantId: null }),
        );
      }
    }
    await runBridgeWriteWaves(tasks, PURGE_WAVE_SIZE);
    more = rows.length === PURGE_PAGE_SIZE;
  }

  await db.system.participants.purge(participantId);
}

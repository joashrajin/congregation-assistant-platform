import type { Db, ReadOnlyDb } from "spacepress/server";
import { parseStringListJson } from "./mobile-requests";

export const WITNESSING_BOOKING_CHUNK_SIZE = 250;
export const MAX_WITNESSING_SHIFT_CAPACITY = 10;

export interface WitnessingShiftLike {
  id: number;
  shiftUid: string;
  capacity: number;
  bookedJson?: string | null;
  updatedAt?: string | null;
}

export interface WitnessingBookingLike {
  id: number;
  shiftUid: string;
  slotIndex: number;
  participantUid: string;
}

export function witnessingShiftKey(shiftUid: string): string {
  return `s:${shiftUid}`;
}

export function participantUidKey(participantUid: string): string {
  return `u:${participantUid}`;
}

export function isUniqueViolationError(err: unknown): boolean {
  if (typeof err === "object" && err !== null) {
    const candidate = err as { status?: unknown; code?: unknown };
    if (candidate.status === 409 && candidate.code === "unique_violation") {
      return true;
    }
  }
  return false;
}

export function mergeShiftBookedParticipants(
  bookingRows: ReadonlyArray<{ participantUid: string }>,
  legacyBookedJson?: string | null,
): string[] {
  const result: string[] = [];
  for (let i = 0; i < bookingRows.length; i += 1) {
    const row = bookingRows[i];
    if (!row || result.includes(row.participantUid)) continue;
    result.push(row.participantUid);
  }
  const legacy = parseStringListJson(legacyBookedJson);
  for (let i = 0; i < legacy.length; i += 1) {
    const uid = legacy[i];
    if (!uid || result.includes(uid)) continue;
    result.push(uid);
  }
  return result;
}

export async function loadWitnessingBookingsByShift(
  db: ReadOnlyDb,
  shiftUids: readonly string[],
): Promise<Record<string, string[]>> {
  const bookingsByShift: Record<string, string[]> = {};
  if (shiftUids.length === 0) {
    return bookingsByShift;
  }

  const uniqueShiftUids: string[] = [];
  const seenShiftKeys: Record<string, boolean> = {};
  for (let i = 0; i < shiftUids.length; i += 1) {
    const uid = shiftUids[i];
    if (!uid) continue;
    const key = witnessingShiftKey(uid);
    if (seenShiftKeys[key]) continue;
    seenShiftKeys[key] = true;
    uniqueShiftUids.push(uid);
  }

  if (uniqueShiftUids.length === 0) {
    return bookingsByShift;
  }

  for (let start = 0; start < uniqueShiftUids.length; start += WITNESSING_BOOKING_CHUNK_SIZE) {
    const chunk: string[] = [];
    const end =
      start + WITNESSING_BOOKING_CHUNK_SIZE < uniqueShiftUids.length
        ? start + WITNESSING_BOOKING_CHUNK_SIZE
        : uniqueShiftUids.length;
    for (let j = start; j < end; j += 1) {
      const uid = uniqueShiftUids[j];
      if (uid !== undefined) {
        chunk.push(uid);
      }
    }
    if (chunk.length === 0) continue;

    const rows = await db.system.public_witnessing_bookings.list({
      where: { shiftUid: { in: chunk } },
      columns: { shiftUid: true, participantUid: true },
      limit: chunk.length * MAX_WITNESSING_SHIFT_CAPACITY,
    });

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (!row) continue;
      const key = witnessingShiftKey(row.shiftUid);
      const existing = bookingsByShift[key];
      if (existing) {
        if (!existing.includes(row.participantUid)) {
          existing.push(row.participantUid);
        }
      } else {
        bookingsByShift[key] = [row.participantUid];
      }
    }
  }

  return bookingsByShift;
}

export function getMergedShiftBookedParticipants(
  bookingsByShift: Record<string, string[]>,
  shiftUid: string,
  legacyBookedJson?: string | null,
): string[] {
  const shiftBookingUids = bookingsByShift[witnessingShiftKey(shiftUid)] ?? [];
  const shiftBookingRows: Array<{ participantUid: string }> = [];
  for (let i = 0; i < shiftBookingUids.length; i += 1) {
    const uid = shiftBookingUids[i];
    if (uid) {
      shiftBookingRows.push({ participantUid: uid });
    }
  }
  return mergeShiftBookedParticipants(shiftBookingRows, legacyBookedJson);
}

export async function migrateLegacyShiftBookings(
  db: Db,
  shift: WitnessingShiftLike,
): Promise<void> {
  const legacy = parseStringListJson(shift.bookedJson);
  if (legacy.length === 0) {
    return;
  }

  const nowIso = new Date().toISOString();
  const bookedAt = shift.updatedAt && shift.updatedAt.trim() !== "" ? shift.updatedAt : nowIso;
  const maxSlots = Math.max(shift.capacity, legacy.length);
  const existing = await db.system.public_witnessing_bookings.list({
    where: { shiftUid: shift.shiftUid },
    limit: maxSlots + 20,
  });
  const takenSlots: number[] = [];
  const existingParticipants: string[] = [];
  for (let i = 0; i < existing.length; i += 1) {
    const row = existing[i];
    if (!row) continue;
    if (!takenSlots.includes(row.slotIndex)) takenSlots.push(row.slotIndex);
    if (!existingParticipants.includes(row.participantUid)) {
      existingParticipants.push(row.participantUid);
    }
  }

  for (let i = 0; i < legacy.length; i += 1) {
    const participantUid = legacy[i];
    if (!participantUid || existingParticipants.includes(participantUid)) {
      continue;
    }
    for (let slotIndex = 0; slotIndex < maxSlots; slotIndex += 1) {
      if (takenSlots.includes(slotIndex)) continue;
      try {
        await db.system.public_witnessing_bookings.create({
          shiftUid: shift.shiftUid,
          slotIndex,
          participantUid,
          bookedAt,
        });
        takenSlots.push(slotIndex);
        existingParticipants.push(participantUid);
        break;
      } catch (err) {
        if (!isUniqueViolationError(err)) {
          throw err;
        }
        const current = await db.system.public_witnessing_bookings.list({
          where: { shiftUid: shift.shiftUid },
          limit: maxSlots + 20,
        });
        let foundParticipant = false;
        for (let j = 0; j < current.length; j += 1) {
          const row = current[j];
          if (!row) continue;
          if (!takenSlots.includes(row.slotIndex)) takenSlots.push(row.slotIndex);
          if (!existingParticipants.includes(row.participantUid)) {
            existingParticipants.push(row.participantUid);
          }
          if (row.participantUid === participantUid) {
            foundParticipant = true;
          }
        }
        if (foundParticipant) {
          break;
        }
      }
    }
  }

  await db.system.public_witnessing_shifts.update(shift.id, {
    bookedJson: "[]",
    updatedAt: nowIso,
  });
}

import type { Db } from "spacepress/server";
import { parseStringListJson } from "./mobile-requests";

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

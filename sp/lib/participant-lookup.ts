import { indexById, type IdIndex, type IndexedParticipant } from "./collections";

export type ParticipantRecord = IndexedParticipant;
export type ParticipantIndex = IdIndex<ParticipantRecord>;

export function indexParticipantsById(
  participants: readonly ParticipantRecord[],
): ParticipantIndex {
  return indexById(participants) as ParticipantIndex;
}

export function lookupParticipantById(
  participantsById: ParticipantIndex,
  participantId: number,
): ParticipantRecord | null {
  return participantsById[String(participantId)] ?? null;
}

export function lookupParticipantDisplayName(
  participantsById: ParticipantIndex,
  participantId: number,
): string | null {
  const participant = participantsById[String(participantId)];
  return participant ? participant.displayName : null;
}

export function findParticipantById(
  participants: readonly ParticipantRecord[],
  participantId: number,
): ParticipantRecord | null {
  for (let i = 0; i < participants.length; i += 1) {
    const participant = participants[i];
    if (participant && participant.id === participantId) {
      return participant;
    }
  }
  return null;
}

export function findParticipantDisplayName(
  participants: readonly ParticipantRecord[],
  participantId: number,
): string | null {
  const participant = findParticipantById(participants, participantId);
  return participant ? participant.displayName : null;
}

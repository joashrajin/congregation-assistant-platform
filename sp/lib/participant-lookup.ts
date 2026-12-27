export interface ParticipantRecord {
  id: number;
  participantUid: string;
  displayName: string;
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

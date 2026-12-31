import { describe, expect, it } from "vitest";
import {
  findParticipantById,
  findParticipantDisplayName,
  indexParticipantsById,
  lookupParticipantById,
  lookupParticipantDisplayName,
} from "../sp/lib/participant-lookup";

describe("participant lookup helpers", () => {
  const participants = [
    { id: 1, participantUid: "p-1", displayName: "David Example" },
    { id: 2, participantUid: "p-2", displayName: "Sarah Example" },
    { id: 3, participantUid: "p-3", displayName: "Mark Example" },
  ];

  it("finds a matching participant row and display name by ID", () => {
    expect(findParticipantById(participants, 2)).toEqual({
      id: 2,
      participantUid: "p-2",
      displayName: "Sarah Example",
    });
    expect(findParticipantDisplayName(participants, 2)).toBe("Sarah Example");
  });

  it("returns null when the participant ID is missing", () => {
    expect(findParticipantById(participants, 99)).toBeNull();
    expect(findParticipantDisplayName(participants, 99)).toBeNull();
  });

  it("returns null safely for empty participant arrays", () => {
    expect(findParticipantById([], 1)).toBeNull();
    expect(findParticipantDisplayName([], 1)).toBeNull();
  });

  it("preserves first-match order when duplicate IDs appear", () => {
    const withDuplicates = [
      { id: 7, participantUid: "p-7-first", displayName: "First Match" },
      { id: 7, participantUid: "p-7-second", displayName: "Second Match" },
    ];

    expect(findParticipantById(withDuplicates, 7)).toEqual({
      id: 7,
      participantUid: "p-7-first",
      displayName: "First Match",
    });
    expect(findParticipantDisplayName(withDuplicates, 7)).toBe("First Match");
  });

  it("supports O(1) indexed participant lookups for matched, missing, and empty inputs", () => {
    const byId = indexParticipantsById(participants);
    expect(lookupParticipantById(byId, 2)).toEqual({
      id: 2,
      participantUid: "p-2",
      displayName: "Sarah Example",
    });
    expect(lookupParticipantDisplayName(byId, 2)).toBe("Sarah Example");
    expect(lookupParticipantById(byId, 99)).toBeNull();
    expect(lookupParticipantDisplayName(byId, 99)).toBeNull();

    const emptyIndex = indexParticipantsById([]);
    expect(lookupParticipantById(emptyIndex, 1)).toBeNull();
    expect(lookupParticipantDisplayName(emptyIndex, 1)).toBeNull();
  });
});

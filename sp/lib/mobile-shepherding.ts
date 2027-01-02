import type { Db } from "spacepress/server";
import {
  SHEPHERDING_NOTE_PURPOSE,
  decryptProtectedText,
  encryptProtectedText,
} from "./mobile-care-and-witnessing";
import { parseStringListJson } from "./mobile-requests";

export interface ShepherdingReader {
  mode: string;
  participantRoleKind: string;
  participantRowId: number;
  participantUid: string;
}

/**
 * Who a phone's shepherding answers may be about. The Coordinator sees every
 * call. Another elder never sees a call that visits him or his Emergency family.
 */
export interface ShepherdingView {
  seesAll: boolean;
  ownUids: string[];
}

export function isShepherdingCoordinator(mode: string, roleKind: string): boolean {
  return mode === "admin" && roleKind === "coordinator";
}

export async function loadShepherdingView(
  db: Db,
  reader: ShepherdingReader,
): Promise<ShepherdingView> {
  const ownUids: string[] = [reader.participantUid];
  if (isShepherdingCoordinator(reader.mode, reader.participantRoleKind)) {
    return { seesAll: true, ownUids };
  }
  const families = await db.system.emergency_families.list({
    limit: 2000,
    columns: { memberParticipantUidsJson: true },
  });
  for (let i = 0; i < families.length; i += 1) {
    const family = families[i];
    if (!family) continue;
    const members = parseStringListJson(family.memberParticipantUidsJson);
    if (!members.includes(reader.participantUid)) continue;
    for (let j = 0; j < members.length; j += 1) {
      const member = members[j];
      if (member && !ownUids.includes(member)) ownUids.push(member);
    }
  }
  return { seesAll: false, ownUids };
}

/**
 * Whether this phone may see a call that visits `visitedUid`. A call with no
 * visited person on record could be about the reader, so only the Coordinator
 * sees it.
 */
export function canSeeShepherdingCall(view: ShepherdingView, visitedUid: string): boolean {
  if (view.seesAll) return true;
  return visitedUid !== "" && !view.ownUids.includes(visitedUid);
}

export interface ShepherdingPerson {
  uid: string;
  displayName: string;
}

export type ShepherdingPeople = Record<string, ShepherdingPerson>;

/** Everyone a call can be about, by row id, including people who are no longer active. */
export async function loadShepherdingPeople(db: Db): Promise<ShepherdingPeople> {
  const rows = await db.system.participants.list({
    limit: 2000,
    columns: { id: true, participantUid: true, displayName: true },
  });
  const people: ShepherdingPeople = {};
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;
    people[String(row.id)] = { uid: row.participantUid, displayName: row.displayName };
  }
  return people;
}

export function findShepherdingPerson(
  people: ShepherdingPeople,
  participantId: number | null | undefined,
): ShepherdingPerson | null {
  if (participantId === null || participantId === undefined) return null;
  return people[String(participantId)] ?? null;
}

/** A text field of a call, trimmed and cut to `max`; undefined when it is empty or not text. */
export function optionalCallText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (text === "") return undefined;
  return text.slice(0, max);
}

export interface ShepherdingNotesInput {
  callUid: string;
  /** `notes` as the request sent it; undefined when it was left out. */
  sent: unknown;
  /** The stored ciphertext, or "" when there is none. */
  stored: string;
  previousUid: string;
  visitedUid: string;
}

export interface ShepherdingNotesPlan {
  /** Whether to write `encrypted`; false leaves what is stored. */
  write: boolean;
  /** What to store: "" clears the notes. */
  encrypted: string;
  plaintext: string;
  /** "" when the notes can be saved. */
  errorCode: string;
  errorStatus: number;
  errorMessage: string;
}

function refuseNotes(status: number, code: string, message: string): ShepherdingNotesPlan {
  return {
    write: false,
    encrypted: "",
    plaintext: "",
    errorCode: code,
    errorStatus: status,
    errorMessage: message,
  };
}

function acceptNotes(write: boolean, encrypted: string, plaintext: string): ShepherdingNotesPlan {
  return { write, encrypted, plaintext, errorCode: "", errorStatus: 200, errorMessage: "" };
}

/** What a saved call does with its notes: left out keeps them, empty text clears them. */
export function planShepherdingNotes(input: ShepherdingNotesInput): ShepherdingNotesPlan {
  const sent = input.sent;
  if (typeof sent === "string") {
    const plaintext = sent.trim().slice(0, 2000);
    if (plaintext === "") return acceptNotes(true, "", "");
    const enc = encryptProtectedText(SHEPHERDING_NOTE_PURPOSE, input.callUid, plaintext);
    if (!enc.ok) {
      return refuseNotes(
        503,
        "encryption_unavailable",
        "Encryption keys must be configured to store shepherding notes.",
      );
    }
    return acceptNotes(true, enc.ciphertext, plaintext);
  }
  if (sent !== undefined) {
    return refuseNotes(400, "invalid_request", "notes must be a string.");
  }
  if (input.stored === "") return acceptNotes(false, "", "");
  // The stored notes are about the person visited until now, who may see the call afterwards.
  if (input.previousUid !== "" && input.previousUid !== input.visitedUid) {
    return refuseNotes(
      409,
      "shepherding_notes_required",
      "Send the notes again, or empty notes, when the publisher to visit changes.",
    );
  }
  const stored = decryptProtectedText(SHEPHERDING_NOTE_PURPOSE, input.callUid, input.stored);
  if (!stored.ok) {
    return refuseNotes(
      503,
      "encryption_unavailable",
      "Encryption keys must be configured to read shepherding notes.",
    );
  }
  return acceptNotes(false, "", stored.plaintext);
}

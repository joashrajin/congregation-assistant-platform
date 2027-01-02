import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../lib/mobile-http";
import {
  SHEPHERDING_NOTE_PURPOSE,
  decryptProtectedText,
  encryptProtectedText,
  isElderAuthorized,
} from "../../../../lib/mobile-care-and-witnessing";
import { isValidIsoDate } from "../../../../lib/mobile-pioneers";
import {
  canSeeShepherdingCall,
  findShepherdingPerson,
  loadShepherdingPeople,
  loadShepherdingView,
  optionalCallText,
} from "../../../../lib/mobile-shepherding";
import { generateUid, isValidRequestId } from "../../../../lib/mobile-requests";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/shepherding-calls",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!isElderAuthorized(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Shepherding records are restricted to elders.");
  }

  const [rows, people, view] = await Promise.all([
    db.system.shepherding_calls.list({ limit: 200 }),
    loadShepherdingPeople(db),
    loadShepherdingView(db, device),
  ]);
  const calls: unknown[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;
    const visited = findShepherdingPerson(people, row.participantId);
    if (!canSeeShepherdingCall(view, visited ? visited.uid : "")) continue;
    const dec = decryptProtectedText(SHEPHERDING_NOTE_PURPOSE, row.callUid, row.notesEncrypted);
    if (!dec.ok) {
      return mobileError(
        503,
        "encryption_unavailable",
        "Encryption keys must be configured to read shepherding notes.",
      );
    }
    calls.push({
      id: row.callUid,
      householdParticipantId: visited ? visited.uid : null,
      householdName: visited ? visited.displayName : null,
      groupLabel: row.groupLabel ?? null,
      scheduledDate: row.scheduledDate,
      status: row.status,
      elderOneName: row.elderOneName ?? null,
      elderTwoName: row.elderTwoName ?? null,
      notes: dec.plaintext,
      skipReason: row.skipReason ?? null,
    });
  }

  return mobileJson(200, { contractVersion: 1, calls });
}

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "PUT",
    routePath: "/clm-mobile/v1/shepherding-calls",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!isElderAuthorized(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Shepherding records are restricted to elders.");
  }
  const body = parseJsonObject(request.body);
  if (!body) return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  const scheduledDate = typeof body.scheduledDate === "string" ? body.scheduledDate.trim() : "";
  if (!isValidIsoDate(scheduledDate)) {
    return mobileError(400, "invalid_request", "Valid scheduledDate (YYYY-MM-DD) is required.");
  }
  const rawId = typeof body.id === "string" ? body.id.trim() : "";
  const callUid = rawId !== "" && isValidRequestId(rawId) ? rawId : generateUid("shep");
  const statusRaw = typeof body.status === "string" ? body.status.trim() : "planned";
  const status: "planned" | "completed" | "skipped" =
    statusRaw === "completed" ? "completed" : statusRaw === "skipped" ? "skipped" : "planned";
  const groupLabel = optionalCallText(body.groupLabel, 60);
  const elderOneName = optionalCallText(body.elderOneName, 120);
  const elderTwoName = optionalCallText(body.elderTwoName, 120);
  const skipReason = optionalCallText(body.skipReason, 240);
  const visitedRaw = body.householdParticipantId;
  if (visitedRaw !== undefined && visitedRaw !== null && typeof visitedRaw !== "string") {
    return mobileError(400, "invalid_request", "householdParticipantId must be a publisher id.");
  }
  const requestedUid = typeof visitedRaw === "string" ? visitedRaw.trim() : "";
  // A change that leaves the notes out keeps them; empty notes clear them.
  const notesSent = body.notes !== undefined;
  if (notesSent && typeof body.notes !== "string") {
    return mobileError(400, "invalid_request", "notes must be a string.");
  }
  const notesRaw = typeof body.notes === "string" ? body.notes.trim().slice(0, 2000) : "";

  const [existing, people, view] = await Promise.all([
    db.system.shepherding_calls.list({ where: { callUid }, limit: 1 }),
    loadShepherdingPeople(db),
    loadShepherdingView(db, device),
  ]);
  const existingRow = existing[0];
  const storedPerson = existingRow
    ? findShepherdingPerson(people, existingRow.participantId)
    : null;
  if (existingRow && !canSeeShepherdingCall(view, storedPerson ? storedPerson.uid : "")) {
    return mobileError(
      409,
      "shepherding_own_call",
      "Only the Coordinator can change this shepherding call.",
    );
  }

  // Leaving the visited person out of a change keeps the one on record.
  let participantId: number | null = existingRow ? (existingRow.participantId ?? null) : null;
  if (requestedUid !== "") {
    const found = await db.system.participants.list({
      where: { participantUid: requestedUid },
      limit: 1,
      columns: { id: true },
    });
    const foundRow = found[0];
    if (!foundRow) {
      return mobileError(404, "household_not_found", "The publisher to visit was not found.");
    }
    participantId = foundRow.id;
  }
  const visited = findShepherdingPerson(people, participantId);
  if (!visited && !view.seesAll) {
    return mobileError(400, "household_required", "Choose the publisher to visit.");
  }
  if (!canSeeShepherdingCall(view, visited ? visited.uid : "")) {
    return mobileError(
      409,
      "shepherding_own_call",
      "Another elder must arrange a call that visits you or your family.",
    );
  }

  const storedNotes = existingRow ? (existingRow.notesEncrypted ?? "") : "";
  const previousUid = storedPerson ? storedPerson.uid : "";
  const visitedUid = visited ? visited.uid : "";
  // The stored notes are about the person visited until now, who may see the call afterwards.
  if (!notesSent && storedNotes !== "" && previousUid !== "" && previousUid !== visitedUid) {
    return mobileError(
      409,
      "shepherding_notes_required",
      "Send the notes again, or empty notes, when the publisher to visit changes.",
    );
  }
  const keptNotes = notesSent ? "" : storedNotes;
  const kept = decryptProtectedText(SHEPHERDING_NOTE_PURPOSE, callUid, keptNotes);
  if (!kept.ok) {
    return mobileError(
      503,
      "encryption_unavailable",
      "Encryption keys must be configured to read shepherding notes.",
    );
  }
  let notesEncrypted: string | undefined;
  if (notesRaw !== "") {
    const enc = encryptProtectedText(SHEPHERDING_NOTE_PURPOSE, callUid, notesRaw);
    if (!enc.ok) {
      return mobileError(
        503,
        "encryption_unavailable",
        "Encryption keys must be configured to store shepherding notes.",
      );
    }
    notesEncrypted = enc.ciphertext;
  } else if (notesSent) {
    notesEncrypted = "";
  }

  const nowIso = new Date().toISOString();
  if (existingRow) {
    await db.system.shepherding_calls.update(existingRow.id, {
      participantId,
      groupLabel,
      scheduledDate,
      status,
      elderOneName,
      elderTwoName,
      notesEncrypted,
      skipReason,
      updatedAt: nowIso,
    });
  } else {
    await db.system.shepherding_calls.create({
      callUid,
      participantId,
      groupLabel,
      scheduledDate,
      status,
      elderOneName,
      elderTwoName,
      notesEncrypted,
      skipReason,
      updatedAt: nowIso,
    });
  }

  return mobileJson(200, {
    id: callUid,
    householdParticipantId: visited ? visited.uid : null,
    householdName: visited ? visited.displayName : null,
    groupLabel: groupLabel ?? null,
    scheduledDate,
    status,
    elderOneName: elderOneName ?? null,
    elderTwoName: elderTwoName ?? null,
    notes: notesSent ? notesRaw : kept.plaintext,
    skipReason: skipReason ?? null,
  });
}

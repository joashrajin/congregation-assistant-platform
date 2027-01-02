import { AppShell } from "../../../components/AppShell";
import { useFormState, type PageProps } from "spacepress/app";
import { WorkspaceSubnav } from "../../../components/WorkspaceSubnav";
import {
  createShepherdingCall,
  deleteShepherdingCall,
  resolveEmergencyDeletionRequest,
  setShepherdingCallPerson,
} from "../../../care-actions";
import { readValidConfiguredKeys } from "../../../lib/crypto";
import {
  SHEPHERDING_NOTE_PURPOSE,
  decryptProtectedText,
} from "../../../lib/mobile-care-and-witnessing";
import { parseStringListJson } from "../../../lib/mobile-requests";
import {
  indexParticipantsById,
  lookupParticipantDisplayName,
} from "../../../lib/participant-lookup";

export const access = "admin";

export const metadata = {
  title: "Care & Emergency",
  description: "Manage encrypted shepherding calls and emergency contact deletion requests.",
  robots: { index: false, follow: false },
};

function formatElders(one: string | null | undefined, two: string | null | undefined): string {
  const a = one ? one.trim() : "";
  const b = two ? two.trim() : "";
  if (a !== "" && b !== "") return `${a} & ${b}`;
  if (a !== "") return a;
  return b;
}

export default async function WorkspaceCarePage({ db, user }: PageProps) {
  const createCallState = useFormState(createShepherdingCall);
  const deleteCallState = useFormState(deleteShepherdingCall);
  const setPersonState = useFormState(setShepherdingCallPerson);
  const resolveState = useFormState(resolveEmergencyDeletionRequest);

  const keys = readValidConfiguredKeys();
  const encryptionReady = keys !== null;

  const [calls, families, deletionRequests, participants] = await Promise.all([
    db.system.shepherding_calls.list({
      orderBy: { scheduledDate: "desc" },
      limit: 120,
    }),
    db.system.emergency_families.list({
      limit: 200,
      columns: {
        familyUid: true,
        groupLabel: true,
        householdName: true,
        memberParticipantUidsJson: true,
        recordUpdatedAt: true,
      },
    }),
    db.system.emergency_deletion_requests.list({ limit: 100 }),
    db.system.participants.list({
      orderBy: { displayName: "asc" },
      limit: 2000,
      columns: { id: true, participantUid: true, displayName: true, active: true },
    }),
  ]);
  // Also those too old for the list below: elders' phones leave them out until this is filled in.
  const callsWithoutPerson = await db.system.shepherding_calls.list({
    where: { participantId: { isNull: true } },
    orderBy: { scheduledDate: "desc" },
    limit: 500,
    columns: { callUid: true, scheduledDate: true, groupLabel: true },
  });
  const participantsById = indexParticipantsById(participants);
  const activePeople = participants.filter((p) => p.active);

  const callChoices: { callUid: string; label: string }[] = [];
  for (let i = 0; i < callsWithoutPerson.length; i += 1) {
    const c = callsWithoutPerson[i];
    if (!c) continue;
    const group = c.groupLabel ? ` · ${c.groupLabel}` : "";
    callChoices.push({
      callUid: c.callUid,
      label: `${c.scheduledDate}${group} · nobody recorded`,
    });
  }
  for (let i = 0; i < calls.length; i += 1) {
    const c = calls[i];
    if (!c) continue;
    const visitedId = c.participantId;
    if (typeof visitedId !== "number") continue;
    const name = lookupParticipantDisplayName(participantsById, visitedId) ?? "unknown";
    const group = c.groupLabel ? ` · ${c.groupLabel}` : "";
    callChoices.push({
      callUid: c.callUid,
      label: `${c.scheduledDate}${group} · visit to ${name}`,
    });
  }

  const openRequests = deletionRequests.filter((r) => r.status === "open");
  const resolvedRequests = deletionRequests.filter((r) => r.status !== "open");
  const errorMessage =
    createCallState.error?.message ??
    deleteCallState.error?.message ??
    setPersonState.error?.message ??
    resolveState.error?.message ??
    "";

  return (
    <AppShell currentPath="/workspace/care" user={user}>
      <h1>Care &amp; Emergency</h1>
      <p className="lead">
        Shepherding notes and emergency contact records are envelope-encrypted at rest with{" "}
        <code>CLM_DATA_KEY</code>. Neither notes nor household details are written to audit logs.
      </p>

      <WorkspaceSubnav active="care" />

      {!encryptionReady && (
        <div className="notice notice-error" role="alert">
          <p>
            <strong>Encryption unavailable (fail closed):</strong> <code>CLM_DATA_KEY</code> is not
            configured or invalid. Encrypted shepherding notes cannot be decrypted or saved until
            valid keys are set.
          </p>
        </div>
      )}

      {errorMessage !== "" && (
        <div className="notice notice-error" role="alert">
          <p>{errorMessage}</p>
        </div>
      )}

      {createCallState.result && (
        <div className="notice notice-ok" role="status">
          <p>Shepherding call entry saved.</p>
        </div>
      )}
      {setPersonState.result && (
        <div className="notice notice-ok" role="status">
          <p>Visited person saved.</p>
        </div>
      )}
      {deleteCallState.result && (
        <div className="notice notice-ok" role="status">
          <p>Shepherding call entry deleted.</p>
        </div>
      )}
      {resolveState.result && (
        <div className="notice notice-ok" role="status">
          <p>Emergency deletion request updated.</p>
        </div>
      )}

      <section className="section">
        <h2>Add shepherding call</h2>
        <form className="card" action={createShepherdingCall}>
          <div className="field">
            <label htmlFor="callPerson">Person to visit</label>
            <select id="callPerson" name="participantUid" required defaultValue="">
              <option value="" disabled>
                Choose publisher&hellip;
              </option>
              {activePeople.map((p) => (
                <option key={p.participantUid} value={p.participantUid}>
                  {p.displayName}
                </option>
              ))}
            </select>
            <p className="eyebrow-note">
              In the app, elders do not see calls on themselves, or on family in the same
              Emergency household. The Coordinator sees every call.
            </p>
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="callDate">Scheduled date</label>
              <input id="callDate" name="scheduledDate" type="date" required />
            </div>
            <div className="field">
              <label htmlFor="callStatus">Status</label>
              <select id="callStatus" name="status" defaultValue="planned">
                <option value="planned">Planned</option>
                <option value="completed">Completed</option>
                <option value="skipped">Skipped</option>
              </select>
            </div>
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="callGroup">Group label (optional)</label>
              <input id="callGroup" name="groupLabel" type="text" maxLength={60} />
            </div>
            <div className="field">
              <label htmlFor="callSkipReason">Skip reason (optional)</label>
              <input id="callSkipReason" name="skipReason" type="text" maxLength={240} />
            </div>
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="elderOne">Elder 1 (optional)</label>
              <input id="elderOne" name="elderOneName" type="text" maxLength={120} />
            </div>
            <div className="field">
              <label htmlFor="elderTwo">Elder 2 (optional)</label>
              <input id="elderTwo" name="elderTwoName" type="text" maxLength={120} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="callNotes">
              Confidential notes (encrypted; requires valid CLM_DATA_KEY)
            </label>
            <textarea id="callNotes" name="notes" rows={3} maxLength={2000} />
          </div>
          <button type="submit" className="btn">
            Save call entry
          </button>
        </form>
      </section>

      {callChoices.length > 0 ? (
        <section className="section">
          <h2>Person visited ({callsWithoutPerson.length} not recorded)</h2>
          <form className="card" action={setShepherdingCallPerson}>
            <p className="eyebrow-note">
              Record who a call visits, or correct it. Until this is recorded, only the Coordinator
              sees the call in the app. After a correction, the person recorded before may see the
              call and its notes, if they are an elder.
            </p>
            <div className="field-grid">
              <div className="field">
                <label htmlFor="personCall">Call</label>
                <select id="personCall" name="callUid" required defaultValue="">
                  <option value="" disabled>
                    Choose call&hellip;
                  </option>
                  {callChoices.map((choice) => (
                    <option key={choice.callUid} value={choice.callUid}>
                      {choice.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="personVisited">Person visited</label>
                <select id="personVisited" name="participantUid" required defaultValue="">
                  <option value="" disabled>
                    Choose publisher&hellip;
                  </option>
                  {activePeople.map((p) => (
                    <option key={p.participantUid} value={p.participantUid}>
                      {p.displayName}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <button type="submit" className="button button-full">
              Save person
            </button>
          </form>
        </section>
      ) : null}

      <section className="section">
        <h2>Shepherding calls ({calls.length})</h2>
        {calls.length === 0 ? (
          <p className="eyebrow-note">No shepherding call entries recorded yet.</p>
        ) : (
          <div className="card-stack">
            {calls.map((call) => {
              const hasCiphertext =
                typeof call.notesEncrypted === "string" && call.notesEncrypted.trim() !== "";
              const eldersLabel = formatElders(call.elderOneName, call.elderTwoName);
              const visitedName =
                typeof call.participantId === "number"
                  ? lookupParticipantDisplayName(participantsById, call.participantId)
                  : null;
              let notesDisplay = "";
              let notesLocked = false;
              if (hasCiphertext) {
                if (!encryptionReady) {
                  notesLocked = true;
                } else {
                  const dec = decryptProtectedText(
                    SHEPHERDING_NOTE_PURPOSE,
                    call.callUid,
                    call.notesEncrypted,
                  );
                  if (dec.ok && typeof dec.plaintext === "string") {
                    notesDisplay = dec.plaintext;
                  } else {
                    notesLocked = true;
                  }
                }
              }

              return (
                <div key={call.callUid} className="card">
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      gap: "0.75rem",
                      flexWrap: "wrap",
                    }}
                  >
                    <div>
                      <strong>{call.scheduledDate}</strong>{" "}
                      <span className="status-pill">{call.status}</span>
                      {call.groupLabel && (
                        <span className="eyebrow-note" style={{ marginLeft: "0.5rem" }}>
                          {call.groupLabel}
                        </span>
                      )}
                      {visitedName !== null && <p>Visit to {visitedName}</p>}
                      {eldersLabel !== "" && <p className="eyebrow-note">{eldersLabel}</p>}
                    </div>
                    <form action={deleteShepherdingCall}>
                      <input type="hidden" name="callUid" value={call.callUid} />
                      <button type="submit" className="btn btn-secondary">
                        Delete
                      </button>
                    </form>
                  </div>
                  {visitedName === null && (
                    <p className="eyebrow-note" style={{ marginTop: "0.35rem" }}>
                      Nobody on record as visited. Only the Coordinator sees this call in the app.
                    </p>
                  )}
                  {call.skipReason && (
                    <p className="eyebrow-note" style={{ marginTop: "0.35rem" }}>
                      Skip reason: {call.skipReason}
                    </p>
                  )}
                  {notesLocked && (
                    <p className="eyebrow-note" style={{ marginTop: "0.5rem" }}>
                      Encrypted note locked — valid <code>CLM_DATA_KEY</code> required to view.
                    </p>
                  )}
                  {!notesLocked && notesDisplay !== "" && (
                    <p style={{ marginTop: "0.5rem", whiteSpace: "pre-wrap" }}>{notesDisplay}</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="section">
        <h2>Emergency deletion requests ({openRequests.length} open)</h2>
        {openRequests.length === 0 ? (
          <p className="eyebrow-note">No open emergency deletion requests.</p>
        ) : (
          <div className="card-stack">
            {openRequests.map((req) => (
              <div key={req.requestUid} className="card">
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    gap: "0.75rem",
                    flexWrap: "wrap",
                  }}
                >
                  <div>
                    <strong>Request {req.requestUid}</strong>{" "}
                    <span className="status-pill">open</span>
                    <p className="eyebrow-note">
                      Requested by {req.requestedByName} · Family ID {req.familyUid}
                    </p>
                    {req.reason !== "" && <p style={{ marginTop: "0.35rem" }}>{req.reason}</p>}
                  </div>
                  <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                    <form action={resolveEmergencyDeletionRequest}>
                      <input type="hidden" name="requestUid" value={req.requestUid} />
                      <input type="hidden" name="decision" value="approve" />
                      <button type="submit" className="btn">
                        Approve &amp; purge
                      </button>
                    </form>
                    <form action={resolveEmergencyDeletionRequest}>
                      <input type="hidden" name="requestUid" value={req.requestUid} />
                      <input type="hidden" name="decision" value="decline" />
                      <button type="submit" className="btn btn-secondary">
                        Decline (keep)
                      </button>
                    </form>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {resolvedRequests.length > 0 && (
          <p className="eyebrow-note" style={{ marginTop: "0.75rem" }}>
            {resolvedRequests.length} resolved deletion request(s) on file.
          </p>
        )}
      </section>

      <section className="section">
        <h2>Emergency households ({families.length})</h2>
        {families.length === 0 ? (
          <p className="eyebrow-note">No emergency households stored.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Household</th>
                  <th>Group</th>
                  <th>Members</th>
                  <th>Encrypted record</th>
                </tr>
              </thead>
              <tbody>
                {families.map((fam) => {
                  const memberCount = parseStringListJson(fam.memberParticipantUidsJson).length;
                  const recordUpdatedAt = fam.recordUpdatedAt;
                  const hasRecord =
                    typeof recordUpdatedAt === "string" && recordUpdatedAt.trim() !== "";
                  let recordStatus = "None";
                  if (hasRecord) {
                    recordStatus = encryptionReady
                      ? "Stored (encrypted)"
                      : "Stored (key unavailable)";
                  }
                  return (
                    <tr key={fam.familyUid}>
                      <td>{fam.householdName}</td>
                      <td>{fam.groupLabel}</td>
                      <td>{memberCount}</td>
                      <td>{recordStatus}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </AppShell>
  );
}

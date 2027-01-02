import { ActionButton } from "../../../components/ActionButton";
import { AppShell } from "../../../components/AppShell";
import { useFormState, type PageProps } from "spacepress/app";
import { WorkspaceSubnav } from "../../../components/WorkspaceSubnav";
import {
  cancelWitnessingBooking,
  createWitnessingShift,
  deleteWitnessingShift,
} from "../../../care-actions";
import {
  getMergedShiftBookedParticipants,
  loadWitnessingBookingsByShift,
  participantUidKey,
} from "../../../lib/witnessing-bookings";

export const access = "admin";

export const metadata = {
  title: "Public Witnessing",
  description: "Manage upcoming public witnessing shifts and publisher bookings.",
  robots: { index: false, follow: false },
};

export default async function WorkspaceWitnessingPage({ db, user }: PageProps) {
  const createState = useFormState(createWitnessingShift);
  const deleteState = useFormState(deleteWitnessingShift);
  const cancelState = useFormState(cancelWitnessingBooking);

  const activeShifts = await db.system.public_witnessing_shifts.list({
    where: { active: true },
    orderBy: { shiftDate: "asc" },
    limit: 150,
  });

  const activeShiftUids: string[] = [];
  for (let i = 0; i < activeShifts.length; i += 1) {
    const shift = activeShifts[i];
    if (shift) {
      activeShiftUids.push(shift.shiftUid);
    }
  }

  let bookingsByShift: Record<string, string[]> = {};
  let participants: Array<{ participantUid: string; displayName: string }> = [];
  if (activeShiftUids.length > 0) {
    const [loadedBookingsByShift, loadedParticipants] = await Promise.all([
      loadWitnessingBookingsByShift(db, activeShiftUids),
      db.system.participants.list({
        columns: { participantUid: true, displayName: true },
        limit: 500,
      }),
    ]);
    bookingsByShift = loadedBookingsByShift;
    participants = loadedParticipants;
  }

  const participantNamesByUid: Record<string, string> = {};
  for (let i = 0; i < participants.length; i += 1) {
    const p = participants[i];
    if (p) {
      participantNamesByUid[participantUidKey(p.participantUid)] = p.displayName;
    }
  }

  const errorMessage =
    createState.error?.message ?? deleteState.error?.message ?? cancelState.error?.message ?? "";

  return (
    <AppShell currentPath="/workspace/witnessing" user={user}>
      <h1>Public Witnessing</h1>
      <p className="lead">
        Add upcoming cart or public witnessing shifts, review bookings, and cancel slots when plans
        change.
      </p>

      <WorkspaceSubnav active="witnessing" />

      {errorMessage !== "" && (
        <div className="notice notice-error" role="alert">
          <p>{errorMessage}</p>
        </div>
      )}

      {createState.result && (
        <div className="notice notice-ok" role="status">
          <p>Witnessing shift added.</p>
        </div>
      )}
      {deleteState.result && (
        <div className="notice notice-ok" role="status">
          <p>Witnessing shift deleted.</p>
        </div>
      )}
      {cancelState.result && (
        <div className="notice notice-ok" role="status">
          <p>Booking cancelled.</p>
        </div>
      )}

      <section className="section">
        <h2>Add a shift</h2>
        <form className="card" action={createWitnessingShift}>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="shiftDate">Date</label>
              <input id="shiftDate" name="shiftDate" type="date" required />
            </div>
            <div className="field">
              <label htmlFor="shiftCapacity">Capacity</label>
              <input
                id="shiftCapacity"
                name="capacity"
                type="number"
                min={1}
                max={10}
                defaultValue={2}
              />
            </div>
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="shiftStartTime">Start time</label>
              <input id="shiftStartTime" name="startTime" type="time" required defaultValue="09:00" />
            </div>
            <div className="field">
              <label htmlFor="shiftEndTime">End time</label>
              <input id="shiftEndTime" name="endTime" type="time" required defaultValue="11:00" />
            </div>
          </div>
          <div className="field">
            <label htmlFor="shiftLocation">Location</label>
            <input
              id="shiftLocation"
              name="locationLabel"
              type="text"
              required
              maxLength={160}
              placeholder="e.g. Main Square"
            />
          </div>
          <button type="submit" className="btn">
            Add shift
          </button>
        </form>
      </section>

      <section className="section">
        <h2>Upcoming shifts ({activeShifts.length})</h2>
        {activeShifts.length === 0 ? (
          <p className="eyebrow-note">No public witnessing shifts scheduled yet.</p>
        ) : (
          <div className="card-stack">
            {activeShifts.map((shift) => {
              const booked = getMergedShiftBookedParticipants(
                bookingsByShift,
                shift.shiftUid,
                shift.bookedJson,
              );
              const isFull = booked.length >= shift.capacity;
              return (
                <div key={shift.shiftUid} className="card">
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      gap: "0.75rem",
                      flexWrap: "wrap",
                    }}
                  >
                    <div>
                      <strong>{shift.locationLabel}</strong>{" "}
                      <span className={isFull ? "status-pill status-ok" : "status-pill"}>
                        {booked.length}/{shift.capacity} booked
                      </span>
                      <p className="eyebrow-note">
                        {shift.shiftDate} · {shift.startTime}–{shift.endTime}
                      </p>
                    </div>
                    <form action={deleteWitnessingShift}>
                      <input type="hidden" name="shiftUid" value={shift.shiftUid} />
                      <ActionButton
                        label="Delete shift"
                        srContext={`${shift.locationLabel} ${shift.shiftDate} ${shift.startTime}`}
                        className="btn btn-secondary"
                      />
                    </form>
                  </div>

                  {booked.length > 0 && (
                    <div style={{ marginTop: "0.75rem" }}>
                      {booked.map((participantUid) => {
                        const label =
                          participantNamesByUid[participantUidKey(participantUid)] ??
                          participantUid;
                        return (
                          <div
                            key={`${shift.shiftUid}-${participantUid}`}
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: "0.5rem",
                              padding: "0.35rem 0",
                            }}
                          >
                            <span>{label}</span>
                            <form action={cancelWitnessingBooking}>
                              <input type="hidden" name="shiftUid" value={shift.shiftUid} />
                              <input
                                type="hidden"
                                name="participantUid"
                                value={participantUid}
                              />
                              <ActionButton
                                label="Cancel booking"
                                srContext={`for ${label} at ${shift.locationLabel} ${shift.shiftDate} ${shift.startTime}`}
                                className="btn btn-secondary"
                              />
                            </form>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </AppShell>
  );
}

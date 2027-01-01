import { useFormState, type PageProps } from "spacepress/app";
import { WorkspaceSubnav } from "../../../components/WorkspaceSubnav";
import {
  createWorkspaceFieldServiceArrangement,
  createWorkspaceGroupVisit,
  deleteWorkspaceFieldServiceArrangement,
  deleteWorkspaceGroupVisit,
} from "../../../ministry-actions";

export const access = "admin";

export const metadata = {
  title: "Field Service & Group Visits",
  description: "Manage recurring field service arrangements, dated overrides, and group visits.",
  robots: { index: false, follow: false },
};

function weekdayLabel(weekday: number): string {
  if (weekday === 0) return "Sunday";
  if (weekday === 1) return "Monday";
  if (weekday === 2) return "Tuesday";
  if (weekday === 3) return "Wednesday";
  if (weekday === 4) return "Thursday";
  if (weekday === 5) return "Friday";
  return "Saturday";
}

export default async function WorkspaceFieldServicePage({ db }: PageProps) {
  const createArrState = useFormState(createWorkspaceFieldServiceArrangement);
  const deleteArrState = useFormState(deleteWorkspaceFieldServiceArrangement);
  const createVisitState = useFormState(createWorkspaceGroupVisit);
  const deleteVisitState = useFormState(deleteWorkspaceGroupVisit);

  const arrangements = await db.system.field_service_arrangements.list({
    orderBy: { weekday: "asc" },
    limit: 80,
  });
  const dates = await db.system.field_service_dates.list({
    orderBy: { meetingDate: "asc" },
    limit: 60,
  });
  const visits = await db.system.group_visits.list({ orderBy: { visitDate: "asc" }, limit: 60 });

  const errorMessage =
    createArrState.error?.message ??
    deleteArrState.error?.message ??
    createVisitState.error?.message ??
    deleteVisitState.error?.message;

  return (
    <>
      <h1>Field Service &amp; Group Visits</h1>
      <p className="lead">
        Maintain recurring meetings for field service, review upcoming date overrides, and schedule
        group overseer visits.
      </p>

      <WorkspaceSubnav active="field-service" />

      {errorMessage && (
        <div className="notice notice-error" role="alert">
          <p>{errorMessage}</p>
        </div>
      )}

      {createArrState.result && (
        <div className="notice notice-ok" role="status">
          <p>Field service arrangement added.</p>
        </div>
      )}
      {createVisitState.result && (
        <div className="notice notice-ok" role="status">
          <p>Group visit saved.</p>
        </div>
      )}

      <section className="section">
        <h2>Add field service arrangement</h2>
        <form className="card" action={createWorkspaceFieldServiceArrangement}>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="fsaGroup">Group label</label>
              <input
                id="fsaGroup"
                name="groupLabel"
                type="text"
                defaultValue="Congregation"
                maxLength={60}
              />
            </div>
            <div className="field">
              <label htmlFor="fsaWeekday">Weekday</label>
              <select id="fsaWeekday" name="weekday" defaultValue="6">
                <option value="0">Sunday</option>
                <option value="1">Monday</option>
                <option value="2">Tuesday</option>
                <option value="3">Wednesday</option>
                <option value="4">Thursday</option>
                <option value="5">Friday</option>
                <option value="6">Saturday</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="fsaTime">Start time</label>
              <input id="fsaTime" name="startTime" type="time" required defaultValue="09:00" />
            </div>
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="fsaLocation">Location</label>
              <input id="fsaLocation" name="locationLabel" type="text" required maxLength={160} />
            </div>
            <div className="field">
              <label htmlFor="fsaType">Meeting type</label>
              <select id="fsaType" name="meetingType" defaultValue="weekend">
                <option value="midweek">Midweek</option>
                <option value="weekend">Weekend</option>
                <option value="special">Special</option>
              </select>
            </div>
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="fsaNotes">Location notes (optional)</label>
              <input id="fsaNotes" name="locationNotes" type="text" maxLength={500} />
            </div>
            <div className="field">
              <label htmlFor="fsaZoom">Zoom URL (optional, https://)</label>
              <input
                id="fsaZoom"
                name="zoomUrl"
                type="url"
                maxLength={500}
                placeholder="https://"
              />
            </div>
          </div>
          <button type="submit" className="btn">
            Add arrangement
          </button>
        </form>
      </section>

      <section className="section">
        <h2>Arrangements ({arrangements.length})</h2>
        {arrangements.length === 0 ? (
          <p className="eyebrow-note">No field service arrangements yet.</p>
        ) : (
          <div className="card-stack">
            {arrangements.map((arr) => (
              <div key={arr.arrangementUid} className="card">
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    gap: "0.75rem",
                    flexWrap: "wrap",
                  }}
                >
                  <div>
                    <strong>
                      {weekdayLabel(arr.weekday)} {arr.startTime}
                    </strong>{" "}
                    <span className="status-pill">{arr.meetingType}</span>{" "}
                    <span className="status-pill status-ok">{arr.groupLabel}</span>
                    <p style={{ marginTop: "0.35rem" }}>{arr.locationLabel}</p>
                    {arr.locationNotes && <p className="eyebrow-note">{arr.locationNotes}</p>}
                  </div>
                  <form action={deleteWorkspaceFieldServiceArrangement}>
                    <input type="hidden" name="arrangementUid" value={arr.arrangementUid} />
                    <button type="submit" className="btn btn-secondary">
                      Delete
                    </button>
                  </form>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {dates.length > 0 && (
        <section className="section">
          <h2>Upcoming date overrides ({dates.length})</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Status</th>
                  <th>Conductor</th>
                  <th>Location</th>
                </tr>
              </thead>
              <tbody>
                {dates.map((d) => (
                  <tr key={d.dateUid}>
                    <td>{d.meetingDate}</td>
                    <td>{d.status}</td>
                    <td>{d.conductorName ?? "—"}</td>
                    <td>{d.locationOverride ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="section">
        <h2>Schedule group visit</h2>
        <form className="card" action={createWorkspaceGroupVisit}>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="visitGroup">Group label</label>
              <input id="visitGroup" name="groupLabel" type="text" required maxLength={60} />
            </div>
            <div className="field">
              <label htmlFor="visitDate">Visit date</label>
              <input id="visitDate" name="visitDate" type="date" required />
            </div>
            <div className="field">
              <label htmlFor="visitEndDate">End date (optional)</label>
              <input id="visitEndDate" name="endDate" type="date" />
            </div>
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="visitOverseer">Overseer (optional)</label>
              <input id="visitOverseer" name="overseerName" type="text" maxLength={120} />
            </div>
            <div className="field">
              <label htmlFor="visitStatus">Status</label>
              <select id="visitStatus" name="status" defaultValue="scheduled">
                <option value="scheduled">Scheduled</option>
                <option value="completed">Completed</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor="visitNotes">Notes (optional)</label>
            <textarea id="visitNotes" name="notes" rows={2} maxLength={1000} />
          </div>
          <button type="submit" className="btn">
            Save group visit
          </button>
        </form>
      </section>

      <section className="section">
        <h2>Upcoming group visits ({visits.length})</h2>
        {visits.length === 0 ? (
          <p className="eyebrow-note">No group visits scheduled yet.</p>
        ) : (
          <div className="card-stack">
            {visits.map((visit) => (
              <div key={visit.visitUid} className="card">
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    gap: "0.75rem",
                    flexWrap: "wrap",
                  }}
                >
                  <div>
                    <strong>
                      {visit.visitDate}
                      {visit.endDate && visit.endDate !== visit.visitDate
                        ? ` – ${visit.endDate}`
                        : ""}
                    </strong>{" "}
                    <span className="status-pill status-ok">{visit.groupLabel}</span>{" "}
                    <span className="status-pill">{visit.status}</span>
                    {visit.overseerName && (
                      <p className="eyebrow-note">Overseer: {visit.overseerName}</p>
                    )}
                    {visit.notes && <p style={{ marginTop: "0.35rem" }}>{visit.notes}</p>}
                  </div>
                  <form action={deleteWorkspaceGroupVisit}>
                    <input type="hidden" name="visitUid" value={visit.visitUid} />
                    <button type="submit" className="btn btn-secondary">
                      Delete
                    </button>
                  </form>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

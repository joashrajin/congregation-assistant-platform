import { Link, useFormState, type PageProps } from "spacepress/app";
import { eventTypeLabel } from "../../../lib/mobile-special-events";
import {
  createWorkspaceSpecialEvent,
  deleteWorkspaceSpecialEvent,
  postWorkspaceNotice,
  toggleWorkspaceNoticePin,
  turnOffWorkspaceNotice,
} from "../../../module-actions";

export const access = "admin";

export const metadata = {
  title: "Notices & Events",
  description: "Post mobile-first notice board announcements and special congregation events.",
  robots: { index: false, follow: false },
};

export default async function WorkspaceNoticesPage({ db }: PageProps) {
  const noticeState = useFormState(postWorkspaceNotice);
  const pinState = useFormState(toggleWorkspaceNoticePin);
  const offState = useFormState(turnOffWorkspaceNotice);
  const eventState = useFormState(createWorkspaceSpecialEvent);
  const deleteEventState = useFormState(deleteWorkspaceSpecialEvent);

  const [notices, events] = await Promise.all([
    db.system.notices.list({ orderBy: { createdAt: "desc" }, limit: 60 }),
    db.system.special_events.list({ orderBy: { startDate: "asc" }, limit: 60 }),
  ]);

  const activeNotices = notices.filter((n) => !n.turnedOffAt);

  return (
    <>
      <h1>Notices &amp; Special Events</h1>
      <p className="lead">
        Announcements and upcoming events publish directly to connected Android and iPhone/iPad apps.
        Notes on special events remain private to administrators.
      </p>

      <nav className="subnav-pills" aria-label="Workspace sections">
        <Link className="pill-link" href="/workspace">
          People &amp; settings
        </Link>
        <Link className="pill-link" href="/workspace/schedule">
          Schedule
        </Link>
        <Link className="pill-link pill-link-active" href="/workspace/notices">
          Notices &amp; events
        </Link>
        <Link className="pill-link" href="/workspace/attendance">
          Attendance
        </Link>
        <Link className="pill-link" href="/workspace/devices">
          Mobile devices
        </Link>
        <Link className="pill-link" href="/workspace/hall">
          Shared hall
        </Link>
        <Link className="pill-link" href="/workspace/import">
          Import
        </Link>
      </nav>

      {(noticeState.error || pinState.error || offState.error || eventState.error || deleteEventState.error) && (
        <div className="notice notice-error" role="alert">
          <p>
            {noticeState.error?.message ??
              pinState.error?.message ??
              offState.error?.message ??
              eventState.error?.message ??
              deleteEventState.error?.message}
          </p>
        </div>
      )}

      {noticeState.result && (
        <div className="notice notice-ok" role="status">
          <p>Notice published to the board.</p>
        </div>
      )}
      {eventState.result && (
        <div className="notice notice-ok" role="status">
          <p>Special event saved.</p>
        </div>
      )}

      <section className="section">
        <h2>Post a notice</h2>
        <form className="card" action={postWorkspaceNotice}>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="noticeTitle">Title (optional)</label>
              <input id="noticeTitle" name="title" type="text" maxLength={120} />
            </div>
            <div className="field">
              <label htmlFor="noticeCategory">Category</label>
              <select id="noticeCategory" name="category" defaultValue="general">
                <option value="general">General</option>
                <option value="letters">Letters</option>
                <option value="accounts">Accounts</option>
                <option value="schedules">Schedules</option>
                <option value="field_service">Field service</option>
              </select>
            </div>
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="noticeAudience">Audience</label>
              <select id="noticeAudience" name="audienceType" defaultValue="all">
                <option value="all">Everyone</option>
                <option value="elders">Elders</option>
                <option value="ministerial_servants">Ministerial servants</option>
                <option value="pioneers">Pioneers</option>
                <option value="group">Specific group</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="noticeGroupLabel">Group label (only if audience is group)</label>
              <input id="noticeGroupLabel" name="audienceGroupLabel" type="text" maxLength={60} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="noticeBody">Message</label>
            <textarea id="noticeBody" name="body" rows={4} required maxLength={4000} />
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="noticeExpiry">Expiry (days)</label>
              <input id="noticeExpiry" name="expiryDays" type="number" min={1} max={365} defaultValue={30} />
            </div>
            <div className="field">
              <label>
                <input type="checkbox" name="isPinned" value="1" /> Pin to top
              </label>
              <label style={{ marginLeft: "1rem" }}>
                <input type="checkbox" name="isStanding" value="1" /> Standing notice
              </label>
            </div>
          </div>
          <button type="submit" className="btn">
            Publish notice
          </button>
        </form>
      </section>

      <section className="section">
        <h2>Active notices ({activeNotices.length})</h2>
        {activeNotices.length === 0 ? (
          <p className="eyebrow-note">No active notices posted yet.</p>
        ) : (
          <div className="card-stack">
            {activeNotices.map((n) => (
              <div key={n.noticeUid} className="card">
                <div style={{ display: "flex", justifyContent: "space-between", gap: "0.75rem", flexWrap: "wrap" }}>
                  <div>
                    <strong>{n.title !== "" ? n.title : n.category}</strong>{" "}
                    {n.isPinned && <span className="status-pill status-ok">Pinned</span>}{" "}
                    <span className="status-pill">{n.audienceType}</span>
                  </div>
                  <div style={{ display: "flex", gap: "0.5rem" }}>
                    <form action={toggleWorkspaceNoticePin}>
                      <input type="hidden" name="noticeUid" value={n.noticeUid} />
                      <button type="submit" className="btn btn-secondary">
                        {n.isPinned ? "Unpin" : "Pin"}
                      </button>
                    </form>
                    <form action={turnOffWorkspaceNotice}>
                      <input type="hidden" name="noticeUid" value={n.noticeUid} />
                      <button type="submit" className="btn btn-secondary">
                        Turn off
                      </button>
                    </form>
                  </div>
                </div>
                <p style={{ marginTop: "0.5rem", whiteSpace: "pre-wrap" }}>{n.body}</p>
                <p className="eyebrow-note">
                  By {n.authorName} · expires {n.isStanding ? "never (standing)" : n.expiresAt.slice(0, 10)}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="section">
        <h2>Add a special event</h2>
        <form className="card" action={createWorkspaceSpecialEvent}>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="eventType">Type</label>
              <select id="eventType" name="eventType" defaultValue="assembly">
                <option value="assembly">Assembly</option>
                <option value="convention">Convention</option>
                <option value="circuit-visit">Circuit Overseer visit</option>
                <option value="memorial">Memorial</option>
                <option value="branch-visit">Special branch visit streaming</option>
                <option value="other">Special event</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="eventLabel">Label</label>
              <input id="eventLabel" name="label" type="text" required maxLength={190} />
            </div>
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="eventStart">Start date</label>
              <input id="eventStart" name="startDate" type="date" required />
            </div>
            <div className="field">
              <label htmlFor="eventEnd">End date (optional)</label>
              <input id="eventEnd" name="endDate" type="date" />
            </div>
          </div>
          <div className="field">
            <label htmlFor="eventNotes">Private coordinator notes (never sent to publishers)</label>
            <textarea id="eventNotes" name="notes" rows={2} maxLength={2000} />
          </div>
          <div className="field">
            <label>
              <input type="checkbox" name="cancelsMidweek" value="1" /> Cancels midweek meeting
            </label>
            <label style={{ marginLeft: "1rem" }}>
              <input type="checkbox" name="cancelsWeekend" value="1" /> Cancels weekend meeting
            </label>
          </div>
          <button type="submit" className="btn">
            Save special event
          </button>
        </form>
      </section>

      <section className="section">
        <h2>Special events ({events.length})</h2>
        {events.length === 0 ? (
          <p className="eyebrow-note">No special events scheduled.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Dates</th>
                  <th>Type</th>
                  <th>Label</th>
                  <th>Cancellations</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev) => (
                  <tr key={ev.eventUid}>
                    <td>
                      {ev.startDate}
                      {ev.endDate !== ev.startDate ? ` – ${ev.endDate}` : ""}
                    </td>
                    <td>{eventTypeLabel(ev.eventType)}</td>
                    <td>{ev.label}</td>
                    <td>
                      {ev.eventType === "circuit-visit"
                        ? "None"
                        : ev.cancelsMidweek && ev.cancelsWeekend
                          ? "Midweek & weekend"
                          : ev.cancelsMidweek
                            ? "Midweek"
                            : ev.cancelsWeekend
                              ? "Weekend"
                              : "None"}
                    </td>
                    <td>
                      <form action={deleteWorkspaceSpecialEvent}>
                        <input type="hidden" name="eventUid" value={ev.eventUid} />
                        <button type="submit" className="btn btn-secondary">
                          Delete
                        </button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

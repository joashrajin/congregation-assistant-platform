import { Link, useFormState, type PageProps } from "spacepress/app";
import { home_url } from "spacepress/server/wp";
import {
  createParticipant,
  saveWorkspaceSettings,
  toggleParticipantActive,
} from "../../workspace-actions";

export const access = "admin";

export const metadata = {
  title: "Workspace",
  description: "Phone-first congregation workspace settings and people directory.",
  robots: { index: false, follow: false },
};

export default async function WorkspacePage({ db }: PageProps) {
  const settingsState = useFormState(saveWorkspaceSettings);
  const addPersonState = useFormState(createParticipant);
  const toggleState = useFormState(toggleParticipantActive);

  const [settingsRows, participants, weeksCount, activeDevices] = await Promise.all([
    db.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.participants.list({ orderBy: { displayName: "asc" }, limit: 200 }),
    db.meeting_weeks.count(),
    db.mobile_devices.list({ limit: 200 }),
  ]);

  const settings = settingsRows[0];
  let activePeopleCount = 0;
  for (let i = 0; i < participants.length; i += 1) {
    const p = participants[i];
    if (p && p.active) activePeopleCount += 1;
  }
  let connectedDeviceCount = 0;
  for (let i = 0; i < activeDevices.length; i += 1) {
    const d = activeDevices[i];
    if (d && !d.revokedAt) connectedDeviceCount += 1;
  }

  const mobileServerUrl = `${String(home_url("")).replace(/\/+$/, "")}/clm-mobile/v1`;

  return (
    <>
      <h1>Congregation workspace</h1>
      <p className="lead">
        Manage people, meeting schedules, and paired phones without entering <code>wp-admin</code>.
      </p>

      <nav className="subnav-pills" aria-label="Workspace sections">
        <Link className="pill-link pill-link-active" href="/workspace">
          People &amp; settings
        </Link>
        <Link className="pill-link" href="/workspace/schedule">
          Schedule
        </Link>
        <Link className="pill-link" href="/workspace/notices">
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

      <div className="stat-grid">
        <div className="stat-card">
          <span className="stat-label">Active people</span>
          <span className="stat-value">{activePeopleCount}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Meeting weeks</span>
          <span className="stat-value">{weeksCount}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Paired devices</span>
          <span className="stat-value">{connectedDeviceCount}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Privacy notice</span>
          <span className={settings && settings.privacyNoticeEnabled ? "status-pill status-ok" : "status-pill"}>
            {settings && settings.privacyNoticeEnabled ? `rev ${settings.privacyNoticeRevision}` : "off"}
          </span>
        </div>
      </div>

      <section className="section">
        <h2>Mobile API endpoint</h2>
        <p className="eyebrow-note">
          Existing Android and iPhone/iPad Congregation Assistant apps connect directly to this
          address using one-time pairing codes.
        </p>
        <div className="mono-box" tabIndex={0} role="region" aria-label="Mobile API endpoint">
          {mobileServerUrl}
        </div>
      </section>

      <section className="section">
        <h2>Add a person</h2>
        {addPersonState.result && (
          <div className="notice notice-ok" role="status">
            <p>Added <strong>{addPersonState.result.displayName}</strong>.</p>
          </div>
        )}
        {addPersonState.error && (
          <div className="notice notice-error" role="alert">
            <p>{addPersonState.error.message}</p>
          </div>
        )}
        <form className="card" action={createParticipant}>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="displayName">Full name</label>
              <input id="displayName" name="displayName" type="text" required minLength={2} maxLength={120} />
            </div>
            <div className="field">
              <label htmlFor="groupLabel">Field service group (optional)</label>
              <input id="groupLabel" name="groupLabel" type="text" maxLength={60} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="roleKind">Role</label>
            <select id="roleKind" name="roleKind" defaultValue="publisher">
              <option value="publisher">Publisher</option>
              <option value="group_overseer">Group Overseer</option>
              <option value="ministerial_servant">Ministerial Servant</option>
              <option value="elder">Elder</option>
              <option value="secretary">Secretary</option>
              <option value="coordinator">Coordinator</option>
            </select>
          </div>
          <button className="button button-full" type="submit">
            Add person
          </button>
        </form>
      </section>

      <section className="section">
        <h2>People ({participants.length})</h2>
        {toggleState.error && (
          <div className="notice notice-error" role="alert">
            <p>{toggleState.error.message}</p>
          </div>
        )}
        {participants.length === 0 ? (
          <p>No people added yet. Add your first publisher or appointed brother above.</p>
        ) : (
          <div className="card-list">
            {participants.map((p) => (
              <article className="card" key={p.id}>
                <div className="card-header">
                  <h3>{p.displayName}</h3>
                  <span className={p.active ? "status-pill status-ok" : "status-pill"}>
                    {p.active ? "active" : "paused"}
                  </span>
                </div>
                <p className="eyebrow-note">
                  {p.roleKind.replaceAll("_", " ")}
                  {p.groupLabel ? ` · ${p.groupLabel}` : ""}
                </p>
                <form action={toggleParticipantActive}>
                  <input type="hidden" name="participantId" value={String(p.id)} />
                  <input type="hidden" name="active" value={p.active ? "false" : "true"} />
                  <button className="button button-secondary button-full" type="submit">
                    {p.active ? "Pause" : "Activate"}
                  </button>
                </form>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="section">
        <h2>Congregation &amp; privacy notice settings</h2>
        {settingsState.result && (
          <div className="notice notice-ok" role="status">
            <p>Saved settings for <strong>{settingsState.result.congregationName}</strong>.</p>
          </div>
        )}
        {settingsState.error && (
          <div className="notice notice-error" role="alert">
            <p>{settingsState.error.message}</p>
          </div>
        )}
        <form className="card" action={saveWorkspaceSettings}>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="congregationName">Congregation name</label>
              <input
                id="congregationName"
                name="congregationName"
                type="text"
                required
                minLength={2}
                maxLength={120}
                defaultValue={settings ? settings.congregationName : ""}
              />
            </div>
            <div className="field">
              <label htmlFor="timezone">IANA timezone</label>
              <input
                id="timezone"
                name="timezone"
                type="text"
                required
                maxLength={64}
                defaultValue={settings ? settings.timezone : "Africa/Johannesburg"}
              />
            </div>
          </div>

          <div className="field-grid">
            <div className="field">
              <label htmlFor="midweekMeetingDay">Midweek meeting day</label>
              <select
                id="midweekMeetingDay"
                name="midweekMeetingDay"
                defaultValue={settings ? settings.midweekMeetingDay : "thursday"}
              >
                <option value="monday">Monday</option>
                <option value="tuesday">Tuesday</option>
                <option value="wednesday">Wednesday</option>
                <option value="thursday">Thursday</option>
                <option value="friday">Friday</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="weekendMeetingDay">Weekend meeting day</label>
              <select
                id="weekendMeetingDay"
                name="weekendMeetingDay"
                defaultValue={settings ? settings.weekendMeetingDay : "sunday"}
              >
                <option value="saturday">Saturday</option>
                <option value="sunday">Sunday</option>
              </select>
            </div>
          </div>

          <div className="field">
            <label htmlFor="publicTalkLabel">Public talk label</label>
            <input
              id="publicTalkLabel"
              name="publicTalkLabel"
              type="text"
              required
              maxLength={60}
              defaultValue={settings ? settings.publicTalkLabel : "Public talk"}
            />
          </div>

          <div className="checkbox-row">
            <input
              id="privacyNoticeEnabled"
              name="privacyNoticeEnabled"
              type="checkbox"
              value="on"
              defaultChecked={settings ? settings.privacyNoticeEnabled : false}
            />
            <label htmlFor="privacyNoticeEnabled">
              Require connected devices to acknowledge a congregation privacy notice (re-prompts
              automatically when text changes).
            </label>
          </div>

          <div className="field">
            <label htmlFor="privacyNoticeText">Privacy notice text</label>
            <textarea
              id="privacyNoticeText"
              name="privacyNoticeText"
              maxLength={6000}
              defaultValue={settings ? (settings.privacyNoticeText ?? "") : ""}
            />
          </div>

          <div className="field">
            <label htmlFor="privacyNoticeButtonLabel">Acknowledgement button label</label>
            <input
              id="privacyNoticeButtonLabel"
              name="privacyNoticeButtonLabel"
              type="text"
              maxLength={40}
              defaultValue={
                settings ? settings.privacyNoticeButtonLabel : "I have read and understand"
              }
            />
          </div>

          <button className="button button-full" type="submit">
            Save settings
          </button>
        </form>
      </section>
    </>
  );
}

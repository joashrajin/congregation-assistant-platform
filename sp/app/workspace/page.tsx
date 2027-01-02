import { ActionNotice } from "../../components/ActionNotice";
import { AppShell } from "../../components/AppShell";
import { WorkspaceSubnav } from "../../components/WorkspaceSubnav";
import { Link, useFormState, type PageProps } from "spacepress/app";
import { home_url } from "spacepress/server/wp";
import { FieldError } from "../../components/FieldError";
import { bindFieldA11y } from "../../lib/form-fields";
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

export default async function WorkspacePage({ db, user }: PageProps) {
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

  const addErrs = addPersonState.error ? addPersonState.error.fields : undefined;
  const settingsErrs = settingsState.error ? settingsState.error.fields : undefined;

  const displayNameField = bindFieldA11y("displayName", addErrs ? addErrs.displayName : undefined);
  const groupLabelField = bindFieldA11y("groupLabel", addErrs ? addErrs.groupLabel : undefined);
  const roleKindField = bindFieldA11y("roleKind", addErrs ? addErrs.roleKind : undefined);

  const congregationNameField = bindFieldA11y(
    "congregationName",
    settingsErrs ? settingsErrs.congregationName : undefined,
  );
  const timezoneField = bindFieldA11y("timezone", settingsErrs ? settingsErrs.timezone : undefined);
  const midweekMeetingDayField = bindFieldA11y(
    "midweekMeetingDay",
    settingsErrs ? settingsErrs.midweekMeetingDay : undefined,
  );
  const weekendMeetingDayField = bindFieldA11y(
    "weekendMeetingDay",
    settingsErrs ? settingsErrs.weekendMeetingDay : undefined,
  );
  const publicTalkLabelField = bindFieldA11y(
    "publicTalkLabel",
    settingsErrs ? settingsErrs.publicTalkLabel : undefined,
  );
  const privacyNoticeEnabledField = bindFieldA11y(
    "privacyNoticeEnabled",
    settingsErrs ? settingsErrs.privacyNoticeEnabled : undefined,
  );
  const privacyNoticeTextField = bindFieldA11y(
    "privacyNoticeText",
    settingsErrs ? settingsErrs.privacyNoticeText : undefined,
  );
  const privacyNoticeButtonLabelField = bindFieldA11y(
    "privacyNoticeButtonLabel",
    settingsErrs ? settingsErrs.privacyNoticeButtonLabel : undefined,
  );

  const privacyNoticeChecked =
    settingsState.values.privacyNoticeEnabled !== undefined
      ? settingsState.values.privacyNoticeEnabled === "on" ||
        settingsState.values.privacyNoticeEnabled === "true" ||
        settingsState.values.privacyNoticeEnabled === "1"
      : settings
        ? settings.privacyNoticeEnabled
        : false;

  return (
    <AppShell currentPath="/workspace" user={user}>
      <h1>Congregation workspace</h1>
      <p className="lead">
        Manage people, meeting schedules, and paired phones without entering <code>wp-admin</code>.
      </p>

      <WorkspaceSubnav active="people" />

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
        <h2>Workspace directory</h2>
        <p className="eyebrow-note">
          Quick links to ministry, care, printing, and schedule import tools.
        </p>
        <div className="spec-grid">
          <article className="spec-item">
            <h3>
              <Link href="/workspace/schedule/import">Schedule import</Link>
            </h3>
            <p>Preview and idempotently import structured meeting schedules from JSON.</p>
          </article>
          <article className="spec-item">
            <h3>
              <Link href="/workspace/talks">Talks</Link>
            </h3>
            <p>Schedule incoming weekend public talks and outgoing away talks.</p>
          </article>
          <article className="spec-item">
            <h3>
              <Link href="/workspace/territories">Territories</Link>
            </h3>
            <p>Issue and return territory cards and review publisher requests.</p>
          </article>
          <article className="spec-item">
            <h3>
              <Link href="/workspace/pioneers">Pioneers</Link>
            </h3>
            <p>Manage pioneer statuses, hour progress, and auxiliary pioneer applications.</p>
          </article>
          <article className="spec-item">
            <h3>
              <Link href="/workspace/field-service">Field service</Link>
            </h3>
            <p>Manage recurring field service arrangements, dated overrides, and group visits.</p>
          </article>
          <article className="spec-item">
            <h3>
              <Link href="/workspace/witnessing">Witnessing</Link>
            </h3>
            <p>Manage upcoming public witnessing shifts and publisher bookings.</p>
          </article>
          <article className="spec-item">
            <h3>
              <Link href="/workspace/requests">Requests</Link>
            </h3>
            <p>Review pending notice proposals, assignment notices, and away dates.</p>
          </article>
          <article className="spec-item">
            <h3>
              <Link href="/workspace/care">Care &amp; emergency</Link>
            </h3>
            <p>Manage encrypted shepherding calls and emergency contact deletion requests.</p>
          </article>
          <article className="spec-item">
            <h3>
              <Link href="/workspace/prints">Print sheets</Link>
            </h3>
            <p>Admin-only print-ready sheets and safe CSV downloads for congregation records.</p>
          </article>
        </div>
      </section>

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
              <input
                id="displayName"
                name="displayName"
                type="text"
                required
                minLength={2}
                maxLength={120}
                autoComplete="name"
                defaultValue={addPersonState.values.displayName ?? ""}
                aria-invalid={displayNameField.ariaInvalid}
                aria-describedby={displayNameField.ariaDescribedBy}
              />
              <FieldError fieldName="displayName" error={displayNameField.error} />
            </div>
            <div className="field">
              <label htmlFor="groupLabel">Field service group (optional)</label>
              <input
                id="groupLabel"
                name="groupLabel"
                type="text"
                maxLength={60}
                defaultValue={addPersonState.values.groupLabel ?? ""}
                aria-invalid={groupLabelField.ariaInvalid}
                aria-describedby={groupLabelField.ariaDescribedBy}
              />
              <FieldError fieldName="groupLabel" error={groupLabelField.error} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="roleKind">Role</label>
            <select
              id="roleKind"
              name="roleKind"
              defaultValue={addPersonState.values.roleKind ?? "publisher"}
              aria-invalid={roleKindField.ariaInvalid}
              aria-describedby={roleKindField.ariaDescribedBy}
            >
              <option value="publisher">Publisher</option>
              <option value="group_overseer">Group Overseer</option>
              <option value="ministerial_servant">Ministerial Servant</option>
              <option value="elder">Elder</option>
              <option value="secretary">Secretary</option>
              <option value="coordinator">Coordinator</option>
            </select>
            <FieldError fieldName="roleKind" error={roleKindField.error} />
          </div>
          <button className="button button-full" type="submit">
            Add person
          </button>
        </form>
      </section>

      <section className="section">
        <h2>People ({participants.length})</h2>
        {toggleState.result && (
          <ActionNotice
            variant="ok"
            message={toggleState.result.active ? "Person activated." : "Person paused."}
          />
        )}
        {toggleState.error && (
          <ActionNotice variant="error" message={toggleState.error.message} />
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
                <Link
                  className="button button-secondary button-full"
                  href={`/workspace/people?person=${p.id}`}
                >
                  Edit or delete
                  <span className="sr-only"> {p.displayName}</span>
                </Link>
                <form action={toggleParticipantActive}>
                  <input type="hidden" name="participantId" value={String(p.id)} />
                  <input type="hidden" name="active" value={p.active ? "false" : "true"} />
                  <button className="button button-secondary button-full" type="submit">
                    {p.active ? "Pause" : "Activate"}
                    <span className="sr-only"> {p.displayName}</span>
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
                defaultValue={
                  settingsState.values.congregationName ??
                  (settings ? settings.congregationName : "")
                }
                aria-invalid={congregationNameField.ariaInvalid}
                aria-describedby={congregationNameField.ariaDescribedBy}
              />
              <FieldError fieldName="congregationName" error={congregationNameField.error} />
            </div>
            <div className="field">
              <label htmlFor="timezone">IANA timezone</label>
              <input
                id="timezone"
                name="timezone"
                type="text"
                required
                maxLength={64}
                defaultValue={
                  settingsState.values.timezone ??
                  (settings ? settings.timezone : "Africa/Johannesburg")
                }
                aria-invalid={timezoneField.ariaInvalid}
                aria-describedby={timezoneField.ariaDescribedBy}
              />
              <FieldError fieldName="timezone" error={timezoneField.error} />
            </div>
          </div>

          <div className="field-grid">
            <div className="field">
              <label htmlFor="midweekMeetingDay">Midweek meeting day</label>
              <select
                id="midweekMeetingDay"
                name="midweekMeetingDay"
                defaultValue={
                  settingsState.values.midweekMeetingDay ??
                  (settings ? settings.midweekMeetingDay : "thursday")
                }
                aria-invalid={midweekMeetingDayField.ariaInvalid}
                aria-describedby={midweekMeetingDayField.ariaDescribedBy}
              >
                <option value="monday">Monday</option>
                <option value="tuesday">Tuesday</option>
                <option value="wednesday">Wednesday</option>
                <option value="thursday">Thursday</option>
                <option value="friday">Friday</option>
              </select>
              <FieldError fieldName="midweekMeetingDay" error={midweekMeetingDayField.error} />
            </div>
            <div className="field">
              <label htmlFor="weekendMeetingDay">Weekend meeting day</label>
              <select
                id="weekendMeetingDay"
                name="weekendMeetingDay"
                defaultValue={
                  settingsState.values.weekendMeetingDay ??
                  (settings ? settings.weekendMeetingDay : "sunday")
                }
                aria-invalid={weekendMeetingDayField.ariaInvalid}
                aria-describedby={weekendMeetingDayField.ariaDescribedBy}
              >
                <option value="saturday">Saturday</option>
                <option value="sunday">Sunday</option>
              </select>
              <FieldError fieldName="weekendMeetingDay" error={weekendMeetingDayField.error} />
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
              defaultValue={
                settingsState.values.publicTalkLabel ??
                (settings ? settings.publicTalkLabel : "Public talk")
              }
              aria-invalid={publicTalkLabelField.ariaInvalid}
              aria-describedby={publicTalkLabelField.ariaDescribedBy}
            />
            <FieldError fieldName="publicTalkLabel" error={publicTalkLabelField.error} />
          </div>

          <div className="checkbox-row">
            <input
              id="privacyNoticeEnabled"
              name="privacyNoticeEnabled"
              type="checkbox"
              value="on"
              defaultChecked={privacyNoticeChecked}
              aria-invalid={privacyNoticeEnabledField.ariaInvalid}
              aria-describedby={privacyNoticeEnabledField.ariaDescribedBy}
            />
            <label htmlFor="privacyNoticeEnabled">
              Require connected devices to acknowledge a congregation privacy notice (re-prompts
              automatically when text changes).
            </label>
          </div>
          <FieldError
            fieldName="privacyNoticeEnabled"
            error={privacyNoticeEnabledField.error}
          />

          <div className="field">
            <label htmlFor="privacyNoticeText">Privacy notice text</label>
            <textarea
              id="privacyNoticeText"
              name="privacyNoticeText"
              maxLength={6000}
              defaultValue={
                settingsState.values.privacyNoticeText ??
                (settings ? (settings.privacyNoticeText ?? "") : "")
              }
              aria-invalid={privacyNoticeTextField.ariaInvalid}
              aria-describedby={privacyNoticeTextField.ariaDescribedBy}
            />
            <FieldError fieldName="privacyNoticeText" error={privacyNoticeTextField.error} />
          </div>

          <div className="field">
            <label htmlFor="privacyNoticeButtonLabel">Acknowledgement button label</label>
            <input
              id="privacyNoticeButtonLabel"
              name="privacyNoticeButtonLabel"
              type="text"
              maxLength={40}
              defaultValue={
                settingsState.values.privacyNoticeButtonLabel ??
                (settings ? settings.privacyNoticeButtonLabel : "I have read and understand")
              }
              aria-invalid={privacyNoticeButtonLabelField.ariaInvalid}
              aria-describedby={privacyNoticeButtonLabelField.ariaDescribedBy}
            />
            <FieldError
              fieldName="privacyNoticeButtonLabel"
              error={privacyNoticeButtonLabelField.error}
            />
          </div>

          <button className="button button-full" type="submit">
            Save settings
          </button>
        </form>
      </section>
    </AppShell>
  );
}

import { f } from "spacepress";
import { Link, useFormState, type PageProps } from "spacepress/app";
import {
  indexParticipantsById,
  lookupParticipantDisplayName,
} from "../../../lib/participant-lookup";
import {
  addMeetingPart,
  assignMeetingPart,
  createMeetingWeek,
} from "../../../workspace-actions";

export const access = "admin";

export const metadata = {
  title: "Schedule",
  description: "Phone-first meeting week scheduling and assignment notifications.",
  robots: { index: false, follow: false },
};

export const search = {
  week: f.text().optional(),
};

export default async function WorkspaceSchedulePage({
  db,
  search: query,
}: PageProps<"workspace/schedule", { week?: string }>) {
  const weekState = useFormState(createMeetingWeek);
  const partState = useFormState(addMeetingPart);
  const assignState = useFormState(assignMeetingPart);

  const [weeks, participants] = await Promise.all([
    db.meeting_weeks.list({ orderBy: { meetingDate: "asc" }, limit: 30 }),
    db.participants.list({ where: { active: true }, orderBy: { displayName: "asc" }, limit: 200 }),
  ]);

  const requestedWeekRaw = (query?.week ?? "").trim();
  const requestedWeekId = /^\d+$/.test(requestedWeekRaw) ? Number(requestedWeekRaw) : null;
  const createdWeekId = weekState.result ? weekState.result.weekId : null;
  const today = new Date().toISOString().slice(0, 10);

  let selectedIndex = -1;
  if (weeks.length > 0) {
    if (requestedWeekId !== null && requestedWeekId > 0) {
      for (let i = 0; i < weeks.length; i += 1) {
        const w = weeks[i];
        if (w && w.id === requestedWeekId) {
          selectedIndex = i;
          break;
        }
      }
    }
    if (selectedIndex === -1 && createdWeekId !== null) {
      for (let i = 0; i < weeks.length; i += 1) {
        const w = weeks[i];
        if (w && w.id === createdWeekId) {
          selectedIndex = i;
          break;
        }
      }
    }
    if (selectedIndex === -1) {
      for (let i = 0; i < weeks.length; i += 1) {
        const w = weeks[i];
        if (w && w.meetingDate >= today) {
          selectedIndex = i;
          break;
        }
      }
    }
    if (selectedIndex === -1) {
      selectedIndex = weeks.length - 1;
    }
  }
  const selectedWeek = selectedIndex >= 0 ? (weeks[selectedIndex] ?? null) : null;

  const weekParts = selectedWeek
    ? await db.meeting_parts.list({
        where: { weekId: selectedWeek.id },
        orderBy: { partNumber: "asc" },
        limit: 100,
      })
    : [];

  const participantsById = indexParticipantsById(participants);
  return (
    <>
      <h1>Meeting schedule</h1>
      <p className="lead">
        Create meeting weeks and assign parts right from your phone. Assigning a part automatically
        sends an inbox notification to connected devices.
      </p>

      <nav className="subnav-pills" aria-label="Workspace sections">
        <Link className="pill-link" href="/workspace">
          People &amp; settings
        </Link>
        <Link className="pill-link pill-link-active" href="/workspace/schedule">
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

      {weekState.result && (
        <div className="notice notice-ok" role="status">
          <p>Created meeting week <strong>{weekState.result.weekDate}</strong>.</p>
        </div>
      )}
      {weekState.error && (
        <div className="notice notice-error" role="alert">
          <p>{weekState.error.message}</p>
        </div>
      )}
      {assignState.result && (
        <div className="notice notice-ok" role="status">
          <p>Assignment updated and mobile inbox notified.</p>
        </div>
      )}
      {assignState.error && (
        <div className="notice notice-error" role="alert">
          <p>{assignState.error.message}</p>
        </div>
      )}
      {partState.error && (
        <div className="notice notice-error" role="alert">
          <p>{partState.error.message}</p>
        </div>
      )}

      <section className="section">
        <h2>Add a meeting week</h2>
        <form className="card" action={createMeetingWeek}>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="weekDate">Week heading</label>
              <input id="weekDate" name="weekDate" type="text" required maxLength={60} placeholder="JANUARY 10" />
            </div>
            <div className="field">
              <label htmlFor="bibleReading">Bible reading (optional)</label>
              <input id="bibleReading" name="bibleReading" type="text" maxLength={120} placeholder="Genesis 1-2" />
            </div>
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="meetingDate">Midweek meeting date</label>
              <input id="meetingDate" name="meetingDate" type="date" required />
            </div>
            <div className="field">
              <label htmlFor="weekendDate">Weekend meeting date</label>
              <input id="weekendDate" name="weekendDate" type="date" required />
            </div>
          </div>
          <div className="checkbox-row">
            <input id="seedDefaults" name="seedDefaults" type="checkbox" value="on" defaultChecked />
            <label htmlFor="seedDefaults">
              Pre-fill standard midweek &amp; weekend parts (Chairman, Treasures, Gems, Bible Reading,
              Congregation Bible Study, Public Talk Chairman).
            </label>
          </div>
          <button className="button button-full" type="submit">
            Create week
          </button>
        </form>
      </section>

      <section className="section">
        <h2>Upcoming weeks ({weeks.length})</h2>
        {!selectedWeek ? (
          <p>No meeting weeks created yet.</p>
        ) : (
          <>
            <nav className="subnav-pills" aria-label="Meeting weeks">
              {weeks.map((week) => (
                <Link
                  key={week.id}
                  className={
                    week.id === selectedWeek.id ? "pill-link pill-link-active" : "pill-link"
                  }
                  href={`/workspace/schedule?week=${week.id}`}
                  aria-current={week.id === selectedWeek.id ? "page" : undefined}
                >
                  {week.weekDate}
                </Link>
              ))}
            </nav>

            <div className="card-list">
              <article className="card" key={selectedWeek.id}>
                <div className="card-header">
                  <h3>{selectedWeek.weekDate}</h3>
                  <span className="status-pill">{selectedWeek.meetingDate}</span>
                </div>
                <p className="eyebrow-note">
                  {selectedWeek.bibleReading ? `${selectedWeek.bibleReading} · ` : ""}
                  Weekend: {selectedWeek.weekendDate}
                </p>

                {weekParts.map((part) => {
                  const currentName =
                    part.assignedParticipantId !== null
                      ? (lookupParticipantDisplayName(
                          participantsById,
                          part.assignedParticipantId,
                        ) ?? "Assigned")
                      : "Unassigned";
                  const showAssistant =
                    part.requiresAssistant || part.assistantParticipantId !== null;
                  return (
                    <div className="part-row" key={part.id}>
                      <p>
                        <strong>{part.title}</strong>{" "}
                        <span className="eyebrow-note">
                          ({part.section}
                          {part.duration ? `, ${part.duration} min` : ""}) — {currentName}
                        </span>
                      </p>
                      <form className="inline-assign" action={assignMeetingPart}>
                        <input type="hidden" name="partId" value={String(part.id)} />
                        <div className="field">
                          <label htmlFor={`assign-${part.id}`}>Assignee</label>
                          <select
                            id={`assign-${part.id}`}
                            name="assignedParticipantId"
                            defaultValue={
                              part.assignedParticipantId !== null
                                ? String(part.assignedParticipantId)
                                : ""
                            }
                          >
                            <option value="">Unassigned</option>
                            {participants.map((p) => (
                              <option key={p.id} value={String(p.id)}>
                                {p.displayName}
                              </option>
                            ))}
                          </select>
                        </div>
                        {showAssistant && (
                          <div className="field">
                            <label htmlFor={`asst-${part.id}`}>Assistant (optional)</label>
                            <select
                              id={`asst-${part.id}`}
                              name="assistantParticipantId"
                              defaultValue={
                                part.assistantParticipantId !== null
                                  ? String(part.assistantParticipantId)
                                  : ""
                              }
                            >
                              <option value="">None</option>
                              {participants.map((p) => (
                                <option key={p.id} value={String(p.id)}>
                                  {p.displayName}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                        <button className="button button-secondary" type="submit">
                          Save
                        </button>
                      </form>
                    </div>
                  );
                })}

                <div className="part-row">
                  <h3>Add custom part</h3>
                  <form action={addMeetingPart}>
                    <input type="hidden" name="weekId" value={String(selectedWeek.id)} />
                    <div className="field-grid">
                      <div className="field">
                        <label htmlFor={`pt-title-${selectedWeek.id}`}>Title</label>
                        <input
                          id={`pt-title-${selectedWeek.id}`}
                          name="title"
                          type="text"
                          required
                          maxLength={160}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor={`pt-section-${selectedWeek.id}`}>Section</label>
                        <select
                          id={`pt-section-${selectedWeek.id}`}
                          name="section"
                          defaultValue="ministry"
                        >
                          <option value="treasures">Treasures</option>
                          <option value="ministry">Ministry</option>
                          <option value="living">Living</option>
                          <option value="weekend">Weekend</option>
                        </select>
                      </div>
                    </div>
                    <div className="field-grid">
                      <div className="field">
                        <label htmlFor={`pt-num-${selectedWeek.id}`}>Order number</label>
                        <input
                          id={`pt-num-${selectedWeek.id}`}
                          name="partNumber"
                          type="number"
                          defaultValue="5"
                        />
                      </div>
                      <div className="field">
                        <label htmlFor={`pt-dur-${selectedWeek.id}`}>Minutes (optional)</label>
                        <input id={`pt-dur-${selectedWeek.id}`} name="duration" type="number" />
                      </div>
                    </div>
                    <button className="button button-secondary button-full" type="submit">
                      Add part
                    </button>
                  </form>
                </div>
              </article>
            </div>
          </>
        )}
      </section>
    </>
  );
}

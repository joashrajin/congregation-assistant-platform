import { Link, useFormState, type PageProps } from "spacepress/app";
import {
  groupByWeekId,
  indexById,
  type GroupedRecords,
  type IdIndex,
  type IndexedMeetingPart,
  type IndexedParticipant,
} from "../../../lib/collections";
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

export default async function WorkspaceSchedulePage({ db }: PageProps) {
  const weekState = useFormState(createMeetingWeek);
  const partState = useFormState(addMeetingPart);
  const assignState = useFormState(assignMeetingPart);

  const today = new Date().toISOString().slice(0, 10);

  const [weeks, participants] = await Promise.all([
    db.meeting_weeks.list({
      where: { meetingDate: { gte: today } },
      orderBy: { meetingDate: "asc" },
      limit: 30,
    }),
    db.participants.list({ where: { active: true }, orderBy: { displayName: "asc" }, limit: 200 }),
  ]);

  const weekIds: number[] = [];
  for (let i = 0; i < weeks.length; i += 1) {
    const week = weeks[i];
    if (week) {
      weekIds.push(week.id);
    }
  }

  const parts =
    weekIds.length > 0
      ? await db.meeting_parts.list({
          where: { weekId: { in: weekIds } },
          orderBy: { partNumber: "asc" },
          limit: 500,
        })
      : [];

  const participantsById = indexById(participants) as IdIndex<IndexedParticipant>;
  const partsByWeekId = groupByWeekId(parts) as GroupedRecords<IndexedMeetingPart>;
  const emptyParts: IndexedMeetingPart[] = [];

  const lookupName = (participantId: number): string => {
    const participant = participantsById[String(participantId)];
    return participant ? participant.displayName : "Assigned";
  };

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
        {weeks.length === 0 ? (
          <p>No meeting weeks created yet.</p>
        ) : (
          <div className="card-list">
            {weeks.map((week) => {
              const weekParts = partsByWeekId[String(week.id)] ?? emptyParts;
              return (
                <article className="card" key={week.id}>
                  <div className="card-header">
                    <h3>{week.weekDate}</h3>
                    <span className="status-pill">{week.meetingDate}</span>
                  </div>
                  <p className="eyebrow-note">
                    {week.bibleReading ? `${week.bibleReading} · ` : ""}
                    Weekend: {week.weekendDate}
                  </p>

                  {weekParts.map((part) => {
                    const currentName =
                      part.assignedParticipantId !== null
                        ? lookupName(part.assignedParticipantId)
                        : "Unassigned";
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
                      <input type="hidden" name="weekId" value={String(week.id)} />
                      <div className="field-grid">
                        <div className="field">
                          <label htmlFor={`pt-title-${week.id}`}>Title</label>
                          <input id={`pt-title-${week.id}`} name="title" type="text" required maxLength={160} />
                        </div>
                        <div className="field">
                          <label htmlFor={`pt-section-${week.id}`}>Section</label>
                          <select id={`pt-section-${week.id}`} name="section" defaultValue="ministry">
                            <option value="treasures">Treasures</option>
                            <option value="ministry">Ministry</option>
                            <option value="living">Living</option>
                            <option value="weekend">Weekend</option>
                          </select>
                        </div>
                      </div>
                      <div className="field-grid">
                        <div className="field">
                          <label htmlFor={`pt-num-${week.id}`}>Order number</label>
                          <input id={`pt-num-${week.id}`} name="partNumber" type="number" defaultValue="5" />
                        </div>
                        <div className="field">
                          <label htmlFor={`pt-dur-${week.id}`}>Minutes (optional)</label>
                          <input id={`pt-dur-${week.id}`} name="duration" type="number" />
                        </div>
                      </div>
                      <button className="button button-secondary button-full" type="submit">
                        Add part
                      </button>
                    </form>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}

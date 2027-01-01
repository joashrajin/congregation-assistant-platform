import { AppShell } from "../../../components/AppShell";
import { WorkspaceSubnav } from "../../../components/WorkspaceSubnav";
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
  part: f.text().optional(),
};

export default async function WorkspaceSchedulePage({
  db,
  search: query,
  user,
}: PageProps<"workspace/schedule", { week?: string; part?: string }>) {
  const weekState = useFormState(createMeetingWeek);
  const partState = useFormState(addMeetingPart);
  const assignState = useFormState(assignMeetingPart);

  const [weeks, participants] = await Promise.all([
    db.meeting_weeks.list({ where: { archived: false }, orderBy: { meetingDate: "asc" }, limit: 30 }),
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

  const requestedPartRaw = (query?.part ?? "").trim();
  const requestedPartId = /^\d+$/.test(requestedPartRaw) ? Number(requestedPartRaw) : null;
  let selectedPartIndex = -1;
  if (requestedPartId !== null && requestedPartId > 0) {
    for (let i = 0; i < weekParts.length; i += 1) {
      const pt = weekParts[i];
      if (pt) {
        if (pt.id === requestedPartId) {
          selectedPartIndex = i;
          break;
        }
      }
    }
  }
  const selectedPart = selectedPartIndex >= 0 ? (weekParts[selectedPartIndex] ?? null) : null;

  let selectedPartIdValue = "";
  let selectedAssigneeValue = "";
  let selectedAssistantValue = "";
  if (selectedPart) {
    selectedPartIdValue = String(selectedPart.id);
    if (selectedPart.assignedParticipantId !== null) {
      selectedAssigneeValue = String(selectedPart.assignedParticipantId);
    }
    if (selectedPart.assistantParticipantId !== null) {
      selectedAssistantValue = String(selectedPart.assistantParticipantId);
    }
  }

  let anyPartHasAssistant = false;
  for (let i = 0; i < weekParts.length; i += 1) {
    const pt = weekParts[i];
    if (pt) {
      if (pt.requiresAssistant || pt.assistantParticipantId !== null) {
        anyPartHasAssistant = true;
        break;
      }
    }
  }

  let assignEmptyMessage: string | null = null;
  if (weekParts.length === 0) {
    assignEmptyMessage = "No parts in this week yet. Add a custom part below to assign it.";
  } else if (participants.length === 0) {
    assignEmptyMessage = "No active participants available to assign parts.";
  }

  return (
    <AppShell currentPath="/workspace/schedule" user={user}>
      <h1>Meeting schedule</h1>
      <p className="lead">
        Create meeting weeks and assign parts right from your phone. Assigning a part automatically
        sends an inbox notification to connected devices.
      </p>

      <WorkspaceSubnav active="schedule" />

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

                <div className="part-row">
                  <h4>Assign a part</h4>
                  {assignEmptyMessage ? (
                    <p className="eyebrow-note">{assignEmptyMessage}</p>
                  ) : (
                    <form key={selectedPartIdValue} action={assignMeetingPart}>
                      <div className="field">
                        <label htmlFor={`assign-part-${selectedWeek.id}`}>Part</label>
                        <select
                          id={`assign-part-${selectedWeek.id}`}
                          name="partId"
                          required
                          defaultValue={selectedPartIdValue}
                        >
                          <option value="" disabled>
                            Choose part&hellip;
                          </option>
                          {weekParts.map((part) => (
                            <option key={part.id} value={String(part.id)}>
                              {part.title} ({part.section})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="field-grid">
                        <div className="field">
                          <label htmlFor={`assign-assignee-${selectedWeek.id}`}>Assignee</label>
                          <select
                            id={`assign-assignee-${selectedWeek.id}`}
                            name="assignedParticipantId"
                            defaultValue={selectedAssigneeValue}
                          >
                            <option value="">Unassigned</option>
                            {participants.map((p) => (
                              <option key={p.id} value={String(p.id)}>
                                {p.displayName}
                              </option>
                            ))}
                          </select>
                        </div>
                        {anyPartHasAssistant && (
                          <div className="field">
                            <label htmlFor={`assign-assistant-${selectedWeek.id}`}>
                              Assistant (optional)
                            </label>
                            <select
                              id={`assign-assistant-${selectedWeek.id}`}
                              name="assistantParticipantId"
                              defaultValue={selectedAssistantValue}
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
                      </div>
                      <button
                        className="button button-full"
                        type="submit"
                        style={{ marginTop: "0.85rem" }}
                      >
                        Save assignment
                        <span className="sr-only"> for {selectedWeek.weekDate}</span>
                      </button>
                    </form>
                  )}
                </div>

                {weekParts.map((part) => {
                  const currentName =
                    part.assignedParticipantId !== null
                      ? (lookupParticipantDisplayName(
                          participantsById,
                          part.assignedParticipantId,
                        ) ?? "Assigned")
                      : "Unassigned";
                  const assistantName =
                    part.assistantParticipantId !== null
                      ? (lookupParticipantDisplayName(
                          participantsById,
                          part.assistantParticipantId,
                        ) ?? "Assigned")
                      : null;
                  return (
                    <div
                      className="part-row"
                      key={part.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: "0.75rem",
                      }}
                    >
                      <div style={{ flex: "1 1 0%", minWidth: 0 }}>
                        <p style={{ marginBottom: 0 }}>
                          <strong>{part.title}</strong>
                        </p>
                        <p className="eyebrow-note" style={{ marginBottom: 0 }}>
                          ({part.section}
                          {part.duration ? `, ${part.duration} min` : ""}) — {currentName}
                          {assistantName ? ` · Assistant: ${assistantName}` : ""}
                        </p>
                      </div>
                      <Link
                        className="button button-secondary"
                        href={`/workspace/schedule?week=${selectedWeek.id}&part=${part.id}`}
                        style={{ flexShrink: 0 }}
                      >
                        Edit
                        <span className="sr-only">
                          {" "}
                          {part.title} for {selectedWeek.weekDate}
                        </span>
                      </Link>
                    </div>
                  );
                })}

                <div className="part-row">
                  <h4>Add custom part</h4>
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
                      <span className="sr-only"> for {selectedWeek.weekDate}</span>
                    </button>
                  </form>
                </div>
              </article>
            </div>
          </>
        )}
      </section>
    </AppShell>
  );
}

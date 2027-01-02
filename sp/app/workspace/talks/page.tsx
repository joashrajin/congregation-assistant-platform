import { ActionNotice } from "../../../components/ActionNotice";
import { AppShell } from "../../../components/AppShell";
import { useFormState, type PageProps } from "spacepress/app";
import { WorkspaceSubnav } from "../../../components/WorkspaceSubnav";
import {
  createWorkspaceAwayTalk,
  createWorkspacePublicTalk,
  deleteWorkspaceAwayTalk,
  deleteWorkspacePublicTalk,
  toggleWorkspacePublicTalkDraft,
} from "../../../ministry-actions";

export const access = "admin";

export const metadata = {
  title: "Public Talks & Away Talks",
  description: "Schedule incoming weekend public talks and outgoing away talks.",
  robots: { index: false, follow: false },
};

export default async function WorkspaceTalksPage({ db, user }: PageProps) {
  const createTalkState = useFormState(createWorkspacePublicTalk);
  const toggleDraftState = useFormState(toggleWorkspacePublicTalkDraft);
  const deleteTalkState = useFormState(deleteWorkspacePublicTalk);
  const createAwayState = useFormState(createWorkspaceAwayTalk);
  const deleteAwayState = useFormState(deleteWorkspaceAwayTalk);

  const [publicTalks, awayTalks] = await Promise.all([
    db.system.public_talks.list({ orderBy: { talkDate: "asc" }, limit: 80 }),
    db.system.away_talks.list({ orderBy: { talkDate: "asc" }, limit: 80 }),
  ]);

  const errorMessage =
    createTalkState.error?.message ??
    toggleDraftState.error?.message ??
    deleteTalkState.error?.message ??
    createAwayState.error?.message ??
    deleteAwayState.error?.message;

  return (
    <AppShell currentPath="/workspace/talks" user={user}>
      <h1>Public Talks &amp; Away Talks</h1>
      <p className="lead">
        Manage incoming weekend talks and outgoing speaker assignments. Draft talks stay hidden
        until published.
      </p>

      <WorkspaceSubnav active="talks" />

      {errorMessage && <ActionNotice variant="error" message={errorMessage} />}

      {createTalkState.result && (
        <ActionNotice variant="ok" message="Public talk added." />
      )}
      {toggleDraftState.result && (
        <ActionNotice
          variant="ok"
          message={
            toggleDraftState.result.isDraft
              ? "Public talk set to draft."
              : "Public talk published."
          }
        />
      )}
      {deleteTalkState.result && (
        <ActionNotice variant="ok" message="Public talk deleted." />
      )}
      {createAwayState.result && (
        <ActionNotice variant="ok" message="Away talk added." />
      )}
      {deleteAwayState.result && (
        <ActionNotice variant="ok" message="Away talk deleted." />
      )}

      <section className="section">
        <h2>Add public talk</h2>
        <form className="card" action={createWorkspacePublicTalk}>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="talkDate">Date</label>
              <input id="talkDate" name="talkDate" type="date" required />
            </div>
            <div className="field">
              <label htmlFor="talkOutline">Outline #</label>
              <input id="talkOutline" name="outlineNumber" type="number" min={1} max={999} />
            </div>
            <div className="field">
              <label htmlFor="talkSong">Song #</label>
              <input id="talkSong" name="songNumber" type="number" min={1} max={300} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="talkTitle">Title</label>
            <input id="talkTitle" name="title" type="text" maxLength={240} />
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="talkSpeaker">Speaker</label>
              <input id="talkSpeaker" name="speakerName" type="text" maxLength={120} />
            </div>
            <div className="field">
              <label htmlFor="talkSpeakerCong">Congregation</label>
              <input id="talkSpeakerCong" name="speakerCongregation" type="text" maxLength={120} />
            </div>
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="talkChairman">Chairman (optional)</label>
              <input id="talkChairman" name="chairmanName" type="text" maxLength={120} />
            </div>
            <div className="field">
              <label htmlFor="talkReader">Watchtower reader (optional)</label>
              <input id="talkReader" name="watchtowerReaderName" type="text" maxLength={120} />
            </div>
            <div className="field">
              <label htmlFor="talkHospitality">Hospitality group (optional)</label>
              <input id="talkHospitality" name="hospitalityGroup" type="text" maxLength={60} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="talkNotes">Notes (optional)</label>
            <textarea id="talkNotes" name="notes" rows={2} maxLength={1000} />
          </div>
          <div className="field">
            <label>
              <input type="checkbox" name="isDraft" value="1" /> Save as draft
            </label>
          </div>
          <button type="submit" className="btn">
            Add public talk
          </button>
        </form>
      </section>

      <section className="section">
        <h2>Upcoming public talks ({publicTalks.length})</h2>
        {publicTalks.length === 0 ? (
          <p className="eyebrow-note">No public talks scheduled yet.</p>
        ) : (
          <div className="card-stack">
            {publicTalks.map((talk) => (
              <div key={talk.talkUid} className="card">
                <div style={{ display: "flex", justifyContent: "space-between", gap: "0.75rem", flexWrap: "wrap" }}>
                  <div>
                    <strong>{talk.talkDate}</strong>{" "}
                    {talk.isDraft ? (
                      <span className="status-pill">Draft</span>
                    ) : (
                      <span className="status-pill status-ok">Published</span>
                    )}
                    <p style={{ marginTop: "0.35rem" }}>
                      {talk.outlineNumber ? `#${String(talk.outlineNumber)} ` : ""}
                      {talk.title !== "" ? talk.title : "Untitled talk"}
                    </p>
                    <p className="eyebrow-note">
                      {talk.speakerName !== "" ? talk.speakerName : "Speaker TBA"}
                      {talk.speakerCongregation !== "" ? ` · ${talk.speakerCongregation}` : ""}
                      {talk.songNumber ? ` · Song ${String(talk.songNumber)}` : ""}
                    </p>
                    {(talk.chairmanName || talk.watchtowerReaderName || talk.hospitalityGroup) && (
                      <p className="eyebrow-note">
                        {talk.chairmanName ? `Chairman: ${talk.chairmanName} ` : ""}
                        {talk.watchtowerReaderName ? `· Reader: ${talk.watchtowerReaderName} ` : ""}
                        {talk.hospitalityGroup ? `· Hospitality: ${talk.hospitalityGroup}` : ""}
                      </p>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: "0.5rem", alignItems: "flex-start" }}>
                    <form action={toggleWorkspacePublicTalkDraft}>
                      <input type="hidden" name="talkUid" value={talk.talkUid} />
                      <button type="submit" className="btn btn-secondary">
                        {talk.isDraft ? "Publish" : "Set draft"}
                      </button>
                    </form>
                    <form action={deleteWorkspacePublicTalk}>
                      <input type="hidden" name="talkUid" value={talk.talkUid} />
                      <button type="submit" className="btn btn-secondary">
                        Delete
                      </button>
                    </form>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="section">
        <h2>Add away talk</h2>
        <form className="card" action={createWorkspaceAwayTalk}>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="awayDate">Date</label>
              <input id="awayDate" name="talkDate" type="date" required />
            </div>
            <div className="field">
              <label htmlFor="awaySpeaker">Speaker</label>
              <input id="awaySpeaker" name="speakerName" type="text" required maxLength={120} />
            </div>
            <div className="field">
              <label htmlFor="awayHost">Host congregation</label>
              <input id="awayHost" name="hostCongregation" type="text" required maxLength={160} />
            </div>
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="awayOutline">Outline # (optional)</label>
              <input id="awayOutline" name="outlineNumber" type="number" min={1} max={999} />
            </div>
            <div className="field">
              <label htmlFor="awayTitle">Title (optional)</label>
              <input id="awayTitle" name="title" type="text" maxLength={240} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="awayNotes">Notes (optional)</label>
            <textarea id="awayNotes" name="notes" rows={2} maxLength={500} />
          </div>
          <button type="submit" className="btn">
            Add away talk
          </button>
        </form>
      </section>

      <section className="section">
        <h2>Upcoming away talks ({awayTalks.length})</h2>
        {awayTalks.length === 0 ? (
          <p className="eyebrow-note">No away talks scheduled yet.</p>
        ) : (
          <div className="card-stack">
            {awayTalks.map((away) => (
              <div key={away.awayTalkUid} className="card">
                <div style={{ display: "flex", justifyContent: "space-between", gap: "0.75rem", flexWrap: "wrap" }}>
                  <div>
                    <strong>{away.talkDate}</strong> · {away.speakerName}
                    <p className="eyebrow-note">
                      Host: {away.hostCongregation}
                      {away.outlineNumber ? ` · #${String(away.outlineNumber)}` : ""}
                      {away.title !== "" ? ` · ${away.title}` : ""}
                    </p>
                  </div>
                  <form action={deleteWorkspaceAwayTalk}>
                    <input type="hidden" name="awayTalkUid" value={away.awayTalkUid} />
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
    </AppShell>
  );
}

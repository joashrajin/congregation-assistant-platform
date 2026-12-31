import { Link, useFormState, type PageProps } from "spacepress/app";
import {
  decideWorkspaceAuxiliaryApplication,
  setWorkspacePioneerStatus,
} from "../../../ministry-actions";
import { indexParticipantsById, lookupParticipantDisplayName } from "../../../lib/participant-lookup";

export const access = "admin";

export const metadata = {
  title: "Pioneers & Auxiliary Applications",
  description: "Manage pioneer statuses, hour progress, and auxiliary pioneer applications.",
  robots: { index: false, follow: false },
};

function statusLabel(status: string): string {
  if (status === "auxiliary_continuous") return "Continuous auxiliary";
  if (status === "regular") return "Regular pioneer";
  if (status === "special") return "Special pioneer";
  if (status === "missionary") return "Missionary";
  return "None";
}

function sumMinutesByParticipant(
  entries: readonly { participantId: number; minutes: number; creditMinutes: number }[],
): Record<string, number> {
  const totals: Record<string, number> = {};
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry) continue;
    const key = String(entry.participantId);
    const prev = Object.hasOwn(totals, key) ? (totals[key] ?? 0) : 0;
    totals[key] = prev + Math.max(0, entry.minutes) + Math.max(0, entry.creditMinutes);
  }
  return totals;
}

function latestGoalByParticipant(
  goals: readonly { participantId: number; period: string; goalHours: number }[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < goals.length; i += 1) {
    const goal = goals[i];
    if (!goal) continue;
    const key = String(goal.participantId);
    if (!Object.hasOwn(out, key)) {
      out[key] = `${String(goal.goalHours)}h (${goal.period})`;
    }
  }
  return out;
}

export default async function WorkspacePioneersPage({ db }: PageProps) {
  const statusState = useFormState(setWorkspacePioneerStatus);
  const appState = useFormState(decideWorkspaceAuxiliaryApplication);

  const [participants, profiles, applications, hourEntries] = await Promise.all([
    db.system.participants.list({ where: { active: true }, orderBy: { displayName: "asc" }, limit: 200 }),
    db.system.pioneer_profiles.list({ limit: 200 }),
    db.system.auxiliary_pioneer_applications.list({ orderBy: { createdAt: "desc" }, limit: 100 }),
    db.system.pioneer_hour_entries.list({ orderBy: { entryDate: "desc" }, limit: 200 }),
  ]);
  const hourGoals = await db.system.pioneer_hour_goals.list({ orderBy: { period: "desc" }, limit: 200 });

  const participantsById = indexParticipantsById(participants);
  const minutesByParticipant = sumMinutesByParticipant(hourEntries);
  const goalByParticipant = latestGoalByParticipant(hourGoals);

  const openApplications = applications.filter((a) => a.status === "open");
  const errorMessage = statusState.error?.message ?? appState.error?.message;

  return (
    <>
      <h1>Pioneers &amp; Auxiliary Applications</h1>
      <p className="lead">
        Review pending auxiliary pioneer applications and update publisher pioneer statuses.
      </p>

      <nav className="subnav-pills" aria-label="Ministry sections">
        <Link className="pill-link" href="/workspace">
          &larr; Workspace
        </Link>
        <Link className="pill-link" href="/workspace/talks">
          Talks
        </Link>
        <Link className="pill-link" href="/workspace/territories">
          Territories
        </Link>
        <Link className="pill-link pill-link-active" href="/workspace/pioneers">
          Pioneers
        </Link>
        <Link className="pill-link" href="/workspace/field-service">
          Field service
        </Link>
      </nav>

      {errorMessage && (
        <div className="notice notice-error" role="alert">
          <p>{errorMessage}</p>
        </div>
      )}

      {statusState.result && (
        <div className="notice notice-ok" role="status">
          <p>Pioneer status updated.</p>
        </div>
      )}
      {appState.result && (
        <div className="notice notice-ok" role="status">
          <p>Auxiliary pioneer application updated.</p>
        </div>
      )}

      <section className="section">
        <h2>Pending auxiliary applications ({openApplications.length})</h2>
        {openApplications.length === 0 ? (
          <p className="eyebrow-note">No pending auxiliary pioneer applications.</p>
        ) : (
          <div className="card-stack">
            {openApplications.map((app) => {
              const name =
                lookupParticipantDisplayName(participantsById, app.participantId) ??
                `Participant #${String(app.participantId)}`;
              return (
                <div key={app.applicationUid} className="card">
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "0.75rem", flexWrap: "wrap" }}>
                    <div>
                      <strong>{name}</strong>{" "}
                      <span className="status-pill">Open</span>
                      <p className="eyebrow-note">
                        {String(app.year)}-{String(app.month).padStart(2, "0")}
                        {app.continuous ? " · Continuous" : " · Single month"}
                      </p>
                    </div>
                    <div style={{ display: "flex", gap: "0.5rem", alignItems: "flex-start" }}>
                      <form action={decideWorkspaceAuxiliaryApplication}>
                        <input type="hidden" name="applicationUid" value={app.applicationUid} />
                        <input type="hidden" name="decision" value="approved" />
                        <button type="submit" className="btn">
                          Approve
                        </button>
                      </form>
                      <form action={decideWorkspaceAuxiliaryApplication}>
                        <input type="hidden" name="applicationUid" value={app.applicationUid} />
                        <input type="hidden" name="decision" value="declined" />
                        <button type="submit" className="btn btn-secondary">
                          Decline
                        </button>
                      </form>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="section">
        <h2>Set pioneer status</h2>
        <form className="card" action={setWorkspacePioneerStatus}>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="pioneerParticipant">Publisher</label>
              <select id="pioneerParticipant" name="participantUid" required defaultValue="">
                <option value="" disabled>
                  Choose publisher&hellip;
                </option>
                {participants.map((p) => (
                  <option key={p.participantUid} value={p.participantUid}>
                    {p.displayName}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="pioneerStatus">Status</label>
              <select id="pioneerStatus" name="status" defaultValue="regular">
                <option value="none">None</option>
                <option value="auxiliary_continuous">Continuous auxiliary</option>
                <option value="regular">Regular pioneer</option>
                <option value="special">Special pioneer</option>
                <option value="missionary">Missionary</option>
              </select>
            </div>
          </div>
          <button type="submit" className="btn">
            Save status
          </button>
        </form>
      </section>

      <section className="section">
        <h2>Pioneer profiles ({profiles.length})</h2>
        {profiles.length === 0 ? (
          <p className="eyebrow-note">No pioneer profiles recorded yet.</p>
        ) : (
          <div className="card-stack">
            {profiles.map((profile) => {
              const key = String(profile.participantId);
              const name =
                lookupParticipantDisplayName(participantsById, profile.participantId) ??
                `Participant #${key}`;
              const mins = Object.hasOwn(minutesByParticipant, key)
                ? (minutesByParticipant[key] ?? 0)
                : 0;
              const hoursLabel = `${(mins / 60).toFixed(1)}h logged`;
              const goalLabel = Object.hasOwn(goalByParticipant, key)
                ? goalByParticipant[key]
                : null;
              return (
                <div key={key} className="card">
                  <strong>{name}</strong>{" "}
                  <span className="status-pill status-ok">{statusLabel(profile.status)}</span>
                  <p className="eyebrow-note">
                    {hoursLabel}
                    {goalLabel ? ` · Goal: ${goalLabel}` : ""}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}

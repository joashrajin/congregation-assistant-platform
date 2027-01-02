import { ActionButton } from "../../../components/ActionButton";
import { AppShell } from "../../../components/AppShell";
import { useFormState, type PageProps } from "spacepress/app";
import { WorkspaceSubnav } from "../../../components/WorkspaceSubnav";
import {
  decideWorkspaceTerritoryRequest,
  issueWorkspaceTerritory,
  returnWorkspaceTerritory,
} from "../../../ministry-actions";

export const access = "admin";

export const metadata = {
  title: "Territories & Requests",
  description: "Issue and return territory cards and review publisher requests.",
  robots: { index: false, follow: false },
};

export default async function WorkspaceTerritoriesPage({ db, user }: PageProps) {
  const issueState = useFormState(issueWorkspaceTerritory);
  const returnState = useFormState(returnWorkspaceTerritory);
  const decideState = useFormState(decideWorkspaceTerritoryRequest);

  const [territories, openRequests, participants] = await Promise.all([
    db.system.territories.list({ orderBy: { code: "asc" }, limit: 120 }),
    db.system.territory_requests.list({ where: { status: "open" }, orderBy: { createdAt: "desc" }, limit: 80 }),
    db.system.participants.list({ where: { active: true }, orderBy: { displayName: "asc" }, limit: 200 }),
  ]);

  const availableTerritories = territories.filter((t) => !t.assigneeName);
  let issueEmptyMessage: string | null = null;
  if (availableTerritories.length === 0) {
    issueEmptyMessage = "No available territory cards to issue.";
  } else if (participants.length === 0) {
    issueEmptyMessage = "No active publishers available to assign a territory.";
  }
  const errorMessage =
    issueState.error?.message ?? returnState.error?.message ?? decideState.error?.message;

  return (
    <AppShell currentPath="/workspace/territories" user={user}>
      <h1>Territories &amp; Requests</h1>
      <p className="lead">
        Track checked-out territory cards, record returns, and approve or decline pending requests.
      </p>

      <WorkspaceSubnav active="territories" />

      {errorMessage && (
        <div className="notice notice-error" role="alert">
          <p>{errorMessage}</p>
        </div>
      )}

      {issueState.result && (
        <div className="notice notice-ok" role="status">
          <p>Territory issued.</p>
        </div>
      )}
      {returnState.result && (
        <div className="notice notice-ok" role="status">
          <p>Territory marked returned.</p>
        </div>
      )}
      {decideState.result ? (
        <div className="notice notice-ok" role="status">
          <p>Territory request updated.</p>
        </div>
      ) : null}

      <section className="section">
        <h2>Pending requests ({openRequests.length})</h2>
        {openRequests.length === 0 ? (
          <p className="eyebrow-note">No pending territory requests.</p>
        ) : (
          <div className="card-stack">
            {openRequests.map((req) => (
              <div key={req.requestUid} className="card">
                <div style={{ display: "flex", justifyContent: "space-between", gap: "0.75rem", flexWrap: "wrap" }}>
                  <div>
                    <strong>{req.participantName}</strong>{" "}
                    <span className="status-pill">Open</span>
                    {req.territoryUid && (
                      <p className="eyebrow-note">Requested card: {req.territoryUid}</p>
                    )}
                    {req.note !== "" && <p style={{ marginTop: "0.35rem" }}>{req.note}</p>}
                  </div>
                  <div style={{ display: "flex", gap: "0.5rem", alignItems: "flex-start" }}>
                    <form action={decideWorkspaceTerritoryRequest}>
                      <input type="hidden" name="requestUid" value={req.requestUid} />
                      <input type="hidden" name="decision" value="approved" />
                      <ActionButton
                        label="Approve"
                        srContext={
                          req.territoryUid
                            ? `${req.participantName} ${req.territoryUid}`
                            : req.participantName
                        }
                        className="btn"
                      />
                    </form>
                    <form action={decideWorkspaceTerritoryRequest}>
                      <input type="hidden" name="requestUid" value={req.requestUid} />
                      <input type="hidden" name="decision" value="declined" />
                      <ActionButton
                        label="Decline"
                        srContext={
                          req.territoryUid
                            ? `${req.participantName} ${req.territoryUid}`
                            : req.participantName
                        }
                        className="btn btn-secondary"
                      />
                    </form>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="section">
        <h2>Issue territory</h2>
        {issueEmptyMessage ? (
          <p className="eyebrow-note">{issueEmptyMessage}</p>
        ) : (
          <form className="card" action={issueWorkspaceTerritory}>
            <div className="field-grid">
              <div className="field">
                <label htmlFor="issueTerritory">Territory</label>
                <select id="issueTerritory" name="territoryUid" required defaultValue="">
                  <option value="" disabled>
                    Choose territory&hellip;
                  </option>
                  {availableTerritories.map((t) => (
                    <option key={t.territoryUid} value={t.territoryUid}>
                      {t.code} &mdash; {t.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="issueParticipant">Publisher</label>
                <select id="issueParticipant" name="participantUid" required defaultValue="">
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
                <label htmlFor="issueDueDate">Due date (optional)</label>
                <input id="issueDueDate" name="dueDate" type="date" />
              </div>
            </div>
            <button type="submit" className="btn">
              Issue
            </button>
          </form>
        )}
      </section>

      <section className="section">
        <h2>Territory cards ({territories.length})</h2>
        {territories.length === 0 ? (
          <p className="eyebrow-note">No territory cards loaded yet.</p>
        ) : (
          <div className="card-stack">
            {territories.map((t) => (
              <div key={t.territoryUid} className="card">
                <div style={{ display: "flex", justifyContent: "space-between", gap: "0.75rem", flexWrap: "wrap" }}>
                  <div>
                    <strong>
                      {t.code} &mdash; {t.label}
                    </strong>{" "}
                    {t.assigneeName ? (
                      <span className="status-pill">Issued</span>
                    ) : (
                      <span className="status-pill status-ok">Available</span>
                    )}
                    <p className="eyebrow-note">
                      Category: {t.category}
                      {t.assigneeName ? ` · Holder: ${t.assigneeName}` : ""}
                      {t.checkedOutDate ? ` · Out: ${t.checkedOutDate}` : ""}
                      {t.dueDate ? ` · Due: ${t.dueDate}` : ""}
                      {t.lastWorkedDate ? ` · Last worked: ${t.lastWorkedDate}` : ""}
                    </p>
                  </div>
                  {t.assigneeName ? (
                    <form action={returnWorkspaceTerritory} style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                      <input type="hidden" name="territoryUid" value={t.territoryUid} />
                      <input
                        name="workedDate"
                        type="date"
                        aria-label={`Worked date for ${t.code} ${t.label}`}
                      />
                      <ActionButton
                        label="Return"
                        srContext={`${t.code} ${t.label}`}
                        className="btn btn-secondary"
                      />
                    </form>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </AppShell>
  );
}

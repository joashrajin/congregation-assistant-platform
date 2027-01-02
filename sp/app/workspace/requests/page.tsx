import { ActionButton } from "../../../components/ActionButton";
import { AppShell } from "../../../components/AppShell";
import { useFormState, type PageProps } from "spacepress/app";
import { WorkspaceSubnav } from "../../../components/WorkspaceSubnav";
import {
  decideNoticeProposal,
  markAssignmentNoticeHandled,
  removeAwayDate,
} from "../../../care-actions";
import { indexParticipantsById, lookupParticipantDisplayName } from "../../../lib/participant-lookup";

export const access = "admin";

export const metadata = {
  title: "Requests & Proposals",
  description: "Review pending notice proposals, assignment notices, and away dates.",
  robots: { index: false, follow: false },
};

export default async function WorkspaceRequestsPage({ db, user }: PageProps) {
  const proposalState = useFormState(decideNoticeProposal);
  const noticeState = useFormState(markAssignmentNoticeHandled);
  const awayState = useFormState(removeAwayDate);

  const [proposals, assignmentNotices, awayDates, participants] = await Promise.all([
    db.system.notice_proposals.list({ where: { status: "waiting" }, limit: 100 }),
    db.system.assignment_notices.list({ where: { status: "open" }, limit: 150 }),
    db.system.away_dates.list({ orderBy: { startDate: "asc" }, limit: 150 }),
    db.system.participants.list({ limit: 500 }),
  ]);

  const participantIndex = indexParticipantsById(participants);
  const errorMessage =
    proposalState.error?.message ??
    noticeState.error?.message ??
    awayState.error?.message ??
    "";

  return (
    <AppShell currentPath="/workspace/requests" user={user}>
      <h1>Requests &amp; Proposals</h1>
      <p className="lead">
        Approve or decline notice proposals, clear open assignment notices, and manage upcoming
        away dates submitted by publishers.
      </p>

      <WorkspaceSubnav active="requests" />

      {errorMessage !== "" && (
        <div className="notice notice-error" role="alert">
          <p>{errorMessage}</p>
        </div>
      )}

      {proposalState.result && (
        <div className="notice notice-ok" role="status">
          <p>Notice proposal decision saved.</p>
        </div>
      )}
      {noticeState.result && (
        <div className="notice notice-ok" role="status">
          <p>Assignment notice marked as handled.</p>
        </div>
      )}
      {awayState.result && (
        <div className="notice notice-ok" role="status">
          <p>Away date removed.</p>
        </div>
      )}

      <section className="section">
        <h2>Pending notice proposals ({proposals.length})</h2>
        {proposals.length === 0 ? (
          <p className="eyebrow-note">No notice proposals waiting for review.</p>
        ) : (
          <div className="card-stack">
            {proposals.map((prop) => (
              <div key={prop.proposalUid} className="card">
                <div>
                  <strong>{prop.title !== "" ? prop.title : prop.category}</strong>{" "}
                  <span className="status-pill">{prop.audienceType}</span>
                  <p className="eyebrow-note">Proposed by {prop.authorName}</p>
                </div>
                <p style={{ marginTop: "0.5rem", whiteSpace: "pre-wrap" }}>{prop.body}</p>
                <div
                  style={{
                    display: "flex",
                    gap: "0.5rem",
                    flexWrap: "wrap",
                    marginTop: "0.75rem",
                    alignItems: "center",
                  }}
                >
                  <form action={decideNoticeProposal}>
                    <input type="hidden" name="proposalUid" value={prop.proposalUid} />
                    <input type="hidden" name="decision" value="approve" />
                    <ActionButton
                      label="Approve & publish"
                      srContext={`${prop.title !== "" ? prop.title : prop.category} by ${prop.authorName}`}
                      className="btn"
                    />
                  </form>
                  <form
                    action={decideNoticeProposal}
                    style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}
                  >
                    <input type="hidden" name="proposalUid" value={prop.proposalUid} />
                    <input type="hidden" name="decision" value="decline" />
                    <input
                      type="text"
                      name="decisionNote"
                      maxLength={300}
                      placeholder="Optional decline note"
                    />
                    <ActionButton
                      label="Decline"
                      srContext={`${prop.title !== "" ? prop.title : prop.category} by ${prop.authorName}`}
                      className="btn btn-secondary"
                    />
                  </form>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="section">
        <h2>Open assignment notices ({assignmentNotices.length})</h2>
        {assignmentNotices.length === 0 ? (
          <p className="eyebrow-note">No open assignment notices.</p>
        ) : (
          <div className="card-stack">
            {assignmentNotices.map((notice) => (
              <div key={notice.noticeUid} className="card">
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    gap: "0.75rem",
                    flexWrap: "wrap",
                  }}
                >
                  <div>
                    <strong>{notice.participantName}</strong>{" "}
                    <span className="status-pill">{notice.kind}</span>
                    <p className="eyebrow-note">
                      {notice.date ? `${notice.date} · ` : ""}
                      {notice.target}
                      {notice.part !== "" ? ` · ${notice.part}` : ""}
                    </p>
                    {notice.reason !== "" && (
                      <p style={{ marginTop: "0.35rem" }}>{notice.reason}</p>
                    )}
                  </div>
                  <form action={markAssignmentNoticeHandled}>
                    <input type="hidden" name="noticeUid" value={notice.noticeUid} />
                    <ActionButton
                      label="Mark handled"
                      srContext={
                        notice.date
                          ? `${notice.participantName} ${notice.date} ${notice.target}`
                          : `${notice.participantName} ${notice.target}`
                      }
                      className="btn btn-secondary"
                    />
                  </form>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="section">
        <h2>Upcoming away dates ({awayDates.length})</h2>
        {awayDates.length === 0 ? (
          <p className="eyebrow-note">No away dates recorded.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Publisher</th>
                  <th>Dates</th>
                  <th>Note</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {awayDates.map((away) => {
                  const name = lookupParticipantDisplayName(participantIndex, away.participantId);
                  return (
                    <tr key={away.awayKey}>
                      <td>{name}</td>
                      <td>
                        {away.startDate}
                        {away.endDate !== away.startDate ? ` – ${away.endDate}` : ""}
                      </td>
                      <td>{away.note}</td>
                      <td>
                        <form action={removeAwayDate}>
                          <input type="hidden" name="awayKey" value={away.awayKey} />
                          <ActionButton
                            label="Remove"
                            srContext={`${name} ${away.startDate}`}
                            className="btn btn-secondary"
                          />
                        </form>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </AppShell>
  );
}

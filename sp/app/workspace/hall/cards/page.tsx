import { Link, useFormState, type PageProps } from "spacepress/app";
import { WorkspaceSubnav } from "../../../../components/WorkspaceSubnav";
import {
  createHallMaintenanceAssignment,
  createHallMaintenanceCard,
} from "../../../../module-actions";

export const access = "admin";

export const metadata = {
  title: "Maintenance Cards & Assignments",
  description: "Create Kingdom Hall maintenance task cards and schedule occurrences.",
  robots: { index: false, follow: false },
};

export default async function WorkspaceHallCardsPage({ db }: PageProps) {
  const cardState = useFormState(createHallMaintenanceCard);
  const assignState = useFormState(createHallMaintenanceAssignment);

  const [cards, assignments, peers] = await Promise.all([
    db.system.hall_bridge_cards.list({
      orderBy: { code: "asc" },
      limit: 100,
      columns: {
        bridgeCardId: true,
        code: true,
        title: true,
        category: true,
        frequencyMonths: true,
        isHighRisk: true,
        defaultHolderPeerId: true,
      },
    }),
    db.system.hall_bridge_assignments.list({
      orderBy: { scheduledMonth: "desc" },
      limit: 100,
      columns: {
        bridgeAssignmentId: true,
        code: true,
        scheduledMonth: true,
        dueDate: true,
        holderPeerId: true,
        status: true,
      },
    }),
    db.system.hall_bridge_peers.list({
      limit: 20,
      columns: { peerId: true, displayName: true, revokedAt: true },
    }),
  ]);

  const activePeers = peers.filter((p) => !p.revokedAt);
  const defaultMonth = new Date().toISOString().slice(0, 7);

  return (
    <>
      <h1>Maintenance Cards &amp; Assignments</h1>
      <p className="lead">
        Create task cards and schedule monthly occurrences for your congregation or shared hall
        partners. <Link href="/workspace/hall">Back to Shared Hall</Link>.
      </p>

      <WorkspaceSubnav active="hall" />

      {(cardState.error || assignState.error) && (
        <div className="notice notice-error" role="alert">
          <p>{cardState.error?.message ?? assignState.error?.message}</p>
        </div>
      )}
      {cardState.result && (
        <div className="notice notice-ok" role="status">
          <p>Created maintenance task card.</p>
        </div>
      )}
      {assignState.result && (
        <div className="notice notice-ok" role="status">
          <p>Scheduled maintenance assignment.</p>
        </div>
      )}

      <section className="section">
        <h2>New maintenance task card</h2>
        <form className="card" action={createHallMaintenanceCard}>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="cardCode">Code</label>
              <input
                id="cardCode"
                name="code"
                type="text"
                required
                maxLength={32}
                placeholder="M-01"
              />
            </div>
            <div className="field">
              <label htmlFor="cardCategory">Category</label>
              <select id="cardCategory" name="category" defaultValue="general">
                <option value="general">General</option>
                <option value="electrical">Electrical</option>
                <option value="plumbing">Plumbing</option>
                <option value="hvac">HVAC</option>
                <option value="roof">Roof &amp; Exterior</option>
                <option value="safety">Safety</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="cardFreq">Frequency (months)</label>
              <input
                id="cardFreq"
                name="frequencyMonths"
                type="number"
                min={1}
                max={120}
                defaultValue={12}
              />
            </div>
          </div>
          <div className="field">
            <label htmlFor="cardTitle">Title</label>
            <input id="cardTitle" name="title" type="text" required maxLength={240} />
          </div>
          <div className="field">
            <label htmlFor="cardChecklist">Checklist items (one per line)</label>
            <textarea id="cardChecklist" name="checklistLines" rows={4} />
          </div>
          <div className="field">
            <label>
              <input type="checkbox" name="isHighRisk" value="1" /> High-risk task (working at
              height / electrical)
            </label>
          </div>
          <button type="submit" className="btn">
            Create task card
          </button>
        </form>
      </section>

      {cards.length > 0 && (
        <section className="section">
          <h2>Schedule an assignment</h2>
          <form className="card" action={createHallMaintenanceAssignment}>
            <div className="field-grid">
              <div className="field">
                <label htmlFor="asgCard">Task card</label>
                <select id="asgCard" name="bridgeCardId" required>
                  {cards.map((c) => (
                    <option key={c.bridgeCardId} value={c.bridgeCardId}>
                      {c.code} — {c.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="asgMonth">Month (YYYY-MM)</label>
                <input
                  id="asgMonth"
                  name="scheduledMonth"
                  type="month"
                  required
                  defaultValue={defaultMonth}
                />
              </div>
              <div className="field">
                <label htmlFor="asgDue">Due date (optional)</label>
                <input id="asgDue" name="dueDate" type="date" />
              </div>
              {activePeers.length > 0 && (
                <div className="field">
                  <label htmlFor="asgHolder">Assigned congregation (optional)</label>
                  <select id="asgHolder" name="holderPeerId" defaultValue="">
                    <option value="">Card default</option>
                    {activePeers.map((p) => (
                      <option key={p.peerId} value={p.peerId}>
                        {p.displayName} ({p.peerId})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            <button type="submit" className="btn">
              Schedule assignment
            </button>
          </form>
        </section>
      )}

      <section className="section">
        <h2>Task cards ({cards.length})</h2>
        {cards.length === 0 ? (
          <p className="eyebrow-note">No maintenance task cards yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Title</th>
                  <th>Category</th>
                  <th>Every</th>
                  <th>Risk</th>
                </tr>
              </thead>
              <tbody>
                {cards.map((c) => (
                  <tr key={c.bridgeCardId}>
                    <td>{c.code}</td>
                    <td>{c.title}</td>
                    <td>{c.category}</td>
                    <td>{c.frequencyMonths} mo</td>
                    <td>{c.isHighRisk ? "High" : "Standard"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="section">
        <h2>Recent assignments ({assignments.length})</h2>
        {assignments.length === 0 ? (
          <p className="eyebrow-note">No scheduled assignments yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Month</th>
                  <th>Code</th>
                  <th>Holder</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {assignments.map((a) => (
                  <tr key={a.bridgeAssignmentId}>
                    <td>{a.scheduledMonth}</td>
                    <td>{a.code}</td>
                    <td>{a.holderPeerId}</td>
                    <td>{a.status}</td>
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

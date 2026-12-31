import { Link, useFormState, type PageProps } from "spacepress/app";
import {
  assignHallDutyLocalGroup,
  createHallBridgePairingCode,
  joinHallBridge,
  reassignHallBridgeHolder,
  revokeHallBridgePeer,
  syncHallBridgeNow,
  syncHallRotaLink,
} from "../../../workspace-actions";

export const access = "admin";

export const metadata = {
  title: "Shared Kingdom Hall",
  description: "Link congregations sharing a Kingdom Hall for cleaning rotas and maintenance task cards.",
  robots: { index: false, follow: false },
};

export default async function WorkspaceHallPage({ db }: PageProps) {
  const pairingState = useFormState(createHallBridgePairingCode);
  const joinState = useFormState(joinHallBridge);
  const syncState = useFormState(syncHallBridgeNow);
  const rotaState = useFormState(syncHallRotaLink);
  const revokeState = useFormState(revokeHallBridgePeer);
  const dutyState = useFormState(assignHallDutyLocalGroup);
  const reassignState = useFormState(reassignHallBridgeHolder);

  const [peers, duties, cards, assignments] = await Promise.all([
    db.system.hall_bridge_peers.list({
      orderBy: { createdAt: "desc" },
      limit: 20,
      columns: {
        id: true,
        peerId: true,
        displayName: true,
        role: true,
        platform: true,
        hallName: true,
        lastSyncAt: true,
        revokedAt: true,
      },
    }),
    db.system.hall_bridge_duties.list({
      orderBy: { weekStart: "asc" },
      limit: 100,
      columns: {
        id: true,
        dutyKey: true,
        weekStart: true,
        duty: true,
        holderPeerId: true,
        localGroupLabel: true,
        rowVersion: true,
      },
    }),
    db.system.hall_bridge_cards.list({
      orderBy: { sortOrder: "asc" },
      limit: 100,
      columns: {
        id: true,
        bridgeCardId: true,
        code: true,
        title: true,
        defaultHolderPeerId: true,
        rowVersion: true,
        isHighRisk: true,
      },
    }),
    db.system.hall_bridge_assignments.list({
      orderBy: { scheduledMonth: "desc" },
      limit: 100,
      columns: {
        id: true,
        bridgeAssignmentId: true,
        code: true,
        scheduledMonth: true,
        holderPeerId: true,
        previousHolderPeerId: true,
        rowVersion: true,
        status: true,
      },
    }),
  ]);

  const activePeers = peers.filter((p) => !p.revokedAt);
  const pairingResult = pairingState.result;
  const syncResult = syncState.result;
  const rotaResult = rotaState.result;
  const joinResult = joinState.result;

  return (
    <>
      <h1>Shared Kingdom Hall</h1>
      <p className="lead">
        Link congregations that share this Kingdom Hall using{" "}
        <code>clm-hall-bridge/v1</code>. Cleaning rotas and maintenance task cards sync with zero
        publisher PII — group rosters and helper lists stay strictly local.
      </p>

      <nav className="subnav-pills" aria-label="Workspace sections">
        <Link className="pill-link" href="/workspace">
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
        <Link className="pill-link pill-link-active" href="/workspace/hall">
          Shared hall
        </Link>
        <Link className="pill-link" href="/workspace/import">
          Import
        </Link>
      </nav>

      {(pairingState.error ||
        joinState.error ||
        syncState.error ||
        rotaState.error ||
        revokeState.error ||
        dutyState.error ||
        reassignState.error) && (
        <div className="notice notice-error" role="alert">
          <p>
            {pairingState.error?.message ??
              joinState.error?.message ??
              syncState.error?.message ??
              rotaState.error?.message ??
              revokeState.error?.message ??
              dutyState.error?.message ??
              reassignState.error?.message}
          </p>
        </div>
      )}

      {joinResult && (
        <div className="notice notice-ok" role="status">
          <p>
            Joined <strong>{joinResult.hallName ?? ""}</strong> (host:{" "}
            <code>{joinResult.hostPeerId ?? ""}</code>). Tap <strong>Sync now</strong> below to
            pull the rota and shared cards.
          </p>
        </div>
      )}

      {syncResult && (
        <div className="notice notice-ok" role="status">
          <p>
            Synced with <code>{syncResult?.hostPeerId ?? ""}</code>:{" "}
            {syncResult?.applied ?? 0} updated, {syncResult?.skipped ?? 0} unchanged.
          </p>
        </div>
      )}

      {rotaResult && (
        <div className="notice notice-ok" role="status">
          <p>
            Pulled {rotaResult.applied ?? 0} cleaning/gardening duties from{" "}
            <strong>{rotaResult.congregation ?? ""}</strong> ({rotaResult.skipped ?? 0} unchanged).
          </p>
        </div>
      )}

      {pairingResult && (
        <section className="card card-highlight" role="status">
          <h3>One-time pairing code created</h3>
          <p className="eyebrow-note">
            Expires {pairingResult.expiresAt}. Share this once with the partner
            congregation&apos;s Coordinator — it cannot be retrieved again after leaving this page.
          </p>
          <p>
            <strong>Bridge endpoint:</strong> <code>{pairingResult.baseUrl}</code>
          </p>
          <textarea
            readOnly
            rows={5}
            className="mono-box"
            aria-label="Pairing payload JSON"
            defaultValue={pairingResult.pairingPayload}
          />
        </section>
      )}

      <section className="card section">
        <h2>Join a shared hall (partner)</h2>
        <p className="eyebrow-note">
          Paste the one-time pairing JSON from the Hall Host (WordPress or Spacefast). Once linked,
          changes sync automatically every 30 minutes or on demand.
        </p>
        <form action={joinHallBridge} className="form-stack">
          <label className="field">
            <span>Host pairing JSON</span>
            <textarea
              name="pairingPayload"
              rows={4}
              required
              placeholder='{"hostBaseUrl":"https://...","hostPeerId":"mhill","hallUid":"hall_mhill","token":"..."}'
            />
          </label>
          <label className="field">
            <span>This congregation&apos;s peer ID</span>
            <input name="partnerPeerId" type="text" required placeholder="ptn-south" />
          </label>
          <label className="field">
            <span>This congregation&apos;s name</span>
            <input name="partnerName" type="text" required placeholder="Ptn South" />
          </label>
          <button type="submit" className="button button-full">
            Join shared hall
          </button>
        </form>
      </section>

      <section className="card section">
        <h2>Quick sync: WordPress view-only rota link</h2>
        <p className="eyebrow-note">
          Pull 26 weeks of cleaning &amp; gardening from a WordPress congregation&apos;s existing{" "}
          <code>/clm/hall-rota/#k=...</code> link right away (no plugin upgrade needed).
        </p>
        <form action={syncHallRotaLink} className="form-stack">
          <label className="field">
            <span>View-only rota URL</span>
            <input
              name="rotaLinkUrl"
              type="url"
              required
              placeholder="https://mhill.example.org/clm/hall-rota/#k=..."
            />
          </label>
          <button type="submit" className="button button-secondary button-full">
            Pull rota now
          </button>
        </form>
      </section>

      <section className="card section">
        <h2>Pair a partner congregation (host)</h2>
        <p className="eyebrow-note">
          Generate a 15-minute single-use code so another congregation (WordPress or Spacefast) can
          link to this hall.
        </p>
        <form action={createHallBridgePairingCode} className="form-stack">
          <label className="field">
            <span>Kingdom Hall name</span>
            <input name="hallName" type="text" required placeholder="Mhill Kingdom Hall" />
          </label>
          <label className="field">
            <span>This congregation&apos;s peer ID</span>
            <input name="hostPeerId" type="text" required placeholder="mhill" />
          </label>
          <label className="field">
            <span>Hall ID (optional)</span>
            <input name="hallUid" type="text" placeholder="hall_mhill" />
          </label>
          <button type="submit" className="button button-full">
            Generate pairing code
          </button>
        </form>
      </section>

      <section className="card section">
        <h2>Linked congregations ({activePeers.length})</h2>
        {activePeers.length === 0 ? (
          <p className="eyebrow-note">No linked congregations yet.</p>
        ) : (
          <div className="card-list">
            {activePeers.map((peer) => (
              <div key={peer.id} className="card">
                <div className="card-header">
                  <div>
                    <strong>{peer.displayName}</strong> <code>{peer.peerId}</code>
                    <p className="eyebrow-note">
                      {peer.role} · {peer.platform} · {peer.hallName}
                      {peer.lastSyncAt ? ` · synced ${peer.lastSyncAt}` : ""}
                    </p>
                  </div>
                  <span className="status-pill status-ok">Active</span>
                </div>
                {peer.role === "host" && (
                  <form action={syncHallBridgeNow} className="form-stack">
                    <input type="hidden" name="hostPeerId" value={peer.peerId} />
                    <button type="submit" className="button button-secondary button-full">
                      Sync now
                    </button>
                  </form>
                )}
                <form action={revokeHallBridgePeer}>
                  <input type="hidden" name="peerId" value={peer.peerId} />
                  <button type="submit" className="button button-danger button-full">
                    Disconnect
                  </button>
                </form>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card section">
        <h2>Cleaning &amp; gardening rota ({duties.length})</h2>
        <p className="eyebrow-note">
          Assign your own field-service group label locally — it never leaves this congregation.
        </p>
        {duties.length === 0 ? (
          <p className="eyebrow-note">No synced cleaning or gardening weeks yet.</p>
        ) : (
          <div className="card-list">
            {duties.map((duty) => (
              <div key={duty.id} className="card">
                <div className="card-header">
                  <div>
                    <strong>
                      {duty.weekStart} · {duty.duty}
                    </strong>
                    <p className="eyebrow-note">
                      Holder: <code>{duty.holderPeerId}</code> · v{duty.rowVersion}
                      {duty.localGroupLabel ? ` · Local: ${duty.localGroupLabel}` : ""}
                    </p>
                  </div>
                </div>
                <form action={assignHallDutyLocalGroup} className="form-stack">
                  <input type="hidden" name="dutyKey" value={duty.dutyKey} />
                  <input type="hidden" name="hallUid" value={duty.hallUid} />
                  <label className="field">
                    <span>Local group</span>
                    <input
                      name="localGroupLabel"
                      type="text"
                      defaultValue={duty.localGroupLabel ?? ""}
                      placeholder="Group 1"
                    />
                  </label>
                  <button type="submit" className="button button-secondary button-full">
                    Save local group
                  </button>
                </form>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card section">
        <h2>Shared maintenance task cards ({cards.length})</h2>
        {cards.length === 0 ? (
          <p className="eyebrow-note">No synced maintenance task cards yet.</p>
        ) : (
          <div className="card-list">
            {cards.map((card) => (
              <div key={card.id} className="card">
                <div className="card-header">
                  <div>
                    <strong>
                      {card.code} — {card.title}
                    </strong>
                    <p className="eyebrow-note">
                      Default holder: <code>{card.defaultHolderPeerId}</code> · v{card.rowVersion}
                    </p>
                  </div>
                  {card.isHighRisk && <span className="status-pill status-warn">High risk</span>}
                </div>
                <form action={reassignHallBridgeHolder} className="form-stack">
                  <input type="hidden" name="resourceKind" value="card" />
                  <input type="hidden" name="bridgeId" value={card.bridgeCardId} />
                  <label className="field">
                    <span>Default congregation peer ID</span>
                    <input
                      name="newHolderPeerId"
                      type="text"
                      defaultValue={card.defaultHolderPeerId}
                      placeholder="peer-id"
                    />
                  </label>
                  <button type="submit" className="button button-secondary button-full">
                    Reassign default holder
                  </button>
                </form>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card section">
        <h2>Scheduled maintenance occurrences ({assignments.length})</h2>
        {assignments.length === 0 ? (
          <p className="eyebrow-note">No synced maintenance occurrences yet.</p>
        ) : (
          <div className="card-list">
            {assignments.map((item) => (
              <div key={item.id} className="card">
                <div className="card-header">
                  <div>
                    <strong>
                      {item.code} · {item.scheduledMonth}
                    </strong>
                    <p className="eyebrow-note">
                      Holder: <code>{item.holderPeerId}</code>
                      {item.previousHolderPeerId ? ` (was ${item.previousHolderPeerId})` : ""} · v
                      {item.rowVersion}
                    </p>
                  </div>
                  <span className="status-pill status-ok">{item.status}</span>
                </div>
                <form action={reassignHallBridgeHolder} className="form-stack">
                  <input type="hidden" name="resourceKind" value="assignment" />
                  <input type="hidden" name="bridgeId" value={item.bridgeAssignmentId} />
                  <label className="field">
                    <span>Assigned congregation peer ID</span>
                    <input
                      name="newHolderPeerId"
                      type="text"
                      defaultValue={item.holderPeerId}
                      placeholder="peer-id"
                    />
                  </label>
                  <button type="submit" className="button button-secondary button-full">
                    Reassign occurrence
                  </button>
                </form>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

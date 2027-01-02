import { ActionNotice } from "../../../components/ActionNotice";
import { AppShell } from "../../../components/AppShell";
import { StatusResultCard } from "../../../components/StatusResultCard";
import { WorkspaceSubnav } from "../../../components/WorkspaceSubnav";
import { Link, useFormState, type PageProps } from "spacepress/app";
import {
  assignHallDutyLocalGroup,
  createHallBridgePairingCode,
  createOrRotateHallRotaLink,
  disableHallRotaLink,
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

export default async function WorkspaceHallPage({ db, user }: PageProps) {
  const pairingState = useFormState(createHallBridgePairingCode);
  const joinState = useFormState(joinHallBridge);
  const syncState = useFormState(syncHallBridgeNow);
  const rotaState = useFormState(syncHallRotaLink);
  const rotaCreateState = useFormState(createOrRotateHallRotaLink);
  const rotaDisableState = useFormState(disableHallRotaLink);
  const revokeState = useFormState(revokeHallBridgePeer);
  const dutyState = useFormState(assignHallDutyLocalGroup);
  const reassignState = useFormState(reassignHallBridgeHolder);

  const [hallBridgeBatch, rotaLinkRows] = await Promise.all([
    Promise.all([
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
          hallUid: true,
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
    ]),
    db.system.hall_rota_links.list({
      where: { singletonKey: "default" },
      limit: 1,
      columns: {
        id: true,
        singletonKey: true,
        updatedAt: true,
      },
    }),
  ]);
  const [peers, duties, cards, assignments] = hallBridgeBatch;
  const activeRotaLink = rotaLinkRows[0];

  const activePeers = peers.filter((p) => !p.revokedAt);
  const pairingResult = pairingState.result as {
    hallName?: string;
    hostPeerId?: string;
    baseUrl?: string;
    pairingPayload?: string;
    token?: string;
    expiresAt?: string;
  } | null;
  const syncResult = syncState.result as {
    hostPeerId?: string;
    applied?: number;
    skipped?: number;
  } | null;
  const rotaResult = rotaState.result as {
    applied?: number;
    skipped?: number;
    congregation?: string;
  } | null;
  const rotaCreateResult = rotaCreateState.result as {
    rotated?: boolean;
    key?: string;
    rotaUrl?: string;
    endpointUrl?: string;
    updatedAt?: string;
  } | null;
  const rotaDisableResult = rotaDisableState.result as {
    disabled?: boolean;
  } | null;
  const joinResult = joinState.result as {
    hallName?: string;
    hostPeerId?: string;
  } | null;
  const revokeResult = revokeState.result as {
    peerId?: string;
  } | null;
  const dutyResult = dutyState.result as {
    dutyKey?: string;
    localGroupLabel?: string | null;
  } | null;
  const reassignResult = reassignState.result as {
    resourceKind?: string;
    holderPeerId?: string;
  } | null;
  const errorMessage =
    pairingState.error?.message ??
    joinState.error?.message ??
    syncState.error?.message ??
    rotaState.error?.message ??
    rotaCreateState.error?.message ??
    rotaDisableState.error?.message ??
    revokeState.error?.message ??
    dutyState.error?.message ??
    reassignState.error?.message;

  return (
    <AppShell currentPath="/workspace/hall" user={user}>
      <h1>Shared Kingdom Hall</h1>
      <p className="lead">
        Link congregations that share this Kingdom Hall using{" "}
        <code>clm-hall-bridge/v1</code>. Cleaning rotas and maintenance task cards sync with zero
        publisher PII — group rosters and helper lists stay strictly local.
      </p>

      <WorkspaceSubnav active="hall" />
      <p style={{ marginBottom: "1rem" }}>
        <Link className="btn btn-secondary" href="/workspace/hall/cards">
          Manage maintenance cards &amp; assignments
        </Link>
      </p>

      {errorMessage && <ActionNotice variant="error" message={errorMessage} />}

      {rotaDisableResult && rotaDisableResult.disabled && (
        <ActionNotice
          variant="ok"
          message="View-only hall rota link turned off. Previous links no longer work."
        />
      )}

      {revokeResult && (
        <ActionNotice
          variant="ok"
          message={
            revokeResult.peerId
              ? `Disconnected hall bridge peer ${revokeResult.peerId}.`
              : "Hall bridge peer disconnected."
          }
        />
      )}

      {dutyResult && (
        <ActionNotice
          variant="ok"
          message={
            dutyResult.localGroupLabel
              ? `Saved local group ${dutyResult.localGroupLabel}.`
              : "Cleared local group assignment."
          }
        />
      )}

      {reassignResult && (
        <ActionNotice
          variant="ok"
          message={
            reassignResult.holderPeerId
              ? `Reassigned hall duty holder to ${reassignResult.holderPeerId}.`
              : "Hall duty holder reassigned."
          }
        />
      )}

      {rotaCreateResult && (
        <StatusResultCard
          headingId="hall-rota-link-result-heading"
          title={
            rotaCreateResult.rotated
              ? "View-only hall rota link rotated"
              : "View-only hall rota link created"
          }
          statusSummary={
            rotaCreateResult.rotated
              ? "View-only hall rota link rotated. Copy the link below before leaving this page."
              : "View-only hall rota link created. Copy the link below before leaving this page."
          }
        >
          <p className="eyebrow-note">
            Copy this link now — it is stored only as a cryptographic hash and cannot be shown again
            after you leave this page.
          </p>
          <p>
            <strong>Link:</strong>{" "}
            <code>{rotaCreateResult.rotaUrl ?? ""}</code>
          </p>
          <p>
            <strong>One-time key:</strong>{" "}
            <code>{rotaCreateResult.key ?? ""}</code>
          </p>
          <p>
            <strong>API endpoint:</strong>{" "}
            <code>{rotaCreateResult.endpointUrl ?? ""}</code>
          </p>
        </StatusResultCard>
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
        <StatusResultCard
          headingId="hall-pairing-result-heading"
          title="One-time pairing code created"
          statusSummary={
            pairingResult.expiresAt
              ? `One-time hall pairing code created. Expires ${pairingResult.expiresAt}.`
              : "One-time hall pairing code created."
          }
        >
          <p className="eyebrow-note">
            Share this once with the partner congregation&apos;s Coordinator — it cannot be
            retrieved again after leaving this page.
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
        </StatusResultCard>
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
              placeholder='{"hostBaseUrl":"https://...","hostPeerId":"riverside","hallUid":"hall_riverside","token":"..."}'
            />
          </label>
          <label className="field">
            <span>This congregation&apos;s peer ID</span>
            <input name="partnerPeerId" type="text" required placeholder="lakeside-south" />
          </label>
          <label className="field">
            <span>This congregation&apos;s name</span>
            <input name="partnerName" type="text" required placeholder="Lakeside South" />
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
              placeholder="https://riverside.example.org/clm/hall-rota/#k=..."
            />
          </label>
          <button type="submit" className="button button-secondary button-full">
            Pull rota now
          </button>
        </form>
      </section>

      <section className="card section">
        <div className="card-header">
          <div>
            <h2>View-only hall rota link</h2>
            <p className="eyebrow-note">
              Share a read-only 26-week cleaning &amp; gardening rota link served by{" "}
              <code>POST /clm-mobile/v1/hall-rota</code>. Only a one-way digest is stored; rotating
              or turning off the link invalidates previous keys immediately.
            </p>
          </div>
          <span className={activeRotaLink ? "status-pill status-ok" : "status-pill"}>
            {activeRotaLink ? "Active" : "Off"}
          </span>
        </div>
        {activeRotaLink && (
          <p className="eyebrow-note">
            Last updated: <strong>{activeRotaLink.updatedAt}</strong>
          </p>
        )}
        <form action={createOrRotateHallRotaLink} className="form-stack">
          <button type="submit" className="button button-full">
            {activeRotaLink ? "Rotate view-only link" : "Create view-only link"}
          </button>
        </form>
        {activeRotaLink && (
          <form action={disableHallRotaLink} className="form-stack">
            <button type="submit" className="button button-danger button-full">
              Turn off link
            </button>
          </form>
        )}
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
            <input name="hallName" type="text" required placeholder="Riverside Kingdom Hall" />
          </label>
          <label className="field">
            <span>This congregation&apos;s peer ID</span>
            <input name="hostPeerId" type="text" required placeholder="riverside" />
          </label>
          <label className="field">
            <span>Hall ID (optional)</span>
            <input name="hallUid" type="text" placeholder="hall_riverside" />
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
    </AppShell>
  );
}

import { StatusResultCard } from "../../../components/StatusResultCard";
import { WorkspaceSubnav } from "../../../components/WorkspaceSubnav";
import { Link, useFormState, type PageProps } from "spacepress/app";
import { home_url } from "spacepress/server/wp";
import {
  indexParticipantsById,
  lookupParticipantDisplayName,
} from "../../../lib/participant-lookup";
import {
  createMobilePairingCode,
  revokeMobileDevice,
  revokePairingCode,
} from "../../../workspace-actions";

export const access = "admin";

export const metadata = {
  title: "Mobile devices",
  description:
    "Pair existing Android and iPhone/iPad Congregation Assistant apps over /clm-mobile/v1.",
  robots: { index: false, follow: false },
};

export default async function WorkspaceDevicesPage({ db }: PageProps) {
  const pairState = useFormState(createMobilePairingCode);
  const revokeGrantState = useFormState(revokePairingCode);
  const revokeDeviceState = useFormState(revokeMobileDevice);

  const [participants, grants, devices] = await Promise.all([
    db.participants.list({ where: { active: true }, orderBy: { displayName: "asc" }, limit: 200 }),
    db.mobile_pairing_grants.list({ orderBy: { createdAt: "desc" }, limit: 50 }),
    db.mobile_devices.list({ orderBy: { createdAt: "desc" }, limit: 50 }),
  ]);

  const participantsById = indexParticipantsById(participants);
  const waitingGrants = grants.filter((g) => !g.consumedAt && !g.revokedAt);
  const activeDevices = devices.filter((d) => !d.revokedAt);
  const mobileServerUrl = `${String(home_url("")).replace(/\/+$/, "")}/clm-mobile/v1`;

  return (
    <>
      <h1>Mobile devices</h1>
      <p className="lead">
        Pair your existing Android or iPhone/iPad Congregation Assistant app straight to this
        backend. One-time codes are stored only as keyed HMAC-SHA256 digests.
      </p>

      <WorkspaceSubnav active="devices" />

      <section className="section">
        <h2>Server address</h2>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable mono-box must be keyboard focusable */}
        {/* biome-ignore lint/a11y/useSemanticElements: mono-box uses region role for scrollable accessible name */}
        <div className="mono-box" tabIndex={0} role="region" aria-label="Mobile API server address">
          {mobileServerUrl}
        </div>
        <p className="eyebrow-note">
          Android pairing accepts any HTTPS URL ending in <code>/clm-mobile/v1</code> with contract
          version <code>2</code> and canonical P-256 device keys.
        </p>
      </section>

      {pairState.result && (
        <StatusResultCard
          headingId="pairing-code-result-heading"
          title="One-time pairing code created (shown once)"
          statusSummary={`One-time pairing code created for ${pairState.result.participantName} (${pairState.result.clientType} · ${pairState.result.mode}). Expires ${pairState.result.expiresAt}.`}
        >
          {pairState.result.qrDataUri !== "" ? (
            <div className="qr-frame">
              <img
                src={pairState.result.qrDataUri}
                width={280}
                height={280}
                alt="Scan this pairing QR code with the Congregation Assistant Android app"
              />
            </div>
          ) : (
            <p className="eyebrow-note">
              Enter the server address and 43-character code below in the iPhone / iPad web app.
            </p>
          )}
          <details className="qr-details">
            <summary>Manual setup details (code &amp; JSON payload)</summary>
            <p className="eyebrow-note">Server address:</p>
            {/* biome-ignore lint/a11y/useSemanticElements: mono-box uses region role for scrollable accessible name */}
            <div
              className="mono-box"
              // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable mono-box must be keyboard focusable
              tabIndex={0}
              role="region"
              aria-label="Pairing server address"
            >
              {pairState.result.serverUrl}
            </div>
            <p className="eyebrow-note">43-character pairing code:</p>
            {/* biome-ignore lint/a11y/useSemanticElements: mono-box uses region role for scrollable accessible name */}
            <div
              className="mono-box"
              // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable mono-box must be keyboard focusable
              tabIndex={0}
              role="region"
              aria-label="43-character pairing code"
            >
              {pairState.result.pairingCode}
            </div>
            <p className="eyebrow-note">QR payload JSON (contract v2):</p>
            {/* biome-ignore lint/a11y/useSemanticElements: mono-box uses region role for scrollable accessible name */}
            <div
              className="mono-box"
              // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable mono-box must be keyboard focusable
              tabIndex={0}
              role="region"
              aria-label="QR payload JSON (contract v2)"
            >
              {pairState.result.qrPayload}
            </div>
          </details>
        </StatusResultCard>
      )}
      {pairState.error && (
        <div className="notice notice-error" role="alert">
          <p>{pairState.error.message}</p>
        </div>
      )}
      {revokeGrantState.error && (
        <div className="notice notice-error" role="alert">
          <p>{revokeGrantState.error.message}</p>
        </div>
      )}
      {revokeDeviceState.error && (
        <div className="notice notice-error" role="alert">
          <p>{revokeDeviceState.error.message}</p>
        </div>
      )}

      <section className="section">
        <h2>Create one-time pairing code</h2>
        {participants.length === 0 ? (
          <p>
            Add at least one active person in <Link href="/workspace">People &amp; settings</Link>{" "}
            before issuing a pairing code.
          </p>
        ) : (
          <form className="card" action={createMobilePairingCode}>
            <div className="field-grid">
              <div className="field">
                <label htmlFor="participantId">Person</label>
                <select id="participantId" name="participantId" required>
                  {participants.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.displayName} ({p.roleKind.replaceAll("_", " ")})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="clientType">Device type</label>
                <select id="clientType" name="clientType" defaultValue="android">
                  <option value="android">Android app</option>
                  <option value="web">iPhone / iPad web app</option>
                </select>
              </div>
            </div>
            <button className="button button-full" type="submit">
              Create one-time code
            </button>
          </form>
        )}
      </section>

      <section className="section">
        <h2>Waiting codes ({waitingGrants.length})</h2>
        {waitingGrants.length === 0 ? (
          <p>No unused pairing codes waiting.</p>
        ) : (
          <div className="card-list">
            {waitingGrants.map((g) => {
              const participantName =
                lookupParticipantDisplayName(participantsById, g.participantId) ??
                `Participant #${g.participantId}`;
              return (
                <article className="card" key={g.id}>
                  <div className="card-header">
                    <h3>{participantName}</h3>
                    <span className="status-pill status-warn">
                      {g.clientType} · {g.mode}
                    </span>
                  </div>
                  <p className="eyebrow-note">Expires {g.expiresAt}</p>
                  <form action={revokePairingCode}>
                    <input type="hidden" name="grantId" value={String(g.id)} />
                    <button className="button button-danger button-full" type="submit">
                      Revoke code
                      <span className="sr-only"> for {participantName}</span>
                    </button>
                  </form>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="section">
        <h2>Connected devices ({activeDevices.length})</h2>
        {activeDevices.length === 0 ? (
          <p>No devices connected yet.</p>
        ) : (
          <div className="card-list">
            {activeDevices.map((d) => (
              <article className="card" key={d.id}>
                <div className="card-header">
                  <h3>{d.deviceName}</h3>
                  <span className="status-pill status-ok">
                    {d.platform} · {d.mode}
                  </span>
                </div>
                <p className="eyebrow-note">
                  {lookupParticipantDisplayName(participantsById, d.participantId) ??
                    `Participant #${d.participantId}`}{" "}
                  · app {d.appVersion}
                  {d.lastSeenAt ? ` · last seen ${d.lastSeenAt}` : ""}
                </p>
                <form action={revokeMobileDevice}>
                  <input type="hidden" name="deviceId" value={String(d.id)} />
                  <button className="button button-danger button-full" type="submit">
                    Disconnect device
                    <span className="sr-only"> {d.deviceName}</span>
                  </button>
                </form>
              </article>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

import { AppShell } from "../../../components/AppShell";
import { useFormState, type PageProps } from "spacepress/app";
import { WorkspaceSubnav } from "../../../components/WorkspaceSubnav";
import { exportMigrationBundle } from "../../../workspace-actions";

export const access = "admin";

export const metadata = {
  title: "Export congregation backup",
  description: "Export an encrypted clm-migration-v1 backup envelope for WordPress or another Spacefast Space.",
  robots: { index: false, follow: false },
};

export default function WorkspaceExportPage({ user }: PageProps) {
  const exportState = useFormState(exportMigrationBundle);

  return (
    <AppShell currentPath="/workspace/export" user={user}>
      <h1>Export congregation backup</h1>
      <p className="lead">
        Generate an encrypted <code>clm-migration-v1</code> envelope (HKDF-SHA256 + AES-256-GCM)
        compatible with both Spacefast <code>/workspace/import</code> and the WordPress plugin.
        Revoked devices, raw tokens, nonces, and passwords are never included.
      </p>

      <WorkspaceSubnav active="export" />

      <section className="section">
        <form className="card" action={exportMigrationBundle}>
          <div className="field">
            <label htmlFor="exportTransferKey">Optional 32-byte transfer key (hex or base64)</label>
            <input
              id="exportTransferKey"
              name="transferKey"
              type="text"
              autoComplete="off"
              placeholder="Leave blank to generate a fresh 32-byte key"
            />
          </div>
          <button className="btn" type="submit" disabled={exportState.pending}>
            {exportState.pending ? "Encrypting backup..." : "Generate encrypted backup"}
          </button>
          {exportState.error && (
            <p className="form-error" role="alert">
              {exportState.error.message}
            </p>
          )}
        </form>
      </section>

      {exportState.result && (
        <section className="section">
          <div className="card">
            <h2>Backup ready ({exportState.result.exportedAt})</h2>
            <p>
              Exported <strong>{exportState.result.counts.participants}</strong> participants,{" "}
              <strong>{exportState.result.counts.meetingWeeks}</strong> weeks,{" "}
              <strong>{exportState.result.counts.meetingParts}</strong> parts, and{" "}
              <strong>{exportState.result.counts.mobileDevices}</strong> active paired devices
              (skipped {exportState.result.counts.skippedRevokedDevices} revoked).
            </p>
            <div className="field">
              <label htmlFor="exportKeyOut">
                Transfer key {exportState.result.generatedKey ? "(freshly generated — save separately)" : ""}
              </label>
              <input id="exportKeyOut" type="text" readOnly value={exportState.result.transferKey} />
            </div>
            <div className="field">
              <label htmlFor="exportEnvelopeOut">Encrypted clm-migration-v1 JSON envelope</label>
              <textarea
                id="exportEnvelopeOut"
                rows={10}
                readOnly
                value={exportState.result.envelopeJson}
              />
            </div>
            {exportState.result.deferredModules.length > 0 && (
              <div>
                <h3>Additional module counts recorded in manifest</h3>
                <ul>
                  {exportState.result.deferredModules.map((item) => (
                    <li key={item.module}>
                      <code>{item.module}</code>: {item.count}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </section>
      )}
    </AppShell>
  );
}

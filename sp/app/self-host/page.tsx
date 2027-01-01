import { Link } from "spacepress/app";

export const metadata = {
  title: "Self-hosting on WordPress",
  description:
    "How a single congregation can download, verify, and self-host Congregation Assistant Platform on WordPress.",
};

export default function SelfHostPage() {
  return (
    <>
      <h1>Self-hosting on WordPress</h1>
      <p className="lead">
        Congregations that prefer to manage their own server do not need a hosted Spacefast account.
        The same SpacePress codebase compiles to standard PHP 8 WordPress plugins.
      </p>

      <section className="section">
        <h2>Server requirements</h2>
        <ul className="steps-list">
          <li>WordPress 7.2 or newer with HTTPS and pretty permalinks enabled</li>
          <li>
            PHP 8.5 or newer with <code>zip</code>, <code>openssl</code>, <code>mbstring</code>, and{" "}
            <code>ctype</code> extensions
          </li>
          <li>
            MySQL 8.0+, MariaDB 10.11+, or SQLite 3.37+ (InnoDB and utf8mb4 for MySQL/MariaDB)
          </li>
          <li>
            Two distinct 32-byte server environment variables: <code>CLM_DATA_KEY</code> and{" "}
            <code>CLM_TOKEN_KEY</code>
          </li>
        </ul>
      </section>

      <section className="section">
        <h2>Download and verify the release bundle</h2>
        <p>
          Download the latest prebuilt WordPress plugin bundle from{" "}
          <a
            href="https://github.com/joashrajin/congregation-assistant-platform/releases/latest"
            target="_blank"
            rel="noopener noreferrer"
          >
            GitHub Releases
          </a>
          . Each release includes all four standalone plugin archives (
          <code>spacepress-app-congregation-assistant.zip</code>,{" "}
          <code>spacepress-runtime.zip</code>, <code>spacepress-admin.zip</code>, and{" "}
          <code>spacepress-identity.zip</code>) along with <code>SHA256SUMS.txt</code>.
        </p>
        <p>
          Verify the SHA-256 checksums and GitHub build provenance attestations before installing:
        </p>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable code region must be keyboard focusable */}
        {/* biome-ignore lint/a11y/useSemanticElements: pre needs region role for scrollable accessible name */}
        <pre tabIndex={0} role="region" aria-label="Release verification commands">
          <code>{`sha256sum -c SHA256SUMS.txt
for file in spacepress-*.zip SHA256SUMS.txt; do
  gh attestation verify "$file" --repo joashrajin/congregation-assistant-platform
done`}</code>
        </pre>
        <p>
          Install the four verified plugin ZIP archives into your WordPress site’s{" "}
          <code>wp-content/plugins/</code> directory and activate them via{" "}
          <code>wp plugin activate</code> with <code>--context=cli</code>.
        </p>
      </section>

      <section className="section">
        <h2>Optional: build from source</h2>
        <p>
          If you prefer to compile the plugins locally instead of downloading a GitHub Release,
          clone the repository, install dependencies, and run the SpacePress build:
        </p>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable code region must be keyboard focusable */}
        {/* biome-ignore lint/a11y/useSemanticElements: pre needs region role for scrollable accessible name */}
        <pre tabIndex={0} role="region" aria-label="Build commands">
          <code>{`npm install
npm run check
npm run wp:build`}</code>
        </pre>
        <p>
          Deploy the generated plugin archives or directories from{" "}
          <code>sp/dist/wp-content/plugins/</code> into your WordPress site’s{" "}
          <code>wp-content/plugins/</code> directory and activate them via{" "}
          <code>wp plugin activate</code> with <code>--context=cli</code>.
        </p>
      </section>

      <section className="section">
        <h2>Generate runtime encryption keys</h2>
        <p>
          Generate two separate 32-byte random keys and provide them outside the database via your
          server environment or hosting panel. The platform refuses to accept applications or run
          encryption when keys are missing, malformed, or identical.
        </p>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable code region must be keyboard focusable */}
        {/* biome-ignore lint/a11y/useSemanticElements: pre needs region role for scrollable accessible name */}
        <pre tabIndex={0} role="region" aria-label="Encryption key generation commands">
          <code>{`openssl rand -hex 32   # CLM_DATA_KEY
openssl rand -hex 32   # CLM_TOKEN_KEY`}</code>
        </pre>
      </section>

      <section className="section">
        <h2>Need the existing congregation plugin?</h2>
        <p>
          While the SpacePress platform is built out across milestones, single congregations running
          today continue using the existing WordPress plugin and paired Android app. When you are
          ready for a hosted workspace instead, apply through the portal.
        </p>
        <div className="actions">
          <Link className="button" href="/apply">
            Apply for a hosted workspace
          </Link>
        </div>
      </section>
    </>
  );
}

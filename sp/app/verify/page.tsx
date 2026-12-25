import { f } from "spacepress";
import { Link, notFound, useFormState, type PageProps } from "spacepress/app";
import { verifyApplicationEmail } from "../../actions";
import { isPlatformMode } from "../../lib/app-mode";

export const metadata = {
  title: "Verify application email",
  description: "Confirm your email address to move your congregation application to review.",
  robots: { index: false, follow: false },
};

export const search = {
  token: f.text().optional(),
};

export default function VerifyPage({ search: query }: PageProps<"verify", { token?: string }>) {
  if (!isPlatformMode()) {
    notFound();
  }
  const state = useFormState(verifyApplicationEmail);
  const prefilled = (query.token ?? state.values.token ?? "").trim();

  return (
    <>
      <h1>Verify application email</h1>
      <p className="lead">
        Select <strong>Confirm verification</strong> below to verify your email address and move
        your congregation application into the operator review queue.
      </p>

      {state.result && (
        <div className="notice notice-ok" role="status">
          <p>
            <strong>Email verified.</strong> The application for{" "}
            <strong>{state.result.congregationName}</strong> (
            <code>{state.result.requestedSlug}</code>) is now waiting for operator review.
          </p>
          <p className="actions">
            <Link className="button button-secondary" href="/">
              Return to overview
            </Link>
          </p>
        </div>
      )}

      {state.error && (
        <div className="notice notice-error" role="alert">
          <p>{state.error.message}</p>
        </div>
      )}

      {!state.result && (
        <form className="form-stack" action={verifyApplicationEmail}>
          {prefilled !== "" ? (
            <>
              <input type="hidden" name="token" value={prefilled} />
              <div className="notice">
                <p>
                  A verification token is ready from your link. Verification runs only when you
                  click the button below, preventing automated email scanners from using the link
                  early.
                </p>
              </div>
            </>
          ) : (
            <div className="field">
              <label htmlFor="token">Verification token</label>
              <input
                id="token"
                name="token"
                type="text"
                required
                maxLength={200}
                autoComplete="off"
                spellCheck={false}
              />
              <p className="field-hint">
                Open the link sent to your email address, or paste the token value here.
              </p>
            </div>
          )}

          <div className="actions">
            <button className="button" type="submit">
              Confirm verification
            </button>
          </div>
        </form>
      )}
    </>
  );
}

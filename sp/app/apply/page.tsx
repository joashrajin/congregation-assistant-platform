import { notFound, useFormState } from "spacepress/app";
import { submitApplication } from "../../actions";
import { isPlatformMode } from "../../lib/app-mode";
import { AGREEMENT_VERSION } from "../../lib/validation";

export const metadata = {
  title: "Apply for a congregation workspace",
  description:
    "Submit a Coordinator or Secretary request for an isolated Congregation Assistant workspace.",
};

export default function ApplyPage() {
  if (!isPlatformMode()) {
    notFound();
  }
  const state = useFormState(submitApplication);
  const v = state.values;
  const nameErr = state.error ? state.error.fields.congregationName : undefined;
  const slugErr = state.error ? state.error.fields.requestedSlug : undefined;

  return (
    <>
      <h1>Apply for a congregation workspace</h1>
      <p className="lead">
        Complete this form as the Coordinator or Secretary of your congregation. After submitting,
        confirm your email address to move the request into the review queue.
      </p>

      {state.result && (
        <div className="notice notice-ok" role="status">
          <p>
            <strong>Application received (Ref #{state.result.applicationRef}).</strong> We sent a
            verification link for <code>{state.result.requestedSlug}</code>. Open that link within
            24 hours and confirm your email address to finish submitting.
          </p>
        </div>
      )}

      {state.error && (
        <div className="notice notice-error" role="alert">
          <p>{state.error.message}</p>
        </div>
      )}

      <form className="form-stack" action={submitApplication}>
        <fieldset className="fieldset">
          <legend>Congregation details</legend>
          <div className="field">
            <label htmlFor="congregationName">Congregation name</label>
            <input
              id="congregationName"
              name="congregationName"
              type="text"
              required
              minLength={2}
              maxLength={120}
              defaultValue={v.congregationName ?? ""}
              aria-describedby={nameErr ? "err-congregationName" : undefined}
            />
            {nameErr && (
              <p className="field-hint" id="err-congregationName">
                {nameErr}
              </p>
            )}
          </div>

          <div className="field">
            <label htmlFor="requestedSlug">Requested address slug</label>
            <input
              id="requestedSlug"
              name="requestedSlug"
              type="text"
              required
              minLength={3}
              maxLength={48}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              defaultValue={v.requestedSlug ?? ""}
              aria-describedby="hint-requestedSlug"
            />
            <p className="field-hint" id="hint-requestedSlug">
              3 to 48 lowercase letters, numbers, or single hyphens (for example,{" "}
              <code>central-durban</code>).
              {slugErr ? ` ${slugErr}` : ""}
            </p>
          </div>

          <div className="field-grid">
            <div className="field">
              <label htmlFor="country">Country</label>
              <input
                id="country"
                name="country"
                type="text"
                required
                minLength={2}
                maxLength={80}
                autoComplete="country-name"
                defaultValue={v.country ?? ""}
              />
            </div>

            <div className="field">
              <label htmlFor="timezone">IANA timezone</label>
              <input
                id="timezone"
                name="timezone"
                type="text"
                required
                minLength={2}
                maxLength={64}
                defaultValue={v.timezone ?? ""}
                aria-describedby="hint-timezone"
              />
              <p className="field-hint" id="hint-timezone">
                Example: <code>Africa/Johannesburg</code>, <code>Europe/London</code>, or{" "}
                <code>UTC</code>.
              </p>
            </div>
          </div>
        </fieldset>

        <fieldset className="fieldset">
          <legend>Applicant details</legend>
          <div className="field">
            <label htmlFor="applicantRole">Your role</label>
            <select
              id="applicantRole"
              name="applicantRole"
              required
              defaultValue={v.applicantRole ?? "coordinator"}
            >
              <option value="coordinator">Coordinator</option>
              <option value="secretary">Secretary</option>
            </select>
          </div>

          <div className="field-grid">
            <div className="field">
              <label htmlFor="applicantName">Your full name</label>
              <input
                id="applicantName"
                name="applicantName"
                type="text"
                required
                minLength={2}
                maxLength={120}
                autoComplete="name"
                defaultValue={v.applicantName ?? ""}
              />
            </div>

            <div className="field">
              <label htmlFor="applicantEmail">Your email address</label>
              <input
                id="applicantEmail"
                name="applicantEmail"
                type="email"
                required
                maxLength={160}
                autoComplete="email"
                inputMode="email"
                defaultValue={v.applicantEmail ?? ""}
              />
            </div>
          </div>
        </fieldset>

        <fieldset className="fieldset">
          <legend>Coordinator contact (required if you are applying as Secretary)</legend>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="coordinatorName">Coordinator full name</label>
              <input
                id="coordinatorName"
                name="coordinatorName"
                type="text"
                maxLength={120}
                defaultValue={v.coordinatorName ?? ""}
              />
            </div>

            <div className="field">
              <label htmlFor="coordinatorEmail">Coordinator email address</label>
              <input
                id="coordinatorEmail"
                name="coordinatorEmail"
                type="email"
                maxLength={160}
                inputMode="email"
                defaultValue={v.coordinatorEmail ?? ""}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="verificationNotes">Verification notes (optional)</label>
            <textarea
              id="verificationNotes"
              name="verificationNotes"
              maxLength={1000}
              defaultValue={v.verificationNotes ?? ""}
              aria-describedby="hint-notes"
            />
            <p className="field-hint" id="hint-notes">
              Include anything that helps verify your request. Do not include publisher lists or
              personal records.
            </p>
          </div>
        </fieldset>

        <fieldset className="fieldset">
          <legend>Operator and privacy terms</legend>
          <div className="checkbox-row">
            <input
              id="agreementAccepted"
              name="agreementAccepted"
              type="checkbox"
              value="on"
              required
            />
            <label htmlFor="agreementAccepted">
              I confirm I am authorized by the congregation to submit this request and accept
              operator privacy terms version <code>{AGREEMENT_VERSION}</code>. I understand each
              hosted congregation runs in an isolated database under written operator terms, and
              that no publisher data should be entered into this onboarding form.
            </label>
          </div>
        </fieldset>

        <div className="actions">
          <button className="button" type="submit">
            Submit application
          </button>
        </div>
      </form>
    </>
  );
}

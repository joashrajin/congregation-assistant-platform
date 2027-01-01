import { notFound, useFormState, type PageProps } from "spacepress/app";
import { submitApplication } from "../../actions";
import { AppShell } from "../../components/AppShell";
import { FieldError } from "../../components/FieldError";
import { isPlatformMode } from "../../lib/app-mode";
import { bindFieldA11y } from "../../lib/form-fields";
import { AGREEMENT_VERSION } from "../../lib/validation";

export const metadata = {
  title: "Apply for a congregation workspace",
  description:
    "Submit a Coordinator or Secretary request for an isolated Congregation Assistant workspace.",
};

export default function ApplyPage(props: PageProps) {
  if (!isPlatformMode()) {
    notFound();
  }
  const state = useFormState(submitApplication);
  const res = state.result;
  const successResult = res ? (res.ok ? res : null) : null;
  const validationFailure = res ? (!res.ok ? res : null) : null;
  const stateError = state.error;
  const topErrorMessage = stateError
    ? stateError.message
    : validationFailure
      ? validationFailure.message
      : undefined;
  const v =
    validationFailure && validationFailure.values ? validationFailure.values : state.values;
  const se = stateError ? stateError.fields : undefined;
  const fe = validationFailure ? validationFailure.fieldErrors : undefined;

  const congregationNameField = bindFieldA11y(
    "congregationName",
    (se ? se.congregationName : undefined) ?? (fe ? fe.congregationName : undefined),
  );
  const requestedSlugField = bindFieldA11y(
    "requestedSlug",
    (se ? se.requestedSlug : undefined) ?? (fe ? fe.requestedSlug : undefined),
    "hint-requestedSlug",
  );
  const countryField = bindFieldA11y(
    "country",
    (se ? se.country : undefined) ?? (fe ? fe.country : undefined),
  );
  const timezoneField = bindFieldA11y(
    "timezone",
    (se ? se.timezone : undefined) ?? (fe ? fe.timezone : undefined),
    "hint-timezone",
  );
  const applicantRoleField = bindFieldA11y(
    "applicantRole",
    (se ? se.applicantRole : undefined) ?? (fe ? fe.applicantRole : undefined),
  );
  const applicantNameField = bindFieldA11y(
    "applicantName",
    (se ? se.applicantName : undefined) ?? (fe ? fe.applicantName : undefined),
  );
  const applicantEmailField = bindFieldA11y(
    "applicantEmail",
    (se ? se.applicantEmail : undefined) ?? (fe ? fe.applicantEmail : undefined),
  );
  const coordinatorNameField = bindFieldA11y(
    "coordinatorName",
    (se ? se.coordinatorName : undefined) ?? (fe ? fe.coordinatorName : undefined),
  );
  const coordinatorEmailField = bindFieldA11y(
    "coordinatorEmail",
    (se ? se.coordinatorEmail : undefined) ?? (fe ? fe.coordinatorEmail : undefined),
  );
  const verificationNotesField = bindFieldA11y(
    "verificationNotes",
    (se ? se.verificationNotes : undefined) ?? (fe ? fe.verificationNotes : undefined),
    "hint-notes",
  );
  const agreementAcceptedField = bindFieldA11y(
    "agreementAccepted",
    (se ? se.agreementAccepted : undefined) ?? (fe ? fe.agreementAccepted : undefined),
  );

  const agreementChecked =
    v.agreementAccepted === "on" ||
    v.agreementAccepted === "true" ||
    v.agreementAccepted === "1" ||
    v.agreementAccepted === "yes";

  return (
    <AppShell currentPath="/apply" user={props ? props.user : null}>
      <h1>Apply for a congregation workspace</h1>
      <p className="lead">
        Complete this form as the Coordinator or Secretary of your congregation. After submitting,
        confirm your email address to move the request into the review queue.
      </p>

      {successResult && (
        <div className="notice notice-ok" role="status">
          <p>
            <strong>Application received (Ref #{successResult.applicationRef}).</strong> We sent a
            verification link for <code>{successResult.requestedSlug}</code>. Open that link within
            24 hours and confirm your email address to finish submitting.
          </p>
        </div>
      )}

      {topErrorMessage && (
        <div className="notice notice-error" role="alert">
          <p>{topErrorMessage}</p>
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
              aria-invalid={congregationNameField.ariaInvalid}
              aria-describedby={congregationNameField.ariaDescribedBy}
            />
            <FieldError fieldName="congregationName" error={congregationNameField.error} />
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
              aria-invalid={requestedSlugField.ariaInvalid}
              aria-describedby={requestedSlugField.ariaDescribedBy}
            />
            <p className="field-hint" id="hint-requestedSlug">
              3 to 48 lowercase letters, numbers, or single hyphens (for example,{" "}
              <code>central-durban</code>).
            </p>
            <FieldError fieldName="requestedSlug" error={requestedSlugField.error} />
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
                aria-invalid={countryField.ariaInvalid}
                aria-describedby={countryField.ariaDescribedBy}
              />
              <FieldError fieldName="country" error={countryField.error} />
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
                aria-invalid={timezoneField.ariaInvalid}
                aria-describedby={timezoneField.ariaDescribedBy}
              />
              <p className="field-hint" id="hint-timezone">
                Example: <code>Africa/Johannesburg</code>, <code>Europe/London</code>, or{" "}
                <code>UTC</code>.
              </p>
              <FieldError fieldName="timezone" error={timezoneField.error} />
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
              aria-invalid={applicantRoleField.ariaInvalid}
              aria-describedby={applicantRoleField.ariaDescribedBy}
            >
              <option value="coordinator">Coordinator</option>
              <option value="secretary">Secretary</option>
            </select>
            <FieldError fieldName="applicantRole" error={applicantRoleField.error} />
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
                aria-invalid={applicantNameField.ariaInvalid}
                aria-describedby={applicantNameField.ariaDescribedBy}
              />
              <FieldError fieldName="applicantName" error={applicantNameField.error} />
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
                aria-invalid={applicantEmailField.ariaInvalid}
                aria-describedby={applicantEmailField.ariaDescribedBy}
              />
              <FieldError fieldName="applicantEmail" error={applicantEmailField.error} />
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
                autoComplete="section-coordinator name"
                defaultValue={v.coordinatorName ?? ""}
                aria-invalid={coordinatorNameField.ariaInvalid}
                aria-describedby={coordinatorNameField.ariaDescribedBy}
              />
              <FieldError fieldName="coordinatorName" error={coordinatorNameField.error} />
            </div>

            <div className="field">
              <label htmlFor="coordinatorEmail">Coordinator email address</label>
              <input
                id="coordinatorEmail"
                name="coordinatorEmail"
                type="email"
                maxLength={160}
                autoComplete="section-coordinator email"
                inputMode="email"
                defaultValue={v.coordinatorEmail ?? ""}
                aria-invalid={coordinatorEmailField.ariaInvalid}
                aria-describedby={coordinatorEmailField.ariaDescribedBy}
              />
              <FieldError fieldName="coordinatorEmail" error={coordinatorEmailField.error} />
            </div>
          </div>

          <div className="field">
            <label htmlFor="verificationNotes">Verification notes (optional)</label>
            <textarea
              id="verificationNotes"
              name="verificationNotes"
              maxLength={1000}
              defaultValue={v.verificationNotes ?? ""}
              aria-invalid={verificationNotesField.ariaInvalid}
              aria-describedby={verificationNotesField.ariaDescribedBy}
            />
            <p className="field-hint" id="hint-notes">
              Include anything that helps verify your request. Do not include publisher lists or
              personal records.
            </p>
            <FieldError fieldName="verificationNotes" error={verificationNotesField.error} />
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
              defaultChecked={agreementChecked}
              aria-invalid={agreementAcceptedField.ariaInvalid}
              aria-describedby={agreementAcceptedField.ariaDescribedBy}
            />
            <label htmlFor="agreementAccepted">
              I confirm I am authorized by the congregation to submit this request and accept
              operator privacy terms version <code>{AGREEMENT_VERSION}</code>. I understand each
              hosted congregation runs in an isolated database under written operator terms, and
              that no publisher data should be entered into this onboarding form.
            </label>
          </div>
          <FieldError fieldName="agreementAccepted" error={agreementAcceptedField.error} />
        </fieldset>

        <div className="actions">
          <button className="button" type="submit">
            Submit application
          </button>
        </div>
      </form>
    </AppShell>
  );
}

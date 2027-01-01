import { f } from "spacepress";
import { Link, notFound, useFormState, type PageProps } from "spacepress/app";
import { AppShell } from "../../../components/AppShell";
import { FieldError } from "../../../components/FieldError";
import { WorkspaceSubnav } from "../../../components/WorkspaceSubnav";
import { bindFieldA11y } from "../../../lib/form-fields";
import { deleteParticipant, updateParticipant } from "../../../workspace-actions";

export const access = "admin";

export const metadata = {
  title: "Edit person",
  description: "Change a person's name, group or role, or delete them.",
  robots: { index: false, follow: false },
};

export const search = {
  person: f.text().optional(),
};

export default async function WorkspacePersonPage({
  db,
  search: query,
  user,
}: PageProps<"workspace/people", { person?: string }>) {
  const editState = useFormState(updateParticipant);
  const deleteState = useFormState(deleteParticipant);

  if (deleteState.result) {
    return (
      <AppShell currentPath="/workspace" user={user}>
        <h1>Person deleted</h1>
        <WorkspaceSubnav active="people" />
        <div className="notice notice-ok" role="status">
          <p>The person, their connected devices and their personal entries were deleted.</p>
        </div>
        <p className="actions">
          <Link className="button" href="/workspace">
            Back to people
          </Link>
        </p>
      </AppShell>
    );
  }

  const personId = Number(query.person ?? "");
  if (!Number.isInteger(personId) || personId < 1) {
    notFound();
  }
  const person = await db.participants.get(personId);
  if (!person) {
    notFound();
  }

  const editErrs = editState.error ? editState.error.fields : undefined;
  const displayNameField = bindFieldA11y("displayName", editErrs ? editErrs.displayName : undefined);
  const groupLabelField = bindFieldA11y("groupLabel", editErrs ? editErrs.groupLabel : undefined);
  const roleKindField = bindFieldA11y(
    "roleKind",
    editErrs ? editErrs.roleKind : undefined,
    "hint-roleKind",
  );
  const deleteErrs = deleteState.error ? deleteState.error.fields : undefined;
  const confirmDeleteField = bindFieldA11y(
    "confirmDelete",
    deleteErrs ? deleteErrs.confirmDelete : undefined,
  );

  return (
    <AppShell currentPath="/workspace" user={user}>
      <h1>Edit {person.displayName}</h1>
      <WorkspaceSubnav active="people" />

      <section className="section">
        <h2>Details</h2>
        {editState.result ? (
          <div className="notice notice-ok" role="status">
            <p>
              Saved <strong>{editState.result.displayName}</strong>.
              {editState.result.revokedDevices > 0
                ? " Connected devices with more access than the new role were disconnected. Pair them again from Devices."
                : ""}
            </p>
          </div>
        ) : null}
        {editState.error ? (
          <div className="notice notice-error" role="alert">
            <p>{editState.error.message}</p>
          </div>
        ) : null}
        <form className="card" action={updateParticipant}>
          <input type="hidden" name="participantId" value={String(person.id)} />
          <div className="field-grid">
            <div className="field">
              <label htmlFor="displayName">Full name</label>
              <input
                id="displayName"
                name="displayName"
                type="text"
                required
                minLength={2}
                maxLength={120}
                autoComplete="off"
                defaultValue={editState.values.displayName ?? person.displayName}
                aria-invalid={displayNameField.ariaInvalid}
                aria-describedby={displayNameField.ariaDescribedBy}
              />
              <FieldError fieldName="displayName" error={displayNameField.error} />
            </div>
            <div className="field">
              <label htmlFor="groupLabel">Field service group (optional)</label>
              <input
                id="groupLabel"
                name="groupLabel"
                type="text"
                maxLength={60}
                defaultValue={editState.values.groupLabel ?? person.groupLabel ?? ""}
                aria-invalid={groupLabelField.ariaInvalid}
                aria-describedby={groupLabelField.ariaDescribedBy}
              />
              <FieldError fieldName="groupLabel" error={groupLabelField.error} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="roleKind">Role</label>
            <select
              id="roleKind"
              name="roleKind"
              defaultValue={editState.values.roleKind ?? person.roleKind}
              aria-invalid={roleKindField.ariaInvalid}
              aria-describedby={roleKindField.ariaDescribedBy}
            >
              <option value="publisher">Publisher</option>
              <option value="group_overseer">Group Overseer</option>
              <option value="ministerial_servant">Ministerial Servant</option>
              <option value="elder">Elder</option>
              <option value="secretary">Secretary</option>
              <option value="coordinator">Coordinator</option>
            </select>
            <p className="field-hint" id="hint-roleKind">
              A role with less access disconnects phones that were paired with more.
            </p>
            <FieldError fieldName="roleKind" error={roleKindField.error} />
          </div>
          <button className="button button-full" type="submit">
            Save changes
          </button>
        </form>
      </section>

      <section className="section">
        <h2>Delete this person</h2>
        <p>
          Deletes the person, their connected devices, and their own away dates, pioneer hours,
          requests and bookings. This can't be undone. Someone who is on congregation records, such
          as reports or the schedule, can't be deleted; pause them instead.
        </p>
        {deleteState.error ? (
          <div className="notice notice-error" role="alert">
            <p>{deleteState.error.message}</p>
          </div>
        ) : null}
        <form className="card" action={deleteParticipant}>
          <input type="hidden" name="participantId" value={String(person.id)} />
          <div className="checkbox-row">
            <input
              id="confirmDelete"
              name="confirmDelete"
              type="checkbox"
              value="on"
              required
              aria-invalid={confirmDeleteField.ariaInvalid}
              aria-describedby={confirmDeleteField.ariaDescribedBy}
            />
            <label htmlFor="confirmDelete">Delete {person.displayName} permanently</label>
          </div>
          <FieldError fieldName="confirmDelete" error={confirmDeleteField.error} />
          <button className="button button-danger button-full" type="submit">
            Delete person
          </button>
        </form>
      </section>
    </AppShell>
  );
}

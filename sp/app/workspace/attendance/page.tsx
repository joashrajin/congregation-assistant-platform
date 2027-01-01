import { WorkspaceSubnav } from "../../../components/WorkspaceSubnav";
import { scopedFieldId } from "../../../lib/form-fields";
import { f } from "spacepress";
import { Link, useFormState, type PageProps } from "spacepress/app";
import {
  buildServiceYearAttendance,
  computeMeetingSlotsForMonth,
  currentServiceYearFor,
} from "../../../lib/mobile-attendance";
import { addDaysIso } from "../../../lib/mobile-hall-duties";
import { saveWorkspaceAttendance, saveWorkspaceMemorial } from "../../../module-actions";

export const access = "admin";

export const metadata = {
  title: "Meeting Attendance",
  description:
    "Record in-person and online meeting attendance, Memorial counts, and service-year averages.",
  robots: { index: false, follow: false },
};

export const search = {
  month: f.text().optional(),
  year: f.text().optional(),
};

export default async function WorkspaceAttendancePage({
  db,
  search: query,
}: PageProps<"workspace/attendance", { month?: string; year?: string }>) {
  const saveState = useFormState(saveWorkspaceAttendance);
  const memorialState = useFormState(saveWorkspaceMemorial);

  const today = new Date().toISOString().slice(0, 10);
  const defaultYear = Number(today.slice(0, 4));
  const defaultMonth = Number(today.slice(5, 7));

  const queryMonth = Number((query?.month ?? "").trim());
  const queryYear = Number((query?.year ?? "").trim());
  const month =
    Number.isInteger(queryMonth) && queryMonth >= 1 && queryMonth <= 12 ? queryMonth : defaultMonth;
  const year =
    Number.isInteger(queryYear) && queryYear >= 2000 && queryYear <= 2100 ? queryYear : defaultYear;

  const monthPrefix = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
  const rangeStart = addDaysIso(`${monthPrefix}-01`, -7);
  const rangeEnd = addDaysIso(`${monthPrefix}-28`, 10);
  const serviceYear = currentServiceYearFor(today);

  const [settingsRows, events, monthRecords, syRecords, memorialRows] = await Promise.all([
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.special_events.list({
      where: { startDate: { lte: rangeEnd }, endDate: { gte: rangeStart } },
      limit: 60,
    }),
    db.system.attendance_records.list({
      where: { meetingDate: { gte: rangeStart, lte: rangeEnd } },
      limit: 60,
    }),
    db.system.attendance_records.list({
      where: {
        meetingDate: {
          gte: `${String(serviceYear - 1)}-09-01`,
          lte: `${String(serviceYear)}-08-31`,
        },
      },
      limit: 200,
    }),
    db.system.memorial_attendance.list({ where: { year }, limit: 1 }),
  ]);

  const settings = settingsRows[0];
  const slots = computeMeetingSlotsForMonth({
    month,
    year,
    midweekDay: settings ? settings.midweekMeetingDay : "thursday",
    weekendDay: settings ? settings.weekendMeetingDay : "sunday",
    events,
    records: monthRecords,
  });

  const sySummary = buildServiceYearAttendance(serviceYear, syRecords, today);
  const memorial = memorialRows[0];

  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;

  return (
    <>
      <h1>Meeting Attendance</h1>
      <p className="lead">
        Enter in-person and online counts for each meeting. Totals automatically feed the{" "}
        <code>{serviceYear}</code> service-year averages and connected mobile apps.
      </p>

      <WorkspaceSubnav active="attendance" />

      <div className="stat-grid">
        <div className="stat-card">
          <span className="stat-label">Service year</span>
          <span className="stat-value">{serviceYear}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Midweek avg</span>
          <span className="stat-value">{sySummary.averageAttendanceMonth.midweek ?? "—"}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Weekend avg</span>
          <span className="stat-value">{sySummary.averageAttendanceMonth.weekend ?? "—"}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Memorial ({year})</span>
          <span className="stat-value">{memorial?.attendance ?? "—"}</span>
        </div>
      </div>

      {(saveState.error || memorialState.error) && (
        <div className="notice notice-error" role="alert">
          <p>{saveState.error?.message ?? memorialState.error?.message}</p>
        </div>
      )}
      {saveState.result && (
        <div className="notice notice-ok" role="status">
          <p>Attendance saved.</p>
        </div>
      )}
      {memorialState.result && (
        <div className="notice notice-ok" role="status">
          <p>Memorial attendance saved.</p>
        </div>
      )}

      <section className="section">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "0.75rem",
            flexWrap: "wrap",
          }}
        >
          <h2>{monthPrefix}</h2>
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <Link
              className="btn btn-secondary"
              href={`/workspace/attendance?year=${prevYear}&month=${prevMonth}`}
            >
              Previous month
            </Link>
            <Link
              className="btn btn-secondary"
              href={`/workspace/attendance?year=${nextYear}&month=${nextMonth}`}
            >
              Next month
            </Link>
          </div>
        </div>

        <div className="card-stack" style={{ marginTop: "1rem" }}>
          {slots.map((slot) => {
            const slotScope = `${slot.weekStart}:${slot.kind}`;
            return (
              <form key={slotScope} className="card" action={saveWorkspaceAttendance}>
                <input type="hidden" name="weekStart" value={slot.weekStart} />
                <input type="hidden" name="kind" value={slot.kind} />
                <input type="hidden" name="meetingDate" value={slot.date} />
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    gap: "0.5rem",
                    flexWrap: "wrap",
                    marginBottom: "0.75rem",
                  }}
                >
                  <strong>
                    {slot.date} · {slot.kind === "midweek" ? "Midweek" : "Weekend"}
                  </strong>
                  <div>
                    {slot.circuitVisit && <span className="status-pill status-ok">CO visit</span>}{" "}
                    {slot.automaticSkip && (
                      <span className="status-pill">Auto skip: {slot.automaticReason}</span>
                    )}
                    {slot.manualSkip && (
                      <span className="status-pill">Skipped: {slot.skipReason ?? "manual"}</span>
                    )}
                    {!slot.skipped && slot.attendance !== null && (
                      <span className="status-pill status-ok">Total: {slot.attendance}</span>
                    )}
                  </div>
                </div>
                <div className="field-grid">
                  <div className="field">
                    <label htmlFor={scopedFieldId(slotScope, "inPersonAttendance")}>
                      In person
                    </label>
                    <input
                      id={scopedFieldId(slotScope, "inPersonAttendance")}
                      name="inPersonAttendance"
                      type="number"
                      min={0}
                      max={2000}
                      defaultValue={
                        slot.inPersonAttendance !== null ? String(slot.inPersonAttendance) : ""
                      }
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={scopedFieldId(slotScope, "onlineAttendance")}>Online</label>
                    <input
                      id={scopedFieldId(slotScope, "onlineAttendance")}
                      name="onlineAttendance"
                      type="number"
                      min={0}
                      max={2000}
                      defaultValue={
                        slot.onlineAttendance !== null ? String(slot.onlineAttendance) : ""
                      }
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={scopedFieldId(slotScope, "skipReason")}>
                      Skip reason (if cancelled)
                    </label>
                    <input
                      id={scopedFieldId(slotScope, "skipReason")}
                      name="skipReason"
                      type="text"
                      maxLength={240}
                      defaultValue={slot.skipReason ?? ""}
                    />
                  </div>
                </div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginTop: "0.5rem",
                  }}
                >
                  <label>
                    <input
                      type="checkbox"
                      name="skipped"
                      value="1"
                      defaultChecked={slot.manualSkip}
                    />{" "}
                    Mark meeting skipped
                  </label>
                  <button type="submit" className="btn">
                    Save
                  </button>
                </div>
              </form>
            );
          })}
        </div>
      </section>

      <section className="section">
        <h2>Memorial attendance ({year})</h2>
        <form className="card" action={saveWorkspaceMemorial}>
          <input type="hidden" name="year" value={String(year)} />
          <div className="field-grid">
            <div className="field">
              <label htmlFor="memDate">Date</label>
              <input
                id="memDate"
                name="eventDate"
                type="date"
                required
                defaultValue={memorial?.eventDate ?? `${year}-03-22`}
              />
            </div>
            <div className="field">
              <label htmlFor="memInPerson">In person</label>
              <input
                id="memInPerson"
                name="inPersonAttendance"
                type="number"
                min={0}
                max={5000}
                defaultValue={
                  memorial && memorial.inPersonAttendance !== null
                    ? String(memorial.inPersonAttendance)
                    : ""
                }
              />
            </div>
            <div className="field">
              <label htmlFor="memOnline">Online</label>
              <input
                id="memOnline"
                name="onlineAttendance"
                type="number"
                min={0}
                max={5000}
                defaultValue={
                  memorial && memorial.onlineAttendance !== null
                    ? String(memorial.onlineAttendance)
                    : ""
                }
              />
            </div>
            <div className="field">
              <label htmlFor="memPartakers">Partakers</label>
              <input
                id="memPartakers"
                name="partakers"
                type="number"
                min={0}
                max={5000}
                defaultValue={
                  memorial && memorial.partakers !== null ? String(memorial.partakers) : ""
                }
              />
            </div>
          </div>
          <button type="submit" className="btn">
            Save Memorial counts
          </button>
        </form>
      </section>
    </>
  );
}

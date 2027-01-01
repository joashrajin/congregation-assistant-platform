export type ReportSubmittedBy = "self" | "leader" | "congregation";
export type BranchReportState = "running" | "sent";

export interface PeriodSpec {
  month: number;
  year: number;
}

export interface ServiceReportRowLike {
  id: number;
  reportKey: string;
  participantId: number;
  participantUid: string;
  month: number;
  year: number;
  sharedInMinistry: boolean;
  bibleStudies: number;
  auxiliaryPioneer: boolean;
  hoursTenths: number | null;
  creditHoursTenths: number | null;
  remarks: string | null;
  submittedBy: ReportSubmittedBy;
  submittedByParticipantId: number | null;
  locked: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BranchReportSubmissionLike {
  periodKey: string;
  month: number;
  year: number;
  state: BranchReportState;
  sentAt: string | null;
  sentReportCount: number | null;
  lateReportCount: number;
}

export interface SplitName {
  firstName: string;
  lastName: string;
}

export interface BranchReportSummary {
  state: BranchReportState;
  lateReports: number;
  note: string;
}

export const MAX_MONTHLY_HOURS = 744;
export const MAX_BIBLE_STUDIES = 200;
export const MAX_REMARKS_CHARS = 1000;

export function buildReportKey(participantUid: string, year: number, month: number): string {
  return `${participantUid}:${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

export function buildPeriodKey(year: number, month: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

export function currentMonthPeriod(todayIso: string): PeriodSpec {
  return {
    year: Number(todayIso.slice(0, 4)),
    month: Number(todayIso.slice(5, 7)),
  };
}

export function previousMonthPeriod(todayIso: string): PeriodSpec {
  const cur = currentMonthPeriod(todayIso);
  if (cur.month === 1) {
    return { year: cur.year - 1, month: 12 };
  }
  return { year: cur.year, month: cur.month - 1 };
}

export function nextMonthFirstIso(year: number, month: number): string {
  const ny = month === 12 ? year + 1 : year;
  const nm = month === 12 ? 1 : month + 1;
  return `${String(ny).padStart(4, "0")}-${String(nm).padStart(2, "0")}-01`;
}

export function isOpenReportMonth(year: number, month: number, todayIso: string): boolean {
  const cur = currentMonthPeriod(todayIso);
  const prev = previousMonthPeriod(todayIso);
  return (year === cur.year && month === cur.month) || (year === prev.year && month === prev.month);
}

export function isDueMonth(year: number, month: number, todayIso: string): boolean {
  const prev = previousMonthPeriod(todayIso);
  return year === prev.year && month === prev.month;
}

export function hoursToTenths(raw: unknown): { ok: boolean; value: number | null } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, value: null };
  }
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > MAX_MONTHLY_HOURS) {
    return { ok: false, value: null };
  }
  const tenths = Math.round(raw * 10);
  if (tenths === 0) {
    return { ok: true, value: null };
  }
  return { ok: true, value: tenths };
}

export function tenthsToHours(tenths: number | null | undefined): number | null {
  if (tenths === null || tenths === undefined || tenths === 0) {
    return null;
  }
  return tenths / 10;
}

export function splitDisplayName(displayName: string): SplitName {
  const trimmed = displayName.trim();
  const spaceIdx = trimmed.indexOf(" ");
  if (spaceIdx <= 0) {
    return { firstName: trimmed, lastName: "" };
  }
  return {
    firstName: trimmed.slice(0, spaceIdx).trim(),
    lastName: trimmed.slice(spaceIdx + 1).trim(),
  };
}

export function isPioneerCreditEligible(pioneerStatus: string): boolean {
  return (
    pioneerStatus === "regular" || pioneerStatus === "special" || pioneerStatus === "missionary"
  );
}

export function canActAsGroupLeader(
  mode: string,
  roleKind: string,
  groupLabel: string | null,
): boolean {
  if (mode !== "participant") return false;
  if (!groupLabel || groupLabel.trim() === "") return false;
  return roleKind === "group_overseer";
}

export function monthName(month: number): string {
  const names = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  return names[month - 1] ?? "Month";
}

export function formatReadableDate(isoDate: string): string {
  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7));
  const day = Number(isoDate.slice(8, 10));
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return isoDate;
  }
  return `${day} ${monthName(month)} ${year}`;
}

export function buildBranchReportSummary(
  submission: BranchReportSubmissionLike | null,
  lateReportsCount: number,
  lateHoursTotal: number,
  lateStudiesTotal: number,
): BranchReportSummary | null {
  if (submission && submission.state === "sent") {
    const sentDateStr = submission.sentAt
      ? formatReadableDate(submission.sentAt.slice(0, 10))
      : "earlier";
    const totalSent = submission.sentReportCount ?? 0;
    const latePart =
      submission.lateReportCount > 0
        ? `, ${submission.lateReportCount} of them a late report from an earlier month`
        : "";
    return {
      state: "sent",
      lateReports: submission.lateReportCount,
      note: `S-1 sent on ${sentDateStr} with ${totalSent} reports${latePart}. The numbers above are today\u2019s and can differ. A report that comes in now counts in the next S-1.`,
    };
  }
  if (lateReportsCount > 0) {
    const noun = lateReportsCount === 1 ? "late report" : "late reports";
    return {
      state: "running",
      lateReports: lateReportsCount,
      note: `${lateReportsCount} ${noun} from an earlier month also counts in this S-1, not in the numbers above: publishers ${lateReportsCount} (hours ${lateHoursTotal}, Bible studies ${lateStudiesTotal}).`,
    };
  }
  return null;
}

export function computeMonthlyS1Totals(rows: ServiceReportRowLike[]): {
  totalReports: number;
  publishersReporting: number;
  auxiliaryPioneers: number;
  totalHours: number;
  totalCreditHours: number;
  totalBibleStudies: number;
} {
  let publishersReporting = 0;
  let auxiliaryPioneers = 0;
  let totalTenths = 0;
  let totalCreditTenths = 0;
  let totalBibleStudies = 0;

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (!r || !r.sharedInMinistry) continue;
    publishersReporting += 1;
    if (r.auxiliaryPioneer) auxiliaryPioneers += 1;
    totalTenths += r.hoursTenths ?? 0;
    totalCreditTenths += r.creditHoursTenths ?? 0;
    totalBibleStudies += r.bibleStudies;
  }

  return {
    totalReports: rows.length,
    publishersReporting,
    auxiliaryPioneers,
    totalHours: Math.round(totalTenths / 10),
    totalCreditHours: Math.round(totalCreditTenths / 10),
    totalBibleStudies,
  };
}

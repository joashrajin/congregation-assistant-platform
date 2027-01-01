export type AuxiliaryStatus = "open" | "approved" | "declined" | "withdrawn";
export type PioneerCreditKind = "ldc" | "bethel" | "assembly" | "school" | "other";

export const PIONEER_MAX_MINUTES = 1440;
export const PIONEER_NOTE_MAX_LENGTH = 190;
export const PIONEER_YEAR_GOAL_HOURS = 600;
export const PIONEER_MONTH_GOAL_HOURS = 50;
export const PIONEER_MONTH_CREDIT_LIMIT_HOURS = 55;
export const AUX_MONTH_GOAL_HOURS = 30;
export const AUX_CURRENT_MONTH_LAST_DAY = 7;
export const AUX_MAX_PER_MONTH = 3;

export interface PioneerCreditKindOption {
  kind: PioneerCreditKind;
  label: string;
}

export const PIONEER_CREDIT_KINDS: PioneerCreditKindOption[] = [
  { kind: "ldc", label: "LDC (construction or maintenance)" },
  { kind: "bethel", label: "Bethel service" },
  { kind: "assembly", label: "Assembly or convention work" },
  { kind: "school", label: "Theocratic school" },
  { kind: "other", label: "Other approved credit" },
];

export interface PioneerEntryRowLike {
  entryDate: string;
  minutes: number;
  creditMinutes: number;
  creditKind?: string | null;
  note?: string | null;
}

export interface AuxiliaryApplicationRowLike {
  applicationUid: string;
  participantId: number;
  year: number;
  month: number;
  continuous: boolean;
  declared: boolean;
  status: string;
  decidedByName?: string | null;
  decidedAt?: string | null;
}

export function isValidIsoDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const parsed = Date.parse(`${raw}T00:00:00Z`);
  return !isNaN(parsed);
}

export function isValidPeriod(raw: string): boolean {
  if (!/^\d{4}-\d{2}$/.test(raw)) return false;
  const month = Number.parseInt(raw.slice(5, 7), 10);
  return month >= 1 && month <= 12;
}

export function isValidCreditKind(raw: string): boolean {
  return (
    raw === "ldc" ||
    raw === "bethel" ||
    raw === "assembly" ||
    raw === "school" ||
    raw === "other"
  );
}

export function buildPioneerEntryKey(participantUid: string, entryDate: string): string {
  return `${participantUid}|${entryDate}`;
}

export function buildPioneerGoalKey(participantUid: string, period: string): string {
  return `${participantUid}|${period}`;
}

export function serviceYearForDate(isoDate: string): number {
  const year = Number.parseInt(isoDate.slice(0, 4), 10);
  const month = Number.parseInt(isoDate.slice(5, 7), 10);
  if (isNaN(year) || isNaN(month)) return new Date().getUTCFullYear();
  return month >= 9 ? year + 1 : year;
}

export function serviceYearBounds(serviceYear: number): { from: string; to: string } {
  const startYear = serviceYear - 1;
  return {
    from: `${startYear}-09-01`,
    to: `${serviceYear}-08-31`,
  };
}

export function monthDateBounds(year: number, month: number): { from: string; to: string } {
  const yyyy = String(year).padStart(4, "0");
  const mm = String(month).padStart(2, "0");
  let lastDay = 31;
  if (month === 4 || month === 6 || month === 9 || month === 11) {
    lastDay = 30;
  } else if (month === 2) {
    const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    lastDay = isLeap ? 29 : 28;
  }
  return {
    from: `${yyyy}-${mm}-01`,
    to: `${yyyy}-${mm}-${String(lastDay).padStart(2, "0")}`,
  };
}

export function computePioneerTotals(entries: PioneerEntryRowLike[]): {
  totalMinutes: number;
  totalCreditMinutes: number;
  monthlyMinutes: Record<string, number>;
  monthlyCreditMinutes: Record<string, number>;
} {
  let totalMinutes = 0;
  let totalCreditMinutes = 0;
  const monthlyMinutes: Record<string, number> = {};
  const monthlyCreditMinutes: Record<string, number> = {};

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry) continue;
    const mins = entry.minutes > 0 ? Math.floor(entry.minutes) : 0;
    const credit = entry.creditMinutes > 0 ? Math.floor(entry.creditMinutes) : 0;
    totalMinutes += mins;
    totalCreditMinutes += credit;
    const period = entry.entryDate.slice(0, 7);
    const prevMins = Object.hasOwn(monthlyMinutes, period) ? monthlyMinutes[period] ?? 0 : 0;
    monthlyMinutes[period] = prevMins + mins;
    const prevCred = Object.hasOwn(monthlyCreditMinutes, period)
      ? monthlyCreditMinutes[period] ?? 0
      : 0;
    monthlyCreditMinutes[period] = prevCred + credit;
  }

  return { totalMinutes, totalCreditMinutes, monthlyMinutes, monthlyCreditMinutes };
}

export function canDecideAuxiliaryPioneer(
  mode: string,
  roleKind: string,
): boolean {
  if (mode !== "admin") return false;
  return (
    roleKind === "coordinator" ||
    roleKind === "secretary" ||
    roleKind === "service_overseer" ||
    roleKind === "admin"
  );
}

export function auxiliaryOpenMonths(todayIso: string): { year: number; month: number }[] {
  const year = Number.parseInt(todayIso.slice(0, 4), 10);
  const month = Number.parseInt(todayIso.slice(5, 7), 10);
  const day = Number.parseInt(todayIso.slice(8, 10), 10);
  if (isNaN(year) || isNaN(month) || isNaN(day)) return [];

  const out: { year: number; month: number }[] = [];
  if (day <= AUX_CURRENT_MONTH_LAST_DAY) {
    out.push({ year, month });
  }
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  out.push({ year: nextYear, month: nextMonth });
  return out;
}

export function isAuxiliaryMonthPassed(
  year: number,
  month: number,
  todayIso: string,
): boolean {
  const todayYear = Number.parseInt(todayIso.slice(0, 4), 10);
  const todayMonth = Number.parseInt(todayIso.slice(5, 7), 10);
  if (year < todayYear) return true;
  if (year === todayYear && month < todayMonth) return true;
  return false;
}

export function checkAuxiliaryEligibility(params: {
  active: boolean;
  pioneerStatus: string;
}): { eligible: boolean; reason: string | null } {
  if (!params.active) {
    return { eligible: false, reason: "not_active" };
  }
  const status = params.pioneerStatus;
  if (status === "regular" || status === "special") {
    return { eligible: false, reason: "already_pioneer" };
  }
  if (status === "auxiliary_continuous") {
    return { eligible: false, reason: "already_continuous" };
  }
  return { eligible: true, reason: null };
}

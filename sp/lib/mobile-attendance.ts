import { addDaysIso, mondayOfDate } from "./mobile-hall-duties";

export type AttendanceMeetingKind = "midweek" | "weekend";

export function canAccessAttendance(
  scopes: readonly string[],
  roleKind: string,
  requiredScope: "attendance:read" | "attendance:write",
): boolean {
  if (scopes.includes(requiredScope)) return true;
  return roleKind === "elder" || roleKind === "secretary" || roleKind === "coordinator";
}

export interface AttendanceRecordLike {
  recordKey: string;
  weekStart: string;
  kind: AttendanceMeetingKind;
  meetingDate: string;
  attendance: number | null;
  inPersonAttendance: number | null;
  onlineAttendance: number | null;
  skipped: boolean;
  skipReason: string | null;
  circuitVisit: boolean;
}

export interface MemorialRecordLike {
  year: number;
  eventDate: string;
  inPersonAttendance: number | null;
  onlineAttendance: number | null;
  attendance: number | null;
  partakers: number | null;
}

export interface AttendanceEventLike {
  eventType: string;
  label: string;
  startDate: string;
  endDate: string;
  cancelsMidweek: boolean;
  cancelsWeekend: boolean;
}

export function buildAttendanceRecordKey(weekStart: string, kind: AttendanceMeetingKind): string {
  return `${weekStart}:${kind}`;
}

export function midweekOffsetForDay(day: string): number {
  if (day === "monday") return 0;
  if (day === "tuesday") return 1;
  if (day === "wednesday") return 2;
  if (day === "friday") return 4;
  return 3; // thursday default
}

export function weekendOffsetForDay(day: string): number {
  if (day === "saturday") return 5;
  return 6; // sunday default
}

export function currentServiceYearFor(todayIso: string): number {
  const year = Number(todayIso.slice(0, 4));
  const month = Number(todayIso.slice(5, 7));
  return month >= 9 ? year + 1 : year;
}

export function serviceYearMonths(serviceYear: number): { month: number; year: number }[] {
  const out: { month: number; year: number }[] = [];
  for (let m = 9; m <= 12; m += 1) {
    out.push({ month: m, year: serviceYear - 1 });
  }
  for (let m = 1; m <= 8; m += 1) {
    out.push({ month: m, year: serviceYear });
  }
  return out;
}

export function computeMeetingSlotsForMonth(params: {
  month: number;
  year: number;
  midweekDay: string;
  weekendDay: string;
  events: AttendanceEventLike[];
  records: AttendanceRecordLike[];
}): {
  kind: AttendanceMeetingKind;
  weekStart: string;
  date: string;
  attendance: number | null;
  inPersonAttendance: number | null;
  onlineAttendance: number | null;
  skipped: boolean;
  manualSkip: boolean;
  skipReason: string | null;
  automaticSkip: boolean;
  automaticReason: string | null;
  circuitVisit: boolean;
  onlineExpected: boolean;
}[] {
  const monthPrefix = `${String(params.year).padStart(4, "0")}-${String(params.month).padStart(2, "0")}`;
  const firstOfMonth = `${monthPrefix}-01`;
  const lastDayDate = new Date(Date.UTC(params.year, params.month, 0));
  const lastDayStr = `${monthPrefix}-${String(lastDayDate.getUTCDate()).padStart(2, "0")}`;

  const byKey: Record<string, AttendanceRecordLike> = {};
  for (let i = 0; i < params.records.length; i += 1) {
    const r = params.records[i];
    if (r) {
      byKey[`r:${r.recordKey}`] = r;
    }
  }

  const mwOff = midweekOffsetForDay(params.midweekDay);
  const weOff = weekendOffsetForDay(params.weekendDay);
  const startMon = mondayOfDate(firstOfMonth);
  const endMon = mondayOfDate(lastDayStr);

  const slots: {
    kind: AttendanceMeetingKind;
    weekStart: string;
    date: string;
    attendance: number | null;
    inPersonAttendance: number | null;
    onlineAttendance: number | null;
    skipped: boolean;
    manualSkip: boolean;
    skipReason: string | null;
    automaticSkip: boolean;
    automaticReason: string | null;
    circuitVisit: boolean;
    onlineExpected: boolean;
  }[] = [];

  let cursor = startMon;
  for (let guard = 0; guard < 8 && cursor <= endMon; guard += 1) {
    const candidates: { kind: AttendanceMeetingKind; date: string }[] = [
      { kind: "midweek", date: addDaysIso(cursor, mwOff) },
      { kind: "weekend", date: addDaysIso(cursor, weOff) },
    ];
    for (let c = 0; c < candidates.length; c += 1) {
      const cand = candidates[c];
      if (!cand) continue;
      if (!cand.date.startsWith(monthPrefix)) continue;

      let autoSkipReason: string | null = null;
      let isCircuitVisit = false;
      for (let e = 0; e < params.events.length; e += 1) {
        const ev = params.events[e];
        if (!ev) continue;
        if (ev.endDate >= cand.date && ev.startDate <= cand.date) {
          if (ev.eventType === "circuit-visit") {
            isCircuitVisit = true;
          } else if (
            (cand.kind === "midweek" && ev.cancelsMidweek) ||
            (cand.kind === "weekend" && ev.cancelsWeekend)
          ) {
            autoSkipReason = ev.label;
          }
        }
      }

      const key = buildAttendanceRecordKey(cursor, cand.kind);
      const mapKey = `r:${key}`;
      const rec = Object.hasOwn(byKey, mapKey) ? byKey[mapKey] : undefined;
      const manualSkip = rec ? rec.skipped : false;
      const automaticSkip = !manualSkip && autoSkipReason !== null;
      const skipped = manualSkip || automaticSkip;

      slots.push({
        kind: cand.kind,
        weekStart: cursor,
        date: cand.date,
        attendance: rec ? rec.attendance : null,
        inPersonAttendance: rec ? rec.inPersonAttendance : null,
        onlineAttendance: rec ? rec.onlineAttendance : null,
        skipped,
        manualSkip,
        skipReason: manualSkip ? (rec ? rec.skipReason : null) : null,
        automaticSkip,
        automaticReason: automaticSkip ? autoSkipReason : null,
        circuitVisit: rec ? rec.circuitVisit || isCircuitVisit : isCircuitVisit,
        onlineExpected: true,
      });
    }
    cursor = addDaysIso(cursor, 7);
  }

  return slots;
}

export function averageStat(values: number[]): {
  meetings: number;
  total: number;
  average: number | null;
} {
  const count = values.length;
  if (count === 0) {
    return { meetings: 0, total: 0, average: null };
  }
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    total += values[i] ?? 0;
  }
  return { meetings: count, total, average: Math.round(total / count) };
}

export function buildServiceYearAttendance(
  serviceYear: number,
  records: AttendanceRecordLike[],
  todayIso: string,
) {
  const monthSpecs = serviceYearMonths(serviceYear);
  const monthsOut: {
    month: number;
    year: number;
    midweek: {
      meetings: number;
      total: number;
      average: number | null;
      inPerson: { meetings: number; total: number; average: number | null };
      online: { meetings: number; total: number; average: number | null };
    };
    weekend: {
      meetings: number;
      total: number;
      average: number | null;
      inPerson: { meetings: number; total: number; average: number | null };
      online: { meetings: number; total: number; average: number | null };
    };
  }[] = [];

  const mwAll: number[] = [];
  const weAll: number[] = [];

  for (let i = 0; i < monthSpecs.length; i += 1) {
    const spec = monthSpecs[i];
    if (!spec) continue;
    const prefix = `${String(spec.year).padStart(4, "0")}-${String(spec.month).padStart(2, "0")}`;

    const mwTotals: number[] = [];
    const mwInPerson: number[] = [];
    const mwOnline: number[] = [];
    const weTotals: number[] = [];
    const weInPerson: number[] = [];
    const weOnline: number[] = [];

    for (let r = 0; r < records.length; r += 1) {
      const rec = records[r];
      if (!rec || rec.skipped || !rec.meetingDate.startsWith(prefix)) continue;
      if (rec.kind === "midweek") {
        if (rec.attendance !== null) {
          mwTotals.push(rec.attendance);
          mwAll.push(rec.attendance);
        }
        if (rec.inPersonAttendance !== null) mwInPerson.push(rec.inPersonAttendance);
        if (rec.onlineAttendance !== null) mwOnline.push(rec.onlineAttendance);
      } else {
        if (rec.attendance !== null) {
          weTotals.push(rec.attendance);
          weAll.push(rec.attendance);
        }
        if (rec.inPersonAttendance !== null) weInPerson.push(rec.inPersonAttendance);
        if (rec.onlineAttendance !== null) weOnline.push(rec.onlineAttendance);
      }
    }

    const mwStat = averageStat(mwTotals);
    const weStat = averageStat(weTotals);
    monthsOut.push({
      month: spec.month,
      year: spec.year,
      midweek: {
        meetings: mwStat.meetings,
        total: mwStat.total,
        average: mwStat.average,
        inPerson: averageStat(mwInPerson),
        online: averageStat(mwOnline),
      },
      weekend: {
        meetings: weStat.meetings,
        total: weStat.total,
        average: weStat.average,
        inPerson: averageStat(weInPerson),
        online: averageStat(weOnline),
      },
    });
  }

  return {
    serviceYear,
    months: monthsOut,
    averageAttendanceMonth: {
      midweek: averageStat(mwAll).average,
      weekend: averageStat(weAll).average,
    },
    currentServiceYear: currentServiceYearFor(todayIso),
  };
}

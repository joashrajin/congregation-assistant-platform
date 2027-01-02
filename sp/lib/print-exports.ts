import {
  lookupParticipantDisplayName,
  type ParticipantIndex,
} from "./participant-lookup";

export type CsvPrimitive = string | number | boolean | null | undefined;

export interface PrintableTableData {
  title: string;
  headers: string[];
  rows: string[][];
  csv: string;
}

export interface PrintableWeekRow {
  id: number;
  weekUid: string;
  weekDate: string;
  bibleReading: string | null;
  meetingDate: string;
  weekendDate: string;
  scheduleMonth: string;
  cancelled: boolean;
  circuitVisit: boolean;
}

export interface PrintablePartRow {
  id: number;
  weekId: number;
  section: string;
  partNumber: number;
  title: string;
  duration: number | null;
  partType: string;
  requiresAssistant: boolean;
  assignedParticipantId: number | null;
  assistantParticipantId: number | null;
}

export interface PrintableS1Totals {
  totalReports: number;
  publishersReporting: number;
  auxiliaryPioneers: number;
  totalHours: number;
  totalBibleStudies: number;
}

export interface PrintableBranchSubmission {
  periodKey: string;
  month: number;
  year: number;
  state: string;
  sentAt: string | null;
  sentReportCount: number | null;
  lateReportCount: number;
}

export interface PrintableAttendanceRow {
  weekStart: string;
  kind: string;
  meetingDate: string;
  attendance: number | null;
  inPersonAttendance: number | null;
  onlineAttendance: number | null;
  skipped: boolean;
  skipReason: string | null;
  circuitVisit: boolean;
}

export interface PrintableMemorialRow {
  year: number;
  eventDate: string;
  inPersonAttendance: number | null;
  onlineAttendance: number | null;
  attendance: number | null;
  partakers: number | null;
}

export interface PrintableHallDutyRow {
  weekStart: string;
  duty: string;
  holderPeerId: string;
  localGroupLabel: string | null;
}

export interface PrintablePublicTalkRow {
  talkDate: string;
  outlineNumber: number | null;
  title: string;
  songNumber: number | null;
  speakerName: string;
  speakerCongregation: string;
  chairmanName: string | null;
  watchtowerReaderName: string | null;
  hospitalityGroup: string | null;
  hospitalityHostName: string | null;
  isDraft: boolean;
}

export interface PrintableAwayTalkRow {
  talkDate: string;
  speakerName: string;
  hostCongregation: string;
  outlineNumber: number | null;
  title: string;
  notes: string | null;
}

export interface PrintableFieldServiceArrangementRow {
  groupLabel: string;
  weekday: number;
  startTime: string;
  locationLabel: string;
  locationNotes: string | null;
  meetingType: string;
  active: boolean;
}

export interface PrintableGroupVisitRow {
  groupLabel: string;
  visitDate: string;
  endDate: string | null;
  overseerName: string | null;
  status: string;
  notes: string | null;
}

export interface PrintableTerritoryRow {
  code: string;
  label: string;
  category: string;
  assigneeName: string | null;
  checkedOutDate: string | null;
  dueDate: string | null;
  lastWorkedDate: string | null;
  notes: string | null;
}

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/**
 * Escapes untrusted text for safe insertion into HTML element bodies or quoted attributes.
 */
export function escapeHtml(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function startsWithFormulaTrigger(text: string): boolean {
  if (text.length === 0) return false;
  const first = text.charAt(0);
  if (
    first === "=" ||
    first === "+" ||
    first === "-" ||
    first === "@" ||
    first === "\t" ||
    first === "\r"
  ) {
    return true;
  }
  const trimmed = text.trimStart();
  if (trimmed.length === 0) return false;
  const trimmedFirst = trimmed.charAt(0);
  return (
    trimmedFirst === "=" ||
    trimmedFirst === "+" ||
    trimmedFirst === "-" ||
    trimmedFirst === "@"
  );
}

/**
 * Escapes a single CSV cell per RFC 4180 and neutralizes spreadsheet formula injection.
 */
export function escapeCsvCell(value: CsvPrimitive): string {
  if (value === null || value === undefined) return "";
  const raw = String(value);
  const safe = startsWithFormulaTrigger(raw) ? `'${raw}` : raw;
  if (
    safe.includes(",") ||
    safe.includes('"') ||
    safe.includes("\n") ||
    safe.includes("\r")
  ) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

export function buildCsv(
  headers: readonly string[],
  rows: readonly (readonly CsvPrimitive[])[],
): string {
  const lines: string[] = [];
  lines.push(headers.map((h) => escapeCsvCell(h)).join(","));
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row) {
      lines.push(row.map((cell) => escapeCsvCell(cell)).join(","));
    }
  }
  return lines.join("\n");
}

export function csvDataUri(csv: string): string {
  return `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`;
}

export interface WorkspaceSettingsNameRow {
  congregationName: string;
}

export function resolveCongregationName(
  settingsRows: readonly WorkspaceSettingsNameRow[],
): string {
  const settings = settingsRows[0];
  return settings ? settings.congregationName : "Congregation";
}

export function formatWeekdayLabel(weekday: number): string {
  if (Number.isInteger(weekday) && weekday >= 0 && weekday <= 6) {
    const name = WEEKDAY_NAMES[weekday];
    if (name) return name;
  }
  return `Day ${String(weekday)}`;
}

function formatPartAssigneeLabel(
  participantsById: ParticipantIndex,
  participantId: number | null,
): string {
  if (participantId === null) return "Unassigned";
  return lookupParticipantDisplayName(participantsById, participantId) ?? "Assigned";
}

function sectionLabel(section: string): string {
  if (section === "treasures") return "Treasures";
  if (section === "ministry") return "Ministry";
  if (section === "living") return "Living";
  if (section === "weekend") return "Weekend";
  return section;
}

export function formatSchedulePrintExport(
  weeks: readonly PrintableWeekRow[],
  parts: readonly PrintablePartRow[],
  participantsById: ParticipantIndex,
): PrintableTableData {
  const partsByWeek: Record<string, PrintablePartRow[]> = {};
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) continue;
    const key = `w:${part.weekId}`;
    const existing = Object.hasOwn(partsByWeek, key) ? partsByWeek[key] : undefined;
    if (existing) {
      existing.push(part);
    } else {
      partsByWeek[key] = [part];
    }
  }

  const headers = [
    "Week",
    "Midweek date",
    "Weekend date",
    "Bible reading",
    "Section",
    "Part #",
    "Title",
    "Duration (min)",
    "Assignee",
    "Assistant",
  ];
  const rows: string[][] = [];

  for (let i = 0; i < weeks.length; i += 1) {
    const week = weeks[i];
    if (!week) continue;
    const weekStatusSuffix = week.cancelled
      ? " (Cancelled)"
      : week.circuitVisit
        ? " (Circuit visit)"
        : "";
    const weekLabel = `${week.weekDate}${weekStatusSuffix}`;
    const key = `w:${week.id}`;
    const weekParts = Object.hasOwn(partsByWeek, key) ? (partsByWeek[key] ?? []) : [];

    if (weekParts.length === 0) {
      rows.push([
        weekLabel,
        week.meetingDate,
        week.weekendDate,
        week.bibleReading ?? "",
        "",
        "",
        week.cancelled ? "Meeting cancelled" : "No parts scheduled",
        "",
        "",
        "",
      ]);
      continue;
    }

    for (let j = 0; j < weekParts.length; j += 1) {
      const part = weekParts[j];
      if (!part) continue;
      rows.push([
        weekLabel,
        week.meetingDate,
        week.weekendDate,
        week.bibleReading ?? "",
        sectionLabel(part.section),
        String(part.partNumber),
        part.title,
        part.duration !== null ? String(part.duration) : "",
        formatPartAssigneeLabel(participantsById, part.assignedParticipantId),
        part.assistantParticipantId !== null
          ? formatPartAssigneeLabel(participantsById, part.assistantParticipantId)
          : "",
      ]);
    }
  }

  return {
    title: "Meeting Schedule",
    headers,
    rows,
    csv: buildCsv(headers, rows),
  };
}

export function formatBranchReportPrintExport(
  periodLabel: string,
  totals: PrintableS1Totals,
  submission: PrintableBranchSubmission | null,
  attendanceRows: readonly PrintableAttendanceRow[],
  memorialRow: PrintableMemorialRow | null,
): PrintableTableData {
  const headers = ["Section", "Metric / Date", "Value", "Details"];
  const rows: string[][] = [
    ["S-1 Summary", "Period", periodLabel, submission ? `Status: ${submission.state}` : "Status: running"],
    ["S-1 Summary", "Total reports", String(totals.totalReports), ""],
    ["S-1 Summary", "Active publishers reporting", String(totals.publishersReporting), ""],
    ["S-1 Summary", "Auxiliary pioneers", String(totals.auxiliaryPioneers), ""],
    ["S-1 Summary", "Total hours", String(totals.totalHours), ""],
    ["S-1 Summary", "Total Bible studies", String(totals.totalBibleStudies), ""],
    [
      "S-1 Summary",
      "Late reports included",
      String(submission ? submission.lateReportCount : 0),
      submission && submission.sentAt ? `Sent ${submission.sentAt}` : "Not yet marked sent",
    ],
  ];

  for (let i = 0; i < attendanceRows.length; i += 1) {
    const rec = attendanceRows[i];
    if (!rec) continue;
    const total =
      rec.attendance !== null
        ? rec.attendance
        : (rec.inPersonAttendance ?? 0) + (rec.onlineAttendance ?? 0);
    const details = rec.skipped
      ? `Skipped${rec.skipReason ? `: ${rec.skipReason}` : ""}`
      : `In-person: ${rec.inPersonAttendance ?? 0}, Online: ${rec.onlineAttendance ?? 0}${rec.circuitVisit ? " (Circuit visit)" : ""}`;
    rows.push([
      `Attendance (${rec.kind})`,
      rec.meetingDate,
      rec.skipped ? "—" : String(total),
      details,
    ]);
  }

  if (memorialRow) {
    const memTotal =
      memorialRow.attendance !== null
        ? memorialRow.attendance
        : (memorialRow.inPersonAttendance ?? 0) + (memorialRow.onlineAttendance ?? 0);
    rows.push([
      "Memorial",
      memorialRow.eventDate,
      String(memTotal),
      `In-person: ${memorialRow.inPersonAttendance ?? 0}, Online: ${memorialRow.onlineAttendance ?? 0}, Partakers: ${memorialRow.partakers ?? 0}`,
    ]);
  }

  return {
    title: `S-1 Branch Report & Attendance — ${periodLabel}`,
    headers,
    rows,
    csv: buildCsv(headers, rows),
  };
}

export function formatHallRotaPrintExport(
  duties: readonly PrintableHallDutyRow[],
  peerNamesById: Record<string, string>,
): PrintableTableData {
  const headers = ["Week starting", "Duty", "Congregation", "Assigned group"];
  const rows: string[][] = [];

  for (let i = 0; i < duties.length; i += 1) {
    const duty = duties[i];
    if (!duty) continue;
    const peerKey = `p:${duty.holderPeerId}`;
    const congName = Object.hasOwn(peerNamesById, peerKey)
      ? (peerNamesById[peerKey] ?? duty.holderPeerId)
      : duty.holderPeerId;
    const dutyLabel =
      duty.duty === "cleaning"
        ? "Cleaning"
        : duty.duty === "gardening"
          ? "Gardening"
          : duty.duty;
    rows.push([
      duty.weekStart,
      dutyLabel,
      congName,
      duty.localGroupLabel ?? "",
    ]);
  }

  return {
    title: "Shared Kingdom Hall Rota",
    headers,
    rows,
    csv: buildCsv(headers, rows),
  };
}

export function formatPublicTalksPrintExport(
  talks: readonly PrintablePublicTalkRow[],
  awayTalks: readonly PrintableAwayTalkRow[],
): PrintableTableData {
  const headers = [
    "Type",
    "Date",
    "Outline #",
    "Talk title",
    "Speaker",
    "Congregation",
    "Chairman / Reader",
    "Hospitality",
  ];
  const rows: string[][] = [];

  for (let i = 0; i < talks.length; i += 1) {
    const talk = talks[i];
    if (!talk) continue;
    const chairmanParts: string[] = [];
    if (talk.chairmanName) chairmanParts.push(`Ch: ${talk.chairmanName}`);
    if (talk.watchtowerReaderName) chairmanParts.push(`WT: ${talk.watchtowerReaderName}`);
    const hospParts: string[] = [];
    if (talk.hospitalityGroup) hospParts.push(talk.hospitalityGroup);
    if (talk.hospitalityHostName) hospParts.push(talk.hospitalityHostName);

    rows.push([
      talk.isDraft ? "Home (Draft)" : "Home",
      talk.talkDate,
      talk.outlineNumber !== null ? String(talk.outlineNumber) : "",
      talk.title,
      talk.speakerName,
      talk.speakerCongregation,
      chairmanParts.join(" · "),
      hospParts.join(" — "),
    ]);
  }

  for (let i = 0; i < awayTalks.length; i += 1) {
    const away = awayTalks[i];
    if (!away) continue;
    rows.push([
      "Away",
      away.talkDate,
      away.outlineNumber !== null ? String(away.outlineNumber) : "",
      away.title,
      away.speakerName,
      away.hostCongregation,
      "",
      away.notes ?? "",
    ]);
  }

  return {
    title: "Public Talk Programme & Away Talks",
    headers,
    rows,
    csv: buildCsv(headers, rows),
  };
}

export function formatFieldServicePrintExport(
  arrangements: readonly PrintableFieldServiceArrangementRow[],
  visits: readonly PrintableGroupVisitRow[],
): PrintableTableData {
  const headers = ["Record type", "Day / Date", "Time / Status", "Group", "Location / Overseer", "Notes"];
  const rows: string[][] = [];

  for (let i = 0; i < arrangements.length; i += 1) {
    const arr = arrangements[i];
    if (!arr) continue;
    rows.push([
      arr.active ? `Arrangement (${arr.meetingType})` : `Arrangement (inactive)`,
      formatWeekdayLabel(arr.weekday),
      arr.startTime,
      arr.groupLabel,
      arr.locationLabel,
      arr.locationNotes ?? "",
    ]);
  }

  for (let i = 0; i < visits.length; i += 1) {
    const visit = visits[i];
    if (!visit) continue;
    const dateRange = visit.endDate ? `${visit.visitDate} to ${visit.endDate}` : visit.visitDate;
    rows.push([
      "Group visit",
      dateRange,
      visit.status,
      visit.groupLabel,
      visit.overseerName ?? "",
      visit.notes ?? "",
    ]);
  }

  return {
    title: "Field Service Arrangements & Group Visits",
    headers,
    rows,
    csv: buildCsv(headers, rows),
  };
}

export function formatTerritoriesPrintExport(
  territories: readonly PrintableTerritoryRow[],
): PrintableTableData {
  const headers = [
    "Code",
    "Territory",
    "Category",
    "Assigned to",
    "Checked out",
    "Due",
    "Last worked",
    "Notes",
  ];
  const rows: string[][] = [];

  for (let i = 0; i < territories.length; i += 1) {
    const t = territories[i];
    if (!t) continue;
    rows.push([
      t.code,
      t.label,
      t.category,
      t.assigneeName ?? "Unassigned",
      t.checkedOutDate ?? "",
      t.dueDate ?? "",
      t.lastWorkedDate ?? "",
      t.notes ?? "",
    ]);
  }

  return {
    title: "Territory Record Sheet",
    headers,
    rows,
    csv: buildCsv(headers, rows),
  };
}

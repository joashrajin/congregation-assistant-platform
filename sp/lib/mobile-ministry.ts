export type FieldServiceMeetingType = "midweek" | "weekend" | "special";
export type GroupVisitStatus = "scheduled" | "completed" | "cancelled";

export function canManageMinistrySchedules(mode: string, roleKind: string): boolean {
  if (mode === "admin") return true;
  return (
    roleKind === "service_overseer" ||
    roleKind === "coordinator" ||
    roleKind === "secretary" ||
    roleKind === "elder"
  );
}

export function canManagePublicTalks(mode: string, roleKind: string): boolean {
  if (mode === "admin") return true;
  return (
    roleKind === "public_talk_coordinator" ||
    roleKind === "coordinator" ||
    roleKind === "secretary" ||
    roleKind === "elder"
  );
}

export function isValidTimeHHMM(raw: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(raw);
}

export function isValidMeetingType(raw: string): boolean {
  return raw === "midweek" || raw === "weekend" || raw === "special";
}

export function parseMeetingType(raw: string): FieldServiceMeetingType {
  if (raw === "weekend") return "weekend";
  if (raw === "special") return "special";
  return "midweek";
}

export function parseGroupVisitStatus(raw: string): GroupVisitStatus {
  if (raw === "completed") return "completed";
  if (raw === "cancelled") return "cancelled";
  return "scheduled";
}

export function sanitizeHttpsUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (!trimmed.startsWith("https://") || trimmed.length > 500) return null;
  return trimmed;
}

export function addDaysIso(isoDate: string, days: number): string {
  const parsed = Date.parse(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(parsed)) return isoDate;
  const next = new Date(parsed + days * 86_400_000);
  return next.toISOString().slice(0, 10);
}

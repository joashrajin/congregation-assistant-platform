import {
  decryptEnvelope,
  encryptEnvelope,
  readValidConfiguredKeys,
} from "./crypto";

export const SHEPHERDING_NOTE_PURPOSE = "clm.shepherding.note";
export const EMERGENCY_RECORD_PURPOSE = "clm.emergency.record";

export function isElderAuthorized(mode: string, roleKind: string): boolean {
  if (roleKind === "elder" || roleKind === "coordinator" || roleKind === "secretary") {
    return true;
  }
  return mode === "admin" && (roleKind === "admin" || roleKind === "service_overseer");
}

export function canManageTerritories(mode: string, roleKind: string): boolean {
  if (mode === "admin") return true;
  return (
    roleKind === "territory_servant" ||
    roleKind === "service_overseer" ||
    roleKind === "coordinator" ||
    roleKind === "secretary"
  );
}

export function canManageEmergency(mode: string, roleKind: string): boolean {
  if (mode === "admin") {
    return (
      roleKind === "admin" ||
      roleKind === "coordinator" ||
      roleKind === "secretary" ||
      roleKind === "service_overseer"
    );
  }
  return roleKind === "coordinator" || roleKind === "secretary";
}

export function encryptProtectedText(
  purpose: string,
  recordId: string,
  plaintext: string,
): { ok: true; ciphertext: string } | { ok: false } {
  const keys = readValidConfiguredKeys();
  if (!keys) return { ok: false };
  try {
    const ciphertext = encryptEnvelope(plaintext, { purpose, recordId }, keys.dataKey);
    return { ok: true, ciphertext };
  } catch {
    return { ok: false };
  }
}

export function decryptProtectedText(
  purpose: string,
  recordId: string,
  ciphertext: string | null | undefined,
): { ok: true; plaintext: string } | { ok: false } {
  if (!ciphertext || ciphertext.trim() === "") {
    return { ok: true, plaintext: "" };
  }
  const keys = readValidConfiguredKeys();
  if (!keys) return { ok: false };
  try {
    const plaintext = decryptEnvelope(ciphertext, { purpose, recordId }, keys.dataKey);
    return { ok: true, plaintext };
  } catch {
    return { ok: false };
  }
}

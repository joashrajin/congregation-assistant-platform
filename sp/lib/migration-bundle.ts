import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { decodeKeyMaterial } from "./crypto";
import {
  MOBILE_NEVER_EXPIRES,
  MOBILE_NEVER_EXPIRES_ISO,
  defaultPlanForParticipant,
  isValidIsoDate,
  parseMobileDateTimeMs,
  validateCanonicalP256PublicKey,
} from "./mobile-auth";
import { normalizeAndValidateTimezone } from "./validation";

export const MIGRATION_BUNDLE_FORMAT = "clm-migration-v1";
export const MIGRATION_BUNDLE_ALG = "A256GCM";
export const MIGRATION_BUNDLE_KDF = "hkdf-sha256";
export const MIGRATION_BUNDLE_SCHEMA_VERSION = 1;
const MIGRATION_BUNDLE_MAX_BYTES = 5 * 1024 * 1024;
const MIGRATION_HKDF_INFO = "clm-migration-v1:bundle";
const MIGRATION_AAD = "clm-migration-v1|A256GCM";

const UID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const HEX64_PATTERN = /^[a-f0-9]{64}$/;
const MONTH_PATTERN = /^\d{4}-\d{2}$/;
const B64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const SCOPE_PATTERN = /^[a-z0-9-]+:[a-z0-9-]+$/;

const MAX_PARTICIPANTS = 2000;
const MAX_WEEKS = 500;
const MAX_PARTS = 5000;
const MAX_DEVICES = 500;
const MAX_DEFERRED_MODULES = 50;
const MAX_SCOPES_PER_DEVICE = 40;

export type MigrationMidweekDay = "monday" | "tuesday" | "wednesday" | "thursday" | "friday";
export type MigrationWeekendDay = "saturday" | "sunday";
export type MigrationRoleKind =
  | "publisher"
  | "group_overseer"
  | "ministerial_servant"
  | "elder"
  | "secretary"
  | "coordinator";
export type MigrationSection = "treasures" | "ministry" | "living" | "weekend";

export interface MigrationSourceSite {
  congregationName: string;
  timezone: string;
  midweekMeetingDay: MigrationMidweekDay;
  weekendMeetingDay: MigrationWeekendDay;
  publicTalkLabel: string;
  privacyNoticeEnabled: boolean;
  privacyNoticeRevision: number;
  privacyNoticeText: string | null;
  privacyNoticeButtonLabel: string;
}

export interface MigrationParticipant {
  participantUid: string;
  displayName: string;
  groupLabel: string | null;
  roleKind: MigrationRoleKind;
  active: boolean;
  privacyNoticeRevisionAck: number;
}

export interface MigrationMeetingWeek {
  weekUid: string;
  weekDate: string;
  bibleReading: string | null;
  meetingDate: string;
  weekendDate: string;
  scheduleMonth: string;
  cancelled: boolean;
  circuitVisit: boolean;
  rescheduled: boolean;
  archived: boolean;
  rowVersion: string;
}

export interface MigrationMeetingPart {
  partUid: string;
  weekUid: string;
  section: MigrationSection;
  partNumber: number;
  title: string;
  duration: number | null;
  partType: string;
  requiresAssistant: boolean;
  assignedParticipantUid: string | null;
  assistantParticipantUid: string | null;
}

export interface MigrationMobileDevice {
  deviceUid: string;
  participantUid: string;
  mode: "participant" | "admin";
  platform: "android" | "web";
  deviceName: string;
  appVersion: string;
  publicKeySpkiB64: string;
  scopes: string[];
  accessTokenHash: string;
  accessExpiresAt: string;
  refreshTokenHash: string;
  refreshExpiresAt: string;
  inboxVersionTokenHash: string | null;
  lastSeenAt: string | null;
}

export interface MigrationDeferredModule {
  module: string;
  count: number;
}

export interface MigrationBundleV1 {
  schemaVersion: 1;
  exportedAt: string;
  sourceSite: MigrationSourceSite;
  participants: MigrationParticipant[];
  meetingWeeks: MigrationMeetingWeek[];
  meetingParts: MigrationMeetingPart[];
  mobileDevices: MigrationMobileDevice[];
  deferredModules: MigrationDeferredModule[];
}

export interface MigrationBundleSummary {
  congregationName: string;
  exportedAt: string;
  participantCount: number;
  weekCount: number;
  partCount: number;
  deviceCount: number;
  deferredModules: MigrationDeferredModule[];
}

export function migrationUidKey(uid: string): string {
  return `u:${uid}`;
}

export function hasMigrationUid(index: Record<string, true>, uid: string): boolean {
  const key = migrationUidKey(uid);
  return Object.hasOwn(index, key) && index[key] === true;
}

function deriveTransferSubkey(transferKey: Buffer, salt: Buffer): Buffer {
  const derived = hkdfSync(
    "sha256",
    transferKey,
    salt,
    Buffer.from(MIGRATION_HKDF_INFO, "utf8"),
    32,
  );
  return Buffer.from(derived);
}

function decodeB64UrlField(value: unknown, fieldName: string, expectedLen: number): Buffer {
  if (typeof value !== "string" || value.length === 0 || !B64URL_PATTERN.test(value)) {
    throw new Error(`migration_envelope_invalid: Invalid ${fieldName} encoding.`);
  }
  const buf = Buffer.from(value, "base64url");
  if (expectedLen > 0 && buf.length !== expectedLen) {
    throw new Error(`migration_envelope_invalid: Invalid ${fieldName} length.`);
  }
  const reencoded = buf.toString("base64url") as string;
  if (reencoded !== value) {
    throw new Error(`migration_envelope_invalid: Non-canonical ${fieldName} encoding.`);
  }
  return buf;
}

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`migration_bundle_invalid: ${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function asArray(value: unknown, label: string, maxLen: number): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`migration_bundle_invalid: ${label} must be an array.`);
  }
  const items = value as unknown[];
  if (items.length > maxLen) {
    throw new Error(`migration_bundle_invalid: ${label} exceeds maximum of ${String(maxLen)} entries.`);
  }
  return items;
}

function reqString(obj: Record<string, unknown>, key: string, minLen: number, maxLen: number, label: string): string {
  const raw = obj[key];
  if (typeof raw !== "string") {
    throw new Error(`migration_bundle_invalid: ${label} must be a string.`);
  }
  const trimmed = raw.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) {
    throw new Error(`migration_bundle_invalid: ${label} length is out of range.`);
  }
  return trimmed;
}

function optString(obj: Record<string, unknown>, key: string, maxLen: number, label: string): string | null {
  const raw = obj[key];
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw !== "string") {
    throw new Error(`migration_bundle_invalid: ${label} must be a string or null.`);
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    return null;
  }
  if (trimmed.length > maxLen) {
    throw new Error(`migration_bundle_invalid: ${label} exceeds ${String(maxLen)} characters.`);
  }
  return trimmed;
}

function optBool(obj: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const raw = obj[key];
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === "boolean") return raw;
  throw new Error(`migration_bundle_invalid: ${key} must be a boolean.`);
}

function optNonNegInt(obj: Record<string, unknown>, key: string, fallback: number, maxVal: number): number {
  const raw = obj[key];
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > maxVal) {
    throw new Error(`migration_bundle_invalid: ${key} must be an integer between 0 and ${String(maxVal)}.`);
  }
  return raw;
}

function normalizeTimestampToIso(raw: unknown, label: string, allowNever: boolean): string {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new Error(`migration_bundle_invalid: ${label} must be a timestamp string.`);
  }
  const trimmed = raw.trim();
  if (allowNever && (trimmed === MOBILE_NEVER_EXPIRES || trimmed === MOBILE_NEVER_EXPIRES_ISO)) {
    return MOBILE_NEVER_EXPIRES_ISO;
  }
  const ms = parseMobileDateTimeMs(trimmed);
  if (!Number.isFinite(ms)) {
    throw new Error(`migration_bundle_invalid: ${label} is not a valid timestamp.`);
  }
  return new Date(ms).toISOString();
}

function parseMidweekDay(raw: unknown): MigrationMidweekDay {
  if (
    raw === "monday" ||
    raw === "tuesday" ||
    raw === "wednesday" ||
    raw === "thursday" ||
    raw === "friday"
  ) {
    return raw;
  }
  throw new Error("migration_bundle_invalid: midweekMeetingDay must be monday through friday.");
}

function parseWeekendDay(raw: unknown): MigrationWeekendDay {
  if (raw === "saturday" || raw === "sunday") {
    return raw;
  }
  throw new Error("migration_bundle_invalid: weekendMeetingDay must be saturday or sunday.");
}

function parseRoleKind(raw: unknown): MigrationRoleKind {
  if (
    raw === "publisher" ||
    raw === "group_overseer" ||
    raw === "ministerial_servant" ||
    raw === "elder" ||
    raw === "secretary" ||
    raw === "coordinator"
  ) {
    return raw;
  }
  throw new Error("migration_bundle_invalid: Unsupported participant roleKind.");
}

function parseSection(raw: unknown): MigrationSection {
  if (raw === "treasures" || raw === "ministry" || raw === "living" || raw === "weekend") {
    return raw;
  }
  throw new Error("migration_bundle_invalid: Unsupported meeting part section.");
}

function normalizeDeferredModules(raw: unknown): MigrationDeferredModule[] {
  const out: MigrationDeferredModule[] = [];
  if (raw === undefined || raw === null) {
    return out;
  }
  if (Array.isArray(raw)) {
    const items = raw as unknown[];
    if (items.length > MAX_DEFERRED_MODULES) {
      throw new Error("migration_bundle_invalid: Too many deferredModules entries.");
    }
    for (let i = 0; i < items.length; i += 1) {
      const entry = asObject(items[i], "deferredModules item");
      const moduleName = reqString(entry, "module", 1, 64, "deferredModules.module");
      const count = optNonNegInt(entry, "count", 0, 10000000);
      out.push({ module: moduleName, count });
    }
    return out;
  }
  if (typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    if (keys.length > MAX_DEFERRED_MODULES) {
      throw new Error("migration_bundle_invalid: Too many deferredModules entries.");
    }
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i] ?? "";
      const v = record[k];
      if (k.trim() === "" || k.length > 64) {
        throw new Error("migration_bundle_invalid: Invalid deferredModules key.");
      }
      if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 10000000) {
        throw new Error("migration_bundle_invalid: deferredModules counts must be non-negative integers.");
      }
      out.push({ module: k.trim(), count: v });
    }
    return out;
  }
  throw new Error("migration_bundle_invalid: deferredModules must be an array or object.");
}

export function encryptMigrationBundle(
  payload: MigrationBundleV1,
  transferKeyRaw: string,
): string {
  const transferKey = decodeKeyMaterial(transferKeyRaw);
  if (!transferKey) {
    throw new Error("migration_key_invalid: Transfer key must be 32 bytes (hex, base64, hex:, or base64:).");
  }
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const aesKey = deriveTransferSubkey(transferKey, salt);
  const cipher = createCipheriv("aes-256-gcm", aesKey, iv);
  cipher.setAAD(Buffer.from(MIGRATION_AAD, "utf8"));
  const plaintext = JSON.stringify(payload);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    format: MIGRATION_BUNDLE_FORMAT,
    alg: MIGRATION_BUNDLE_ALG,
    kdf: MIGRATION_BUNDLE_KDF,
    salt: salt.toString("base64url") as string,
    iv: iv.toString("base64url") as string,
    tag: tag.toString("base64url") as string,
    ct: ciphertext.toString("base64url") as string,
  });
}

export function decryptAndValidateMigrationBundle(
  rawEnvelope: string,
  transferKeyRaw: string,
): MigrationBundleV1 {
  const transferKey = decodeKeyMaterial(transferKeyRaw);
  if (!transferKey) {
    throw new Error("migration_key_invalid: Transfer key must be 32 bytes (hex, base64, hex:, or base64:).");
  }
  const trimmed = rawEnvelope.trim();
  if (trimmed === "") {
    throw new Error("migration_envelope_invalid: Paste the encrypted migration bundle JSON.");
  }
  if (Buffer.byteLength(trimmed, "utf8") > MIGRATION_BUNDLE_MAX_BYTES) {
    throw new Error("migration_envelope_invalid: Encrypted migration bundle exceeds 5 MiB limit.");
  }

  let parsedEnvelope: unknown;
  try {
    parsedEnvelope = JSON.parse(trimmed);
  } catch {
    throw new Error("migration_envelope_invalid: Bundle is not valid JSON.");
  }
  const envObj = asObject(parsedEnvelope, "envelope");
  if (
    envObj.format !== MIGRATION_BUNDLE_FORMAT ||
    envObj.alg !== MIGRATION_BUNDLE_ALG ||
    envObj.kdf !== MIGRATION_BUNDLE_KDF
  ) {
    throw new Error("migration_envelope_invalid: Unsupported migration bundle format or cipher.");
  }

  const salt = decodeB64UrlField(envObj.salt, "salt", 16);
  const iv = decodeB64UrlField(envObj.iv, "iv", 12);
  const tag = decodeB64UrlField(envObj.tag, "tag", 16);
  const ciphertext = decodeB64UrlField(envObj.ct, "ciphertext", 0);
  if (ciphertext.length === 0) {
    throw new Error("migration_envelope_invalid: Ciphertext must not be empty.");
  }

  let plaintext: string;
  try {
    const aesKey = deriveTransferSubkey(transferKey, salt);
    const decipher = createDecipheriv("aes-256-gcm", aesKey, iv);
    decipher.setAAD(Buffer.from(MIGRATION_AAD, "utf8"));
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    plaintext = decrypted.toString("utf8") as string;
  } catch {
    throw new Error("migration_decrypt_failed: Could not decrypt bundle. Check the transfer key and file integrity.");
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(plaintext);
  } catch {
    throw new Error("migration_bundle_invalid: Decrypted bundle payload is not valid JSON.");
  }
  const root = asObject(parsedBody, "bundle");
  if (root.schemaVersion !== MIGRATION_BUNDLE_SCHEMA_VERSION) {
    throw new Error("migration_bundle_invalid: Unsupported bundle schemaVersion.");
  }

  const exportedAt = normalizeTimestampToIso(root.exportedAt, "exportedAt", false);

  const siteObj = asObject(root.sourceSite, "sourceSite");
  const tzResult = normalizeAndValidateTimezone(reqString(siteObj, "timezone", 2, 64, "sourceSite.timezone"));
  if (!tzResult.ok) {
    throw new Error(`migration_bundle_invalid: ${tzResult.message ?? "Invalid sourceSite timezone."}`);
  }
  const timezoneValue = tzResult.value;
  if (!timezoneValue) {
    throw new Error("migration_bundle_invalid: Invalid sourceSite timezone.");
  }
  const privacyNoticeText = optString(siteObj, "privacyNoticeText", 6000, "sourceSite.privacyNoticeText");
  const privacyButtonRaw = optString(siteObj, "privacyNoticeButtonLabel", 40, "sourceSite.privacyNoticeButtonLabel");
  const sourceSite: MigrationSourceSite = {
    congregationName: reqString(siteObj, "congregationName", 2, 120, "sourceSite.congregationName"),
    timezone: timezoneValue,
    midweekMeetingDay: parseMidweekDay(siteObj.midweekMeetingDay),
    weekendMeetingDay: parseWeekendDay(siteObj.weekendMeetingDay),
    publicTalkLabel: reqString(siteObj, "publicTalkLabel", 1, 60, "sourceSite.publicTalkLabel"),
    privacyNoticeEnabled: optBool(siteObj, "privacyNoticeEnabled", false),
    privacyNoticeRevision: Math.max(1, optNonNegInt(siteObj, "privacyNoticeRevision", 1, 999999)),
    privacyNoticeText,
    privacyNoticeButtonLabel: privacyButtonRaw ?? "I have read and understand",
  };

  const participantItems = asArray(root.participants, "participants", MAX_PARTICIPANTS);
  const participantUids: Record<string, true> = {};
  const participantsByUid: Record<string, MigrationParticipant> = {};
  const participants: MigrationParticipant[] = [];
  for (let i = 0; i < participantItems.length; i += 1) {
    const pObj = asObject(participantItems[i], "participant");
    const participantUid = reqString(pObj, "participantUid", 8, 64, "participant.participantUid");
    if (!UID_PATTERN.test(participantUid)) {
      throw new Error("migration_bundle_invalid: Invalid participantUid format.");
    }
    if (hasMigrationUid(participantUids, participantUid)) {
      throw new Error("migration_bundle_invalid: Duplicate participantUid in bundle.");
    }
    const participantRecord: MigrationParticipant = {
      participantUid,
      displayName: reqString(pObj, "displayName", 2, 120, "participant.displayName"),
      groupLabel: optString(pObj, "groupLabel", 60, "participant.groupLabel"),
      roleKind: parseRoleKind(pObj.roleKind),
      active: optBool(pObj, "active", true),
      privacyNoticeRevisionAck: optNonNegInt(pObj, "privacyNoticeRevisionAck", 0, 999999),
    };
    const pKey = migrationUidKey(participantUid);
    participantUids[pKey] = true;
    participantsByUid[pKey] = participantRecord;
    participants.push(participantRecord);
  }

  const weekItems = asArray(root.meetingWeeks, "meetingWeeks", MAX_WEEKS);
  const weekUids: Record<string, true> = {};
  const meetingWeeks: MigrationMeetingWeek[] = [];
  for (let i = 0; i < weekItems.length; i += 1) {
    const wObj = asObject(weekItems[i], "meetingWeek");
    const weekUid = reqString(wObj, "weekUid", 8, 64, "meetingWeek.weekUid");
    if (!UID_PATTERN.test(weekUid)) {
      throw new Error("migration_bundle_invalid: Invalid weekUid format.");
    }
    if (hasMigrationUid(weekUids, weekUid)) {
      throw new Error("migration_bundle_invalid: Duplicate weekUid in bundle.");
    }
    weekUids[migrationUidKey(weekUid)] = true;

    const meetingDate = reqString(wObj, "meetingDate", 10, 10, "meetingWeek.meetingDate");
    const weekendDate = reqString(wObj, "weekendDate", 10, 10, "meetingWeek.weekendDate");
    if (!isValidIsoDate(meetingDate) || !isValidIsoDate(weekendDate)) {
      throw new Error("migration_bundle_invalid: meetingWeek dates must be YYYY-MM-DD.");
    }
    const scheduleMonth = reqString(wObj, "scheduleMonth", 7, 7, "meetingWeek.scheduleMonth");
    if (!MONTH_PATTERN.test(scheduleMonth)) {
      throw new Error("migration_bundle_invalid: scheduleMonth must be YYYY-MM.");
    }
    const rowVersionRaw = optString(wObj, "rowVersion", 64, "meetingWeek.rowVersion");
    const rowVersion =
      rowVersionRaw && rowVersionRaw.length >= 8
        ? rowVersionRaw
        : (randomBytes(16).toString("hex") as string);

    meetingWeeks.push({
      weekUid,
      weekDate: reqString(wObj, "weekDate", 2, 60, "meetingWeek.weekDate"),
      bibleReading: optString(wObj, "bibleReading", 120, "meetingWeek.bibleReading"),
      meetingDate,
      weekendDate,
      scheduleMonth,
      cancelled: optBool(wObj, "cancelled", false),
      circuitVisit: optBool(wObj, "circuitVisit", false),
      rescheduled: optBool(wObj, "rescheduled", false),
      archived: optBool(wObj, "archived", false),
      rowVersion,
    });
  }

  const partItems = asArray(root.meetingParts, "meetingParts", MAX_PARTS);
  const partUids: Record<string, true> = {};
  const meetingParts: MigrationMeetingPart[] = [];
  for (let i = 0; i < partItems.length; i += 1) {
    const ptObj = asObject(partItems[i], "meetingPart");
    const partUid = reqString(ptObj, "partUid", 8, 64, "meetingPart.partUid");
    if (!UID_PATTERN.test(partUid)) {
      throw new Error("migration_bundle_invalid: Invalid partUid format.");
    }
    if (hasMigrationUid(partUids, partUid)) {
      throw new Error("migration_bundle_invalid: Duplicate partUid in bundle.");
    }
    partUids[migrationUidKey(partUid)] = true;

    const weekUid = reqString(ptObj, "weekUid", 8, 64, "meetingPart.weekUid");
    if (!hasMigrationUid(weekUids, weekUid)) {
      throw new Error("migration_bundle_invalid: meetingPart references an unknown weekUid.");
    }

    const assignedUid = optString(ptObj, "assignedParticipantUid", 64, "meetingPart.assignedParticipantUid");
    if (assignedUid !== null && !hasMigrationUid(participantUids, assignedUid)) {
      throw new Error("migration_bundle_invalid: meetingPart references an unknown assignedParticipantUid.");
    }

    const assistantUid = optString(ptObj, "assistantParticipantUid", 64, "meetingPart.assistantParticipantUid");
    if (assistantUid !== null && !hasMigrationUid(participantUids, assistantUid)) {
      throw new Error("migration_bundle_invalid: meetingPart references an unknown assistantParticipantUid.");
    }

    const durationRaw = ptObj.duration;
    let duration: number | null = null;
    if (durationRaw !== null && durationRaw !== undefined) {
      if (typeof durationRaw !== "number" || !Number.isInteger(durationRaw) || durationRaw < 0 || durationRaw > 300) {
        throw new Error("migration_bundle_invalid: meetingPart.duration must be an integer 0-300 or null.");
      }
      duration = durationRaw;
    }

    meetingParts.push({
      partUid,
      weekUid,
      section: parseSection(ptObj.section),
      partNumber: optNonNegInt(ptObj, "partNumber", 0, 500),
      title: reqString(ptObj, "title", 1, 160, "meetingPart.title"),
      duration,
      partType: optString(ptObj, "partType", 60, "meetingPart.partType") ?? "standard",
      requiresAssistant: optBool(ptObj, "requiresAssistant", false),
      assignedParticipantUid: assignedUid,
      assistantParticipantUid: assistantUid,
    });
  }

  const deviceItems = asArray(root.mobileDevices, "mobileDevices", MAX_DEVICES);
  const deviceUids: Record<string, true> = {};
  const mobileDevices: MigrationMobileDevice[] = [];
  for (let i = 0; i < deviceItems.length; i += 1) {
    const dObj = asObject(deviceItems[i], "mobileDevice");
    const deviceUid = reqString(dObj, "deviceUid", 8, 64, "mobileDevice.deviceUid");
    if (!UID_PATTERN.test(deviceUid)) {
      throw new Error("migration_bundle_invalid: Invalid deviceUid format.");
    }
    if (hasMigrationUid(deviceUids, deviceUid)) {
      throw new Error("migration_bundle_invalid: Duplicate deviceUid in bundle.");
    }
    deviceUids[migrationUidKey(deviceUid)] = true;

    const participantUid = reqString(dObj, "participantUid", 8, 64, "mobileDevice.participantUid");
    const linkedParticipant = Object.hasOwn(participantsByUid, migrationUidKey(participantUid))
      ? participantsByUid[migrationUidKey(participantUid)]
      : undefined;
    if (!linkedParticipant) {
      throw new Error("migration_bundle_invalid: mobileDevice references an unknown participantUid.");
    }

    const modeRaw = dObj.mode;
    if (modeRaw !== "participant" && modeRaw !== "admin") {
      throw new Error("migration_bundle_invalid: mobileDevice.mode must be participant or admin.");
    }
    const modeValue: "participant" | "admin" = modeRaw === "admin" ? "admin" : "participant";

    const platformRaw = dObj.platform;
    if (platformRaw !== "android" && platformRaw !== "web") {
      throw new Error("migration_bundle_invalid: mobileDevice.platform must be android or web.");
    }
    const platformValue: "android" | "web" = platformRaw === "web" ? "web" : "android";

    const allowedPlan = defaultPlanForParticipant(linkedParticipant.roleKind, platformValue);
    if (modeValue !== allowedPlan.mode) {
      throw new Error(
        "migration_bundle_invalid: mobileDevice.mode is not permitted for the linked participant role.",
      );
    }

    const pubKeyRaw = reqString(dObj, "publicKeySpkiB64", 80, 260, "mobileDevice.publicKeySpkiB64");
    const canonicalPubKey = validateCanonicalP256PublicKey(pubKeyRaw);
    if (!canonicalPubKey) {
      throw new Error("migration_bundle_invalid: mobileDevice.publicKeySpkiB64 must be a canonical P-256 SPKI key.");
    }

    const accessTokenHash = reqString(dObj, "accessTokenHash", 64, 64, "mobileDevice.accessTokenHash").toLowerCase();
    const refreshTokenHash = reqString(dObj, "refreshTokenHash", 64, 64, "mobileDevice.refreshTokenHash").toLowerCase();
    if (!HEX64_PATTERN.test(accessTokenHash) || !HEX64_PATTERN.test(refreshTokenHash)) {
      throw new Error("migration_bundle_invalid: Device token hashes must be 64-character lowercase hex.");
    }

    const inboxHashRaw = optString(dObj, "inboxVersionTokenHash", 64, "mobileDevice.inboxVersionTokenHash");
    const inboxVersionTokenHash = inboxHashRaw !== null ? inboxHashRaw.toLowerCase() : null;
    if (inboxVersionTokenHash !== null && !HEX64_PATTERN.test(inboxVersionTokenHash)) {
      throw new Error("migration_bundle_invalid: inboxVersionTokenHash must be 64-character hex or null.");
    }

    const scopeItems = asArray(dObj.scopes, "mobileDevice.scopes", MAX_SCOPES_PER_DEVICE);
    if (scopeItems.length === 0) {
      throw new Error("migration_bundle_invalid: mobileDevice.scopes must not be empty.");
    }
    const scopes: string[] = [];
    for (let s = 0; s < scopeItems.length; s += 1) {
      const entry = scopeItems[s];
      if (typeof entry !== "string") {
        throw new Error("migration_bundle_invalid: Invalid scope format in mobileDevice.scopes.");
      }
      const scopeStr = entry as string;
      if (!SCOPE_PATTERN.test(scopeStr)) {
        throw new Error("migration_bundle_invalid: Invalid scope format in mobileDevice.scopes.");
      }
      if (!allowedPlan.scopes.includes(scopeStr)) {
        throw new Error(
          "migration_bundle_invalid: mobileDevice.scopes contains a scope not permitted for the linked participant role.",
        );
      }
      if (!scopes.includes(scopeStr)) {
        scopes.push(scopeStr);
      }
    }

    const lastSeenRaw = optString(dObj, "lastSeenAt", 64, "mobileDevice.lastSeenAt");
    const lastSeenAt =
      lastSeenRaw !== null
        ? normalizeTimestampToIso(lastSeenRaw, "mobileDevice.lastSeenAt", false)
        : null;

    mobileDevices.push({
      deviceUid,
      participantUid,
      mode: modeValue,
      platform: platformValue,
      deviceName: reqString(dObj, "deviceName", 1, 120, "mobileDevice.deviceName"),
      appVersion: reqString(dObj, "appVersion", 1, 40, "mobileDevice.appVersion"),
      publicKeySpkiB64: canonicalPubKey,
      scopes,
      accessTokenHash,
      accessExpiresAt: normalizeTimestampToIso(dObj.accessExpiresAt, "mobileDevice.accessExpiresAt", false),
      refreshTokenHash,
      refreshExpiresAt: normalizeTimestampToIso(dObj.refreshExpiresAt, "mobileDevice.refreshExpiresAt", true),
      inboxVersionTokenHash,
      lastSeenAt,
    });
  }

  const deferredModules = normalizeDeferredModules(root.deferredModules);

  return {
    schemaVersion: 1,
    exportedAt,
    sourceSite,
    participants,
    meetingWeeks,
    meetingParts,
    mobileDevices,
    deferredModules,
  };
}

export const MIGRATION_UID_QUERY_CHUNK_SIZE = 250;

export function chunkUids(
  uids: string[],
  chunkSize: number = MIGRATION_UID_QUERY_CHUNK_SIZE,
): string[][] {
  const size = chunkSize > 0 ? Math.floor(chunkSize) : MIGRATION_UID_QUERY_CHUNK_SIZE;
  const chunks: string[][] = [];
  for (let i = 0; i < uids.length; i += size) {
    const chunk: string[] = [];
    const end = i + size < uids.length ? i + size : uids.length;
    for (let j = i; j < end; j += 1) {
      const uid = uids[j];
      if (uid !== undefined) {
        chunk.push(uid);
      }
    }
    if (chunk.length > 0) {
      chunks.push(chunk);
    }
  }
  return chunks;
}

export function summarizeMigrationBundle(bundle: MigrationBundleV1): MigrationBundleSummary {
  return {
    congregationName: bundle.sourceSite.congregationName,
    exportedAt: bundle.exportedAt,
    participantCount: bundle.participants.length,
    weekCount: bundle.meetingWeeks.length,
    partCount: bundle.meetingParts.length,
    deviceCount: bundle.mobileDevices.length,
    deferredModules: bundle.deferredModules,
  };
}

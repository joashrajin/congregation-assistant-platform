import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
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

const MAX_EXTENDED_SERVICE_REPORTS = 5000;
const MAX_EXTENDED_ATTENDANCE_RECORDS = 2000;
const MAX_EXTENDED_NOTICES = 500;
const MAX_EXTENDED_SPECIAL_EVENTS = 500;
const MAX_EXTENDED_PUBLIC_TALKS = 500;
const MAX_EXTENDED_TERRITORIES = 500;
const MAX_EXTENDED_FSM_ARRANGEMENTS = 200;
const MAX_EXTENDED_GROUP_VISITS = 200;

export type MigrationMidweekDay = "monday" | "tuesday" | "wednesday" | "thursday" | "friday";
export type MigrationWeekendDay = "saturday" | "sunday";
export type MigrationRoleKind =
  "publisher" | "group_overseer" | "ministerial_servant" | "elder" | "secretary" | "coordinator";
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

export interface MigrationFieldServiceReport {
  reportKey: string;
  participantUid: string;
  month: number;
  year: number;
  sharedInMinistry: boolean;
  bibleStudies: number;
  auxiliaryPioneer: boolean;
  hoursTenths: number | null;
  creditHoursTenths: number | null;
  remarks: string | null;
  submittedBy: "self" | "leader" | "congregation";
  submittedByParticipantUid: string | null;
  locked: boolean;
}

export interface MigrationAttendanceRecord {
  recordKey: string;
  weekStart: string;
  kind: "midweek" | "weekend";
  meetingDate: string;
  attendance: number | null;
  inPersonAttendance: number | null;
  onlineAttendance: number | null;
  skipped: boolean;
  skipReason: string | null;
  circuitVisit: boolean;
}

export interface MigrationNotice {
  noticeUid: string;
  title: string;
  body: string;
  category: "general" | "letters" | "accounts" | "schedules" | "field_service";
  isPinned: boolean;
  isStanding: boolean;
  audienceType: "all" | "elders" | "ministerial_servants" | "pioneers" | "group";
  audienceGroupLabel: string | null;
  authorParticipantUid: string | null;
  authorName: string;
  expiresAt: string;
  turnedOffAt: string | null;
  revision: string;
}

export interface MigrationSpecialEvent {
  eventUid: string;
  eventType: "assembly" | "convention" | "circuit-visit" | "memorial" | "branch-visit" | "other";
  label: string;
  startDate: string;
  endDate: string;
  notes: string | null;
  circuitOverseerName: string | null;
  serviceTalkTitle: string | null;
  closingSongNumber: number | null;
  publicTalkTitle: string | null;
  concludingTalkTitle: string | null;
  weekendClosingSongNumber: number | null;
  cancelsMidweek: boolean;
  cancelsWeekend: boolean;
}

export interface MigrationPublicTalk {
  talkUid: string;
  talkDate: string;
  outlineNumber: number | null;
  title: string;
  songNumber: number | null;
  speakerName: string;
  speakerCongregation: string;
  chairmanParticipantUid: string | null;
  chairmanName: string | null;
  watchtowerReaderParticipantUid: string | null;
  watchtowerReaderName: string | null;
  hospitalityGroup: string | null;
  hospitalityHostName: string | null;
  hospitalityHostParticipantUid: string | null;
  notes: string | null;
  isDraft: boolean;
}

export interface MigrationTerritory {
  territoryUid: string;
  code: string;
  label: string;
  category: string;
  assigneeParticipantUid: string | null;
  assigneeName: string | null;
  checkedOutDate: string | null;
  dueDate: string | null;
  lastWorkedDate: string | null;
  notes: string | null;
}

export interface MigrationFieldServiceArrangement {
  arrangementUid: string;
  groupLabel: string;
  weekday: number;
  startTime: string;
  locationLabel: string;
  locationNotes: string | null;
  zoomUrl: string | null;
  meetingType: "midweek" | "weekend" | "special";
  active: boolean;
}

export interface MigrationGroupVisit {
  visitUid: string;
  groupLabel: string;
  visitDate: string;
  endDate: string | null;
  overseerParticipantUid: string | null;
  overseerName: string | null;
  status: "scheduled" | "completed" | "cancelled";
  notes: string | null;
}

export interface MigrationExtendedModules {
  fieldServiceReports: MigrationFieldServiceReport[];
  meetingAttendance: MigrationAttendanceRecord[];
  notices: MigrationNotice[];
  specialEvents: MigrationSpecialEvent[];
  publicTalks: MigrationPublicTalk[];
  territories: MigrationTerritory[];
  fieldServiceArrangements: MigrationFieldServiceArrangement[];
  groupVisits: MigrationGroupVisit[];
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
  extended?: MigrationExtendedModules;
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
    throw new Error(
      `migration_bundle_invalid: ${label} exceeds maximum of ${String(maxLen)} entries.`,
    );
  }
  return items;
}

function reqString(
  obj: Record<string, unknown>,
  key: string,
  minLen: number,
  maxLen: number,
  label: string,
): string {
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

function optString(
  obj: Record<string, unknown>,
  key: string,
  maxLen: number,
  label: string,
): string | null {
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

function optNonNegInt(
  obj: Record<string, unknown>,
  key: string,
  fallback: number,
  maxVal: number,
): number {
  const raw = obj[key];
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > maxVal) {
    throw new Error(
      `migration_bundle_invalid: ${key} must be an integer between 0 and ${String(maxVal)}.`,
    );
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
        throw new Error(
          "migration_bundle_invalid: deferredModules counts must be non-negative integers.",
        );
      }
      out.push({ module: k.trim(), count: v });
    }
    return out;
  }
  throw new Error("migration_bundle_invalid: deferredModules must be an array or object.");
}

export function encryptMigrationBundle(payload: MigrationBundleV1, transferKeyRaw: string): string {
  const transferKey = decodeKeyMaterial(transferKeyRaw);
  if (!transferKey) {
    throw new Error(
      "migration_key_invalid: Transfer key must be 32 bytes (hex, base64, hex:, or base64:).",
    );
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
    throw new Error(
      "migration_key_invalid: Transfer key must be 32 bytes (hex, base64, hex:, or base64:).",
    );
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
    throw new Error(
      "migration_decrypt_failed: Could not decrypt bundle. Check the transfer key and file integrity.",
    );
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
  const tzResult = normalizeAndValidateTimezone(
    reqString(siteObj, "timezone", 2, 64, "sourceSite.timezone"),
  );
  if (!tzResult.ok) {
    throw new Error(
      `migration_bundle_invalid: ${tzResult.message ?? "Invalid sourceSite timezone."}`,
    );
  }
  const timezoneValue = tzResult.value;
  if (!timezoneValue) {
    throw new Error("migration_bundle_invalid: Invalid sourceSite timezone.");
  }
  const privacyNoticeText = optString(
    siteObj,
    "privacyNoticeText",
    6000,
    "sourceSite.privacyNoticeText",
  );
  const privacyButtonRaw = optString(
    siteObj,
    "privacyNoticeButtonLabel",
    40,
    "sourceSite.privacyNoticeButtonLabel",
  );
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

    const assignedUid = optString(
      ptObj,
      "assignedParticipantUid",
      64,
      "meetingPart.assignedParticipantUid",
    );
    if (assignedUid !== null && !hasMigrationUid(participantUids, assignedUid)) {
      throw new Error(
        "migration_bundle_invalid: meetingPart references an unknown assignedParticipantUid.",
      );
    }

    const assistantUid = optString(
      ptObj,
      "assistantParticipantUid",
      64,
      "meetingPart.assistantParticipantUid",
    );
    if (assistantUid !== null && !hasMigrationUid(participantUids, assistantUid)) {
      throw new Error(
        "migration_bundle_invalid: meetingPart references an unknown assistantParticipantUid.",
      );
    }

    const durationRaw = ptObj.duration;
    let duration: number | null = null;
    if (durationRaw !== null && durationRaw !== undefined) {
      if (
        typeof durationRaw !== "number" ||
        !Number.isInteger(durationRaw) ||
        durationRaw < 0 ||
        durationRaw > 300
      ) {
        throw new Error(
          "migration_bundle_invalid: meetingPart.duration must be an integer 0-300 or null.",
        );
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
      throw new Error(
        "migration_bundle_invalid: mobileDevice references an unknown participantUid.",
      );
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
      throw new Error(
        "migration_bundle_invalid: mobileDevice.publicKeySpkiB64 must be a canonical P-256 SPKI key.",
      );
    }

    const accessTokenHash = reqString(
      dObj,
      "accessTokenHash",
      64,
      64,
      "mobileDevice.accessTokenHash",
    ).toLowerCase();
    const refreshTokenHash = reqString(
      dObj,
      "refreshTokenHash",
      64,
      64,
      "mobileDevice.refreshTokenHash",
    ).toLowerCase();
    if (!HEX64_PATTERN.test(accessTokenHash) || !HEX64_PATTERN.test(refreshTokenHash)) {
      throw new Error(
        "migration_bundle_invalid: Device token hashes must be 64-character lowercase hex.",
      );
    }

    const inboxHashRaw = optString(
      dObj,
      "inboxVersionTokenHash",
      64,
      "mobileDevice.inboxVersionTokenHash",
    );
    const inboxVersionTokenHash = inboxHashRaw !== null ? inboxHashRaw.toLowerCase() : null;
    if (inboxVersionTokenHash !== null && !HEX64_PATTERN.test(inboxVersionTokenHash)) {
      throw new Error(
        "migration_bundle_invalid: inboxVersionTokenHash must be 64-character hex or null.",
      );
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
      accessExpiresAt: normalizeTimestampToIso(
        dObj.accessExpiresAt,
        "mobileDevice.accessExpiresAt",
        false,
      ),
      refreshTokenHash,
      refreshExpiresAt: normalizeTimestampToIso(
        dObj.refreshExpiresAt,
        "mobileDevice.refreshExpiresAt",
        true,
      ),
      inboxVersionTokenHash,
      lastSeenAt,
    });
  }

  const deferredModules = normalizeDeferredModules(root.deferredModules);

  const baseBundle: MigrationBundleV1 = {
    schemaVersion: 1,
    exportedAt,
    sourceSite,
    participants,
    meetingWeeks,
    meetingParts,
    mobileDevices,
    deferredModules,
  };

  if (root.extended !== undefined && root.extended !== null) {
    baseBundle.extended = validateExtendedModules(root.extended, participantUids);
  }

  return baseBundle;
}

const EXT_KEY_PATTERN = /^[A-Za-z0-9_.:-]{4,80}$/;
const EXT_TIME_PATTERN = /^\d{2}:\d{2}$/;

function optIntOrNull(
  obj: Record<string, unknown>,
  key: string,
  minVal: number,
  maxVal: number,
  label: string,
): number | null {
  const raw = obj[key];
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < minVal || raw > maxVal) {
    throw new Error(
      `migration_bundle_invalid: ${label} must be an integer between ${String(minVal)} and ${String(maxVal)} or null.`,
    );
  }
  return raw;
}

function reqIntInRange(
  obj: Record<string, unknown>,
  key: string,
  minVal: number,
  maxVal: number,
  label: string,
): number {
  const raw = obj[key];
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < minVal || raw > maxVal) {
    throw new Error(
      `migration_bundle_invalid: ${label} must be an integer between ${String(minVal)} and ${String(maxVal)}.`,
    );
  }
  return raw;
}

function reqExtKey(
  obj: Record<string, unknown>,
  key: string,
  minLen: number,
  maxLen: number,
  label: string,
): string {
  const val = reqString(obj, key, minLen, maxLen, label);
  if (!EXT_KEY_PATTERN.test(val)) {
    throw new Error(`migration_bundle_invalid: Invalid ${label} format.`);
  }
  return val;
}

function reqExtIsoDate(obj: Record<string, unknown>, key: string, label: string): string {
  const val = reqString(obj, key, 10, 10, label);
  if (!isValidIsoDate(val)) {
    throw new Error(`migration_bundle_invalid: ${label} must be YYYY-MM-DD.`);
  }
  return val;
}

function optExtIsoDate(obj: Record<string, unknown>, key: string, label: string): string | null {
  const val = optString(obj, key, 10, label);
  if (val === null) return null;
  if (!isValidIsoDate(val)) {
    throw new Error(`migration_bundle_invalid: ${label} must be YYYY-MM-DD or null.`);
  }
  return val;
}

function optExtParticipantUid(
  obj: Record<string, unknown>,
  key: string,
  label: string,
  participantUids: Record<string, true>,
): string | null {
  const uid = optString(obj, key, 64, label);
  if (uid === null) return null;
  if (!UID_PATTERN.test(uid)) {
    throw new Error(`migration_bundle_invalid: Invalid ${label} format.`);
  }
  if (!hasMigrationUid(participantUids, uid)) {
    throw new Error(`migration_bundle_invalid: ${label} references an unknown participantUid.`);
  }
  return uid;
}

function optStrDefaultEmpty(
  obj: Record<string, unknown>,
  key: string,
  maxLen: number,
  label: string,
): string {
  const val = optString(obj, key, maxLen, label);
  return val ?? "";
}

function parseSubmittedBy(raw: unknown): "self" | "leader" | "congregation" {
  if (raw === undefined || raw === null) return "self";
  if (raw === "self" || raw === "leader" || raw === "congregation") return raw;
  throw new Error("migration_bundle_invalid: fieldServiceReport.submittedBy is invalid.");
}

function parseAttendanceKind(raw: unknown): "midweek" | "weekend" {
  if (raw === "midweek" || raw === "weekend") return raw;
  throw new Error("migration_bundle_invalid: meetingAttendance.kind must be midweek or weekend.");
}

function parseNoticeCategory(raw: unknown): MigrationNotice["category"] {
  if (raw === undefined || raw === null) return "general";
  if (
    raw === "general" ||
    raw === "letters" ||
    raw === "accounts" ||
    raw === "schedules" ||
    raw === "field_service"
  ) {
    return raw;
  }
  throw new Error("migration_bundle_invalid: notices.category is invalid.");
}

function parseNoticeAudience(raw: unknown): MigrationNotice["audienceType"] {
  if (raw === undefined || raw === null) return "all";
  if (
    raw === "all" ||
    raw === "elders" ||
    raw === "ministerial_servants" ||
    raw === "pioneers" ||
    raw === "group"
  ) {
    return raw;
  }
  throw new Error("migration_bundle_invalid: notices.audienceType is invalid.");
}

function parseSpecialEventType(raw: unknown): MigrationSpecialEvent["eventType"] {
  if (raw === undefined || raw === null) return "other";
  if (
    raw === "assembly" ||
    raw === "convention" ||
    raw === "circuit-visit" ||
    raw === "memorial" ||
    raw === "branch-visit" ||
    raw === "other"
  ) {
    return raw;
  }
  throw new Error("migration_bundle_invalid: specialEvents.eventType is invalid.");
}

function parseFsmMeetingType(raw: unknown): MigrationFieldServiceArrangement["meetingType"] {
  if (raw === undefined || raw === null) return "midweek";
  if (raw === "midweek" || raw === "weekend" || raw === "special") return raw;
  throw new Error("migration_bundle_invalid: fieldServiceArrangements.meetingType is invalid.");
}

function parseGroupVisitStatus(raw: unknown): MigrationGroupVisit["status"] {
  if (raw === undefined || raw === null) return "scheduled";
  if (raw === "scheduled" || raw === "completed" || raw === "cancelled") return raw;
  throw new Error("migration_bundle_invalid: groupVisits.status is invalid.");
}

function validateExtendedModules(
  raw: unknown,
  participantUids: Record<string, true>,
): MigrationExtendedModules {
  const ext = asObject(raw, "extended");

  const fieldServiceReports: MigrationFieldServiceReport[] = [];
  if (ext.fieldServiceReports !== undefined && ext.fieldServiceReports !== null) {
    const items = asArray(
      ext.fieldServiceReports,
      "extended.fieldServiceReports",
      MAX_EXTENDED_SERVICE_REPORTS,
    );
    const seen: Record<string, true> = {};
    for (let i = 0; i < items.length; i += 1) {
      const obj = asObject(items[i], "extended.fieldServiceReports item");
      const reportKey = reqExtKey(obj, "reportKey", 10, 80, "fieldServiceReport.reportKey");
      if (hasMigrationUid(seen, reportKey)) {
        throw new Error(
          "migration_bundle_invalid: Duplicate reportKey in extended.fieldServiceReports.",
        );
      }
      seen[migrationUidKey(reportKey)] = true;
      const participantUid = reqString(
        obj,
        "participantUid",
        8,
        64,
        "fieldServiceReport.participantUid",
      );
      if (!UID_PATTERN.test(participantUid) || !hasMigrationUid(participantUids, participantUid)) {
        throw new Error(
          "migration_bundle_invalid: fieldServiceReport references an unknown participantUid.",
        );
      }
      fieldServiceReports.push({
        reportKey,
        participantUid,
        month: reqIntInRange(obj, "month", 1, 12, "fieldServiceReport.month"),
        year: reqIntInRange(obj, "year", 2000, 2100, "fieldServiceReport.year"),
        sharedInMinistry: optBool(obj, "sharedInMinistry", false),
        bibleStudies: optNonNegInt(obj, "bibleStudies", 0, 500),
        auxiliaryPioneer: optBool(obj, "auxiliaryPioneer", false),
        hoursTenths: optIntOrNull(obj, "hoursTenths", 0, 10000, "fieldServiceReport.hoursTenths"),
        creditHoursTenths: optIntOrNull(
          obj,
          "creditHoursTenths",
          0,
          10000,
          "fieldServiceReport.creditHoursTenths",
        ),
        remarks: optString(obj, "remarks", 1000, "fieldServiceReport.remarks"),
        submittedBy: parseSubmittedBy(obj.submittedBy),
        submittedByParticipantUid: optExtParticipantUid(
          obj,
          "submittedByParticipantUid",
          "fieldServiceReport.submittedByParticipantUid",
          participantUids,
        ),
        locked: optBool(obj, "locked", false),
      });
    }
  }

  const meetingAttendance: MigrationAttendanceRecord[] = [];
  if (ext.meetingAttendance !== undefined && ext.meetingAttendance !== null) {
    const items = asArray(
      ext.meetingAttendance,
      "extended.meetingAttendance",
      MAX_EXTENDED_ATTENDANCE_RECORDS,
    );
    const seen: Record<string, true> = {};
    for (let i = 0; i < items.length; i += 1) {
      const obj = asObject(items[i], "extended.meetingAttendance item");
      const recordKey = reqExtKey(obj, "recordKey", 10, 32, "meetingAttendance.recordKey");
      if (hasMigrationUid(seen, recordKey)) {
        throw new Error(
          "migration_bundle_invalid: Duplicate recordKey in extended.meetingAttendance.",
        );
      }
      seen[migrationUidKey(recordKey)] = true;
      meetingAttendance.push({
        recordKey,
        weekStart: reqExtIsoDate(obj, "weekStart", "meetingAttendance.weekStart"),
        kind: parseAttendanceKind(obj.kind),
        meetingDate: reqExtIsoDate(obj, "meetingDate", "meetingAttendance.meetingDate"),
        attendance: optIntOrNull(obj, "attendance", 0, 10000, "meetingAttendance.attendance"),
        inPersonAttendance: optIntOrNull(
          obj,
          "inPersonAttendance",
          0,
          10000,
          "meetingAttendance.inPersonAttendance",
        ),
        onlineAttendance: optIntOrNull(
          obj,
          "onlineAttendance",
          0,
          10000,
          "meetingAttendance.onlineAttendance",
        ),
        skipped: optBool(obj, "skipped", false),
        skipReason: optString(obj, "skipReason", 240, "meetingAttendance.skipReason"),
        circuitVisit: optBool(obj, "circuitVisit", false),
      });
    }
  }

  const notices: MigrationNotice[] = [];
  if (ext.notices !== undefined && ext.notices !== null) {
    const items = asArray(ext.notices, "extended.notices", MAX_EXTENDED_NOTICES);
    const seen: Record<string, true> = {};
    for (let i = 0; i < items.length; i += 1) {
      const obj = asObject(items[i], "extended.notices item");
      const noticeUid = reqExtKey(obj, "noticeUid", 4, 64, "notice.noticeUid");
      if (hasMigrationUid(seen, noticeUid)) {
        throw new Error("migration_bundle_invalid: Duplicate noticeUid in extended.notices.");
      }
      seen[migrationUidKey(noticeUid)] = true;
      const turnedOffRaw = optString(obj, "turnedOffAt", 64, "notice.turnedOffAt");
      const turnedOffAt =
        turnedOffRaw !== null
          ? normalizeTimestampToIso(turnedOffRaw, "notice.turnedOffAt", false)
          : null;
      const expiresAtRaw =
        optString(obj, "expiresAt", 32, "notice.expiresAt") ?? MOBILE_NEVER_EXPIRES;
      notices.push({
        noticeUid,
        title: optStrDefaultEmpty(obj, "title", 120, "notice.title"),
        body: optStrDefaultEmpty(obj, "body", 4000, "notice.body"),
        category: parseNoticeCategory(obj.category),
        isPinned: optBool(obj, "isPinned", false),
        isStanding: optBool(obj, "isStanding", false),
        audienceType: parseNoticeAudience(obj.audienceType),
        audienceGroupLabel: optString(obj, "audienceGroupLabel", 60, "notice.audienceGroupLabel"),
        authorParticipantUid: optExtParticipantUid(
          obj,
          "authorParticipantUid",
          "notice.authorParticipantUid",
          participantUids,
        ),
        authorName: optString(obj, "authorName", 120, "notice.authorName") ?? "Congregation",
        expiresAt: expiresAtRaw,
        turnedOffAt,
        revision: reqExtKey(obj, "revision", 8, 64, "notice.revision"),
      });
    }
  }

  const specialEvents: MigrationSpecialEvent[] = [];
  if (ext.specialEvents !== undefined && ext.specialEvents !== null) {
    const items = asArray(ext.specialEvents, "extended.specialEvents", MAX_EXTENDED_SPECIAL_EVENTS);
    const seen: Record<string, true> = {};
    for (let i = 0; i < items.length; i += 1) {
      const obj = asObject(items[i], "extended.specialEvents item");
      const eventUid = reqExtKey(obj, "eventUid", 4, 64, "specialEvent.eventUid");
      if (hasMigrationUid(seen, eventUid)) {
        throw new Error("migration_bundle_invalid: Duplicate eventUid in extended.specialEvents.");
      }
      seen[migrationUidKey(eventUid)] = true;
      specialEvents.push({
        eventUid,
        eventType: parseSpecialEventType(obj.eventType),
        label: reqString(obj, "label", 1, 190, "specialEvent.label"),
        startDate: reqExtIsoDate(obj, "startDate", "specialEvent.startDate"),
        endDate: reqExtIsoDate(obj, "endDate", "specialEvent.endDate"),
        notes: optString(obj, "notes", 2000, "specialEvent.notes"),
        circuitOverseerName: optString(
          obj,
          "circuitOverseerName",
          190,
          "specialEvent.circuitOverseerName",
        ),
        serviceTalkTitle: optString(obj, "serviceTalkTitle", 500, "specialEvent.serviceTalkTitle"),
        closingSongNumber: optIntOrNull(
          obj,
          "closingSongNumber",
          1,
          300,
          "specialEvent.closingSongNumber",
        ),
        publicTalkTitle: optString(obj, "publicTalkTitle", 500, "specialEvent.publicTalkTitle"),
        concludingTalkTitle: optString(
          obj,
          "concludingTalkTitle",
          500,
          "specialEvent.concludingTalkTitle",
        ),
        weekendClosingSongNumber: optIntOrNull(
          obj,
          "weekendClosingSongNumber",
          1,
          300,
          "specialEvent.weekendClosingSongNumber",
        ),
        cancelsMidweek: optBool(obj, "cancelsMidweek", false),
        cancelsWeekend: optBool(obj, "cancelsWeekend", false),
      });
    }
  }

  const publicTalks: MigrationPublicTalk[] = [];
  if (ext.publicTalks !== undefined && ext.publicTalks !== null) {
    const items = asArray(ext.publicTalks, "extended.publicTalks", MAX_EXTENDED_PUBLIC_TALKS);
    const seen: Record<string, true> = {};
    for (let i = 0; i < items.length; i += 1) {
      const obj = asObject(items[i], "extended.publicTalks item");
      const talkUid = reqExtKey(obj, "talkUid", 4, 64, "publicTalk.talkUid");
      if (hasMigrationUid(seen, talkUid)) {
        throw new Error("migration_bundle_invalid: Duplicate talkUid in extended.publicTalks.");
      }
      seen[migrationUidKey(talkUid)] = true;
      publicTalks.push({
        talkUid,
        talkDate: reqExtIsoDate(obj, "talkDate", "publicTalk.talkDate"),
        outlineNumber: optIntOrNull(obj, "outlineNumber", 1, 300, "publicTalk.outlineNumber"),
        title: optStrDefaultEmpty(obj, "title", 240, "publicTalk.title"),
        songNumber: optIntOrNull(obj, "songNumber", 1, 300, "publicTalk.songNumber"),
        speakerName: optStrDefaultEmpty(obj, "speakerName", 120, "publicTalk.speakerName"),
        speakerCongregation: optStrDefaultEmpty(
          obj,
          "speakerCongregation",
          120,
          "publicTalk.speakerCongregation",
        ),
        chairmanParticipantUid: optExtParticipantUid(
          obj,
          "chairmanParticipantUid",
          "publicTalk.chairmanParticipantUid",
          participantUids,
        ),
        chairmanName: optString(obj, "chairmanName", 120, "publicTalk.chairmanName"),
        watchtowerReaderParticipantUid: optExtParticipantUid(
          obj,
          "watchtowerReaderParticipantUid",
          "publicTalk.watchtowerReaderParticipantUid",
          participantUids,
        ),
        watchtowerReaderName: optString(
          obj,
          "watchtowerReaderName",
          120,
          "publicTalk.watchtowerReaderName",
        ),
        hospitalityGroup: optString(obj, "hospitalityGroup", 60, "publicTalk.hospitalityGroup"),
        hospitalityHostName: optString(
          obj,
          "hospitalityHostName",
          120,
          "publicTalk.hospitalityHostName",
        ),
        hospitalityHostParticipantUid: optExtParticipantUid(
          obj,
          "hospitalityHostParticipantUid",
          "publicTalk.hospitalityHostParticipantUid",
          participantUids,
        ),
        notes: optString(obj, "notes", 1000, "publicTalk.notes"),
        isDraft: optBool(obj, "isDraft", false),
      });
    }
  }

  const territories: MigrationTerritory[] = [];
  if (ext.territories !== undefined && ext.territories !== null) {
    const items = asArray(ext.territories, "extended.territories", MAX_EXTENDED_TERRITORIES);
    const seen: Record<string, true> = {};
    for (let i = 0; i < items.length; i += 1) {
      const obj = asObject(items[i], "extended.territories item");
      const territoryUid = reqExtKey(obj, "territoryUid", 4, 64, "territory.territoryUid");
      if (hasMigrationUid(seen, territoryUid)) {
        throw new Error(
          "migration_bundle_invalid: Duplicate territoryUid in extended.territories.",
        );
      }
      seen[migrationUidKey(territoryUid)] = true;
      territories.push({
        territoryUid,
        code: reqString(obj, "code", 1, 32, "territory.code"),
        label: reqString(obj, "label", 1, 160, "territory.label"),
        category: optString(obj, "category", 60, "territory.category") ?? "general",
        assigneeParticipantUid: optExtParticipantUid(
          obj,
          "assigneeParticipantUid",
          "territory.assigneeParticipantUid",
          participantUids,
        ),
        assigneeName: optString(obj, "assigneeName", 120, "territory.assigneeName"),
        checkedOutDate: optExtIsoDate(obj, "checkedOutDate", "territory.checkedOutDate"),
        dueDate: optExtIsoDate(obj, "dueDate", "territory.dueDate"),
        lastWorkedDate: optExtIsoDate(obj, "lastWorkedDate", "territory.lastWorkedDate"),
        notes: optString(obj, "notes", 1000, "territory.notes"),
      });
    }
  }

  const fieldServiceArrangements: MigrationFieldServiceArrangement[] = [];
  if (ext.fieldServiceArrangements !== undefined && ext.fieldServiceArrangements !== null) {
    const items = asArray(
      ext.fieldServiceArrangements,
      "extended.fieldServiceArrangements",
      MAX_EXTENDED_FSM_ARRANGEMENTS,
    );
    const seen: Record<string, true> = {};
    for (let i = 0; i < items.length; i += 1) {
      const obj = asObject(items[i], "extended.fieldServiceArrangements item");
      const arrangementUid = reqExtKey(
        obj,
        "arrangementUid",
        4,
        64,
        "fieldServiceArrangement.arrangementUid",
      );
      if (hasMigrationUid(seen, arrangementUid)) {
        throw new Error(
          "migration_bundle_invalid: Duplicate arrangementUid in extended.fieldServiceArrangements.",
        );
      }
      seen[migrationUidKey(arrangementUid)] = true;
      const startTime = reqString(obj, "startTime", 5, 5, "fieldServiceArrangement.startTime");
      if (!EXT_TIME_PATTERN.test(startTime)) {
        throw new Error(
          "migration_bundle_invalid: fieldServiceArrangement.startTime must be HH:MM.",
        );
      }
      fieldServiceArrangements.push({
        arrangementUid,
        groupLabel:
          optString(obj, "groupLabel", 60, "fieldServiceArrangement.groupLabel") ?? "Congregation",
        weekday: reqIntInRange(obj, "weekday", 0, 6, "fieldServiceArrangement.weekday"),
        startTime,
        locationLabel: reqString(
          obj,
          "locationLabel",
          1,
          160,
          "fieldServiceArrangement.locationLabel",
        ),
        locationNotes: optString(
          obj,
          "locationNotes",
          500,
          "fieldServiceArrangement.locationNotes",
        ),
        zoomUrl: optString(obj, "zoomUrl", 500, "fieldServiceArrangement.zoomUrl"),
        meetingType: parseFsmMeetingType(obj.meetingType),
        active: optBool(obj, "active", true),
      });
    }
  }

  const groupVisits: MigrationGroupVisit[] = [];
  if (ext.groupVisits !== undefined && ext.groupVisits !== null) {
    const items = asArray(ext.groupVisits, "extended.groupVisits", MAX_EXTENDED_GROUP_VISITS);
    const seen: Record<string, true> = {};
    for (let i = 0; i < items.length; i += 1) {
      const obj = asObject(items[i], "extended.groupVisits item");
      const visitUid = reqExtKey(obj, "visitUid", 4, 64, "groupVisit.visitUid");
      if (hasMigrationUid(seen, visitUid)) {
        throw new Error("migration_bundle_invalid: Duplicate visitUid in extended.groupVisits.");
      }
      seen[migrationUidKey(visitUid)] = true;
      groupVisits.push({
        visitUid,
        groupLabel: reqString(obj, "groupLabel", 1, 60, "groupVisit.groupLabel"),
        visitDate: reqExtIsoDate(obj, "visitDate", "groupVisit.visitDate"),
        endDate: optExtIsoDate(obj, "endDate", "groupVisit.endDate"),
        overseerParticipantUid: optExtParticipantUid(
          obj,
          "overseerParticipantUid",
          "groupVisit.overseerParticipantUid",
          participantUids,
        ),
        overseerName: optString(obj, "overseerName", 120, "groupVisit.overseerName"),
        status: parseGroupVisitStatus(obj.status),
        notes: optString(obj, "notes", 1000, "groupVisit.notes"),
      });
    }
  }

  return {
    fieldServiceReports,
    meetingAttendance,
    notices,
    specialEvents,
    publicTalks,
    territories,
    fieldServiceArrangements,
    groupVisits,
  };
}

export const MIGRATION_UID_QUERY_CHUNK_SIZE = 250;
export const MIGRATION_UPSERT_CHUNK_SIZE = 25;

export async function runMigrationWriteChunks(
  tasks: (() => Promise<void>)[],
  chunkSize: number = MIGRATION_UPSERT_CHUNK_SIZE,
): Promise<void> {
  const step = chunkSize > 0 ? Math.floor(chunkSize) : 1;
  for (let i = 0; i < tasks.length; i += step) {
    const end = i + step < tasks.length ? i + step : tasks.length;
    const batch: Promise<void>[] = [];
    for (let j = i; j < end; j += 1) {
      const task = tasks[j];
      if (task) {
        batch.push(task());
      }
    }
    if (batch.length > 0) {
      await Promise.all(batch);
    }
  }
}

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

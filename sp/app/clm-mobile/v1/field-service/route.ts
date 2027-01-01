import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { buildLocalGroups } from "../../../../lib/mobile-hall-duties";
import {
  MAX_BIBLE_STUDIES,
  MAX_REMARKS_CHARS,
  buildBranchReportSummary,
  buildPeriodKey,
  buildReportKey,
  canActAsGroupLeader,
  hoursToTenths,
  isDueMonth,
  isOpenReportMonth,
  splitDisplayName,
  tenthsToHours,
  type ServiceReportRowLike,
} from "../../../../lib/mobile-field-service";
import { buildMobileBatchRanges } from "../../../../lib/mobile-batch";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../lib/mobile-http";

export const access = "anyone";

interface ParticipantLookupRow {
  id: number;
  participantUid: string;
  groupLabel: string | null;
  active: boolean;
}

interface PlannedFieldServiceMutation {
  kind: "clear" | "update" | "create";
  participantUid: string;
  participantId: number;
  existingId: number | null;
  reportKey: string;
  sharedInMinistry: boolean;
  bibleStudies: number;
  auxiliaryPioneer: boolean;
  hoursTenths: number | null;
  creditHoursTenths: number | null;
  remarks: string | null;
  submittedBy: "leader" | "congregation";
}

function parseMonthYear(
  monthRaw: string | null | undefined,
  yearRaw: string | null | undefined,
  todayIso: string,
): { ok: boolean; month: number; year: number } {
  const defaultYear = Number(todayIso.slice(0, 4));
  const defaultMonth = Number(todayIso.slice(5, 7));
  const mStr = (monthRaw ?? "").trim();
  const yStr = (yearRaw ?? "").trim();
  const month = mStr !== "" ? Number(mStr) : defaultMonth;
  const year = yStr !== "" ? Number(yStr) : defaultYear;
  if (
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12 ||
    !Number.isInteger(year) ||
    year < 2000 ||
    year > 2100
  ) {
    return { ok: false, month: defaultMonth, year: defaultYear };
  }
  return { ok: true, month, year };
}

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/field-service",
    requiredScopes: ["field-service:read", "assignments:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  const isAdmin = device.mode === "admin" && device.scopes.includes("field-service:read");
  const isLeader =
    !isAdmin &&
    canActAsGroupLeader(device.mode, device.participantRoleKind, device.participantGroupLabel);

  if (!isAdmin && !isLeader) {
    return mobileError(
      403,
      "group_leader_required",
      "Only an administrator or group overseer can view group field service reports.",
    );
  }

  const today = new Date().toISOString().slice(0, 10);
  const query = auth.query!;
  const monthRaw = Object.hasOwn(query, "month") ? query["month"] : null;
  const yearRaw = Object.hasOwn(query, "year") ? query["year"] : null;
  const parsed = parseMonthYear(monthRaw, yearRaw, today);
  if (!parsed.ok) {
    return mobileError(400, "invalid_request", "Provide valid month (1-12) and year.");
  }

  const groupIdRaw = (Object.hasOwn(query, "groupId") ? (query["groupId"] ?? "") : "").trim();
  const requestedGroupId = groupIdRaw !== "" ? Number(groupIdRaw) : null;
  if (requestedGroupId !== null && (!Number.isInteger(requestedGroupId) || requestedGroupId < 1)) {
    return mobileError(400, "invalid_request", "Invalid groupId.");
  }

  const periodKey = buildPeriodKey(parsed.year, parsed.month);
  const [participants, monthReports, submissionRows] = await Promise.all([
    db.system.participants.list({
      where: { active: true },
      orderBy: { displayName: "asc" },
      limit: 500,
    }),
    db.system.service_reports.list({
      where: { year: parsed.year, month: parsed.month },
      limit: 500,
    }),
    db.system.branch_report_submissions.list({ where: { periodKey }, limit: 1 }),
  ]);

  const allGroups = buildLocalGroups(participants);
  const groupIdByLabel: Record<string, number> = {};
  for (let i = 0; i < allGroups.length; i += 1) {
    const g = allGroups[i];
    if (g) groupIdByLabel[`g:${g.label}`] = g.id;
  }

  const ownGroupLabel = device.participantGroupLabel ? device.participantGroupLabel.trim() : "";
  const ownGroupId =
    ownGroupLabel !== "" && Object.hasOwn(groupIdByLabel, `g:${ownGroupLabel}`)
      ? (groupIdByLabel[`g:${ownGroupLabel}`] ?? null)
      : null;

  let visibleGroups = allGroups;
  if (isLeader) {
    if (ownGroupId === null) {
      return mobileError(403, "group_leader_required", "No active field service group assigned.");
    }
    if (requestedGroupId !== null && requestedGroupId !== ownGroupId) {
      return mobileError(
        403,
        "group_leader_outside_group",
        "You can only view reports for your own field service group.",
      );
    }
    visibleGroups = allGroups.filter((g) => g.id === ownGroupId);
  } else if (requestedGroupId !== null) {
    const exists = allGroups.some((g) => g.id === requestedGroupId);
    if (!exists) {
      return mobileError(404, "not_found", "Field service group not found.");
    }
  }

  const reportByParticipantUid: Record<string, ServiceReportRowLike> = {};
  for (let i = 0; i < monthReports.length; i += 1) {
    const rep = monthReports[i];
    if (rep) reportByParticipantUid[`p:${rep.participantUid}`] = rep;
  }

  const openMonth = isOpenReportMonth(parsed.year, parsed.month, today);
  const dueMonth = isDueMonth(parsed.year, parsed.month, today);
  const reportsOut: unknown[] = [];

  for (let i = 0; i < participants.length; i += 1) {
    const p = participants[i];
    if (!p) continue;
    const pGroupLabel = p.groupLabel ? p.groupLabel.trim() : "";
    const pGroupId =
      pGroupLabel !== "" && Object.hasOwn(groupIdByLabel, `g:${pGroupLabel}`)
        ? (groupIdByLabel[`g:${pGroupLabel}`] ?? null)
        : null;

    if (isLeader && pGroupId !== ownGroupId) continue;
    if (isAdmin && requestedGroupId !== null && pGroupId !== requestedGroupId) continue;

    const rep = Object.hasOwn(reportByParticipantUid, `p:${p.participantUid}`)
      ? reportByParticipantUid[`p:${p.participantUid}`]
      : undefined;
    const nameParts = splitDisplayName(p.displayName);
    const canEdit = isAdmin ? true : rep === undefined && openMonth;
    const entry: Record<string, unknown> = {
      id: rep ? rep.reportKey : null,
      participantId: p.participantUid,
      groupId: pGroupId,
      participant: nameParts,
      pioneerStatus: "none",
      participantActive: p.active,
      month: parsed.month,
      year: parsed.year,
      ministry: rep ? rep.sharedInMinistry : false,
      bibleStudies: rep ? rep.bibleStudies : 0,
      hours: rep ? tenthsToHours(rep.hoursTenths) : null,
      creditHours: rep ? tenthsToHours(rep.creditHoursTenths) : null,
      pioneerAux: rep ? rep.auxiliaryPioneer : false,
      remarks:
        rep && (!isLeader || rep.submittedBy === "self") ? rep.remarks : null,
      submittedBy: rep ? rep.submittedBy : null,
      createdAt: rep ? rep.createdAt : null,
      updatedAt: rep ? rep.updatedAt : null,
      canEdit,
    };
    if (dueMonth && !rep && p.participantUid !== device.participantUid) {
      entry.canRemind = true;
    }
    reportsOut.push(entry);
  }

  const responsePayload: Record<string, unknown> = {
    month: parsed.month,
    year: parsed.year,
    groups: visibleGroups,
    ownParticipantId: device.participantUid,
    ownGroupId,
    canManageFieldServiceMeetings: isAdmin,
    reports: reportsOut,
  };
  if (isLeader) {
    responsePayload.groupLeaderAccess = true;
  }
  if (isAdmin && requestedGroupId === null) {
    const firstSubmission = submissionRows[0] ?? null;
    const branchReport = buildBranchReportSummary(
      firstSubmission,
      firstSubmission ? firstSubmission.lateReportCount : 0,
      0,
      0,
    );
    if (branchReport) {
      responsePayload.branchReport = branchReport;
    }
  }

  return mobileJson(200, responsePayload);
}

export async function PUT(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "PUT",
    routePath: "/clm-mobile/v1/field-service",
    requiredScopes: ["field-service:write", "assignments:self"],
  });
  if (!auth.ok) {
    return auth.response!;
  }
  const device = auth.device!;
  const isAdmin = device.mode === "admin" && device.scopes.includes("field-service:write");
  const isLeader =
    !isAdmin &&
    canActAsGroupLeader(device.mode, device.participantRoleKind, device.participantGroupLabel);

  if (!isAdmin && !isLeader) {
    return mobileError(
      403,
      "group_leader_required",
      "Only an administrator or group overseer can save field service reports.",
    );
  }

  const payload = parseJsonObject(request.body);
  if (!payload) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }

  const today = new Date().toISOString().slice(0, 10);
  const month = typeof payload.month === "number" ? payload.month : 0;
  const year = typeof payload.year === "number" ? payload.year : 0;
  if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(year) || year < 2000) {
    return mobileError(400, "invalid_request", "Provide valid month and year.");
  }
  if (isLeader && !isOpenReportMonth(year, month, today)) {
    return mobileError(
      409,
      "report_month_closed",
      "Group overseers can only fill in missing reports for last month or this month.",
    );
  }

  const rawReports = payload.reports;
  if (!Array.isArray(rawReports)) {
    return mobileError(400, "invalid_request", "reports must be an array.");
  }
  const items: unknown[] = rawReports as unknown[];

  const [participants, existingReports] = await Promise.all([
    db.system.participants.list({ limit: 500 }),
    db.system.service_reports.list({ where: { year, month }, limit: 500 }),
  ]);

  const partByUid: Record<string, ParticipantLookupRow> = {};
  for (let i = 0; i < participants.length; i += 1) {
    const p = participants[i];
    if (p) partByUid[`p:${p.participantUid}`] = p;
  }

  const existingByUid: Record<string, ServiceReportRowLike> = {};
  for (let i = 0; i < existingReports.length; i += 1) {
    const r = existingReports[i];
    if (r) existingByUid[`p:${r.participantUid}`] = r;
  }

  const leaderGroup = device.participantGroupLabel ? device.participantGroupLabel.trim() : "";
  const planned: PlannedFieldServiceMutation[] = [];

  for (let i = 0; i < items.length; i += 1) {
    const raw = items[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return mobileError(400, "invalid_request", "Each report entry must be an object.");
    }
    const entry = raw as Record<string, unknown>;
    const pUid = typeof entry.participantId === "string" ? entry.participantId.trim() : "";
    const participant = Object.hasOwn(partByUid, `p:${pUid}`)
      ? partByUid[`p:${pUid}`]
      : undefined;
    if (!participant) {
      return mobileError(
        isLeader ? 403 : 404,
        isLeader ? "group_leader_outside_group" : "not_found",
        "Participant not found.",
      );
    }
    const pGroup = participant.groupLabel ? participant.groupLabel.trim() : "";
    if (isLeader && pGroup !== leaderGroup) {
      return mobileError(
        403,
        "group_leader_outside_group",
        "You can only fill in reports for publishers in your own group.",
      );
    }

    const existing = Object.hasOwn(existingByUid, `p:${pUid}`)
      ? existingByUid[`p:${pUid}`]
      : undefined;

    if (entry.clear === true) {
      if (isLeader) {
        return mobileError(
          409,
          "report_already_sent",
          "Group overseers cannot clear saved reports.",
        );
      }
      planned.push({
        kind: "clear",
        participantUid: participant.participantUid,
        participantId: participant.id,
        existingId: existing ? existing.id : null,
        reportKey: buildReportKey(participant.participantUid, year, month),
        sharedInMinistry: false,
        bibleStudies: 0,
        auxiliaryPioneer: false,
        hoursTenths: null,
        creditHoursTenths: null,
        remarks: null,
        submittedBy: "congregation",
      });
      continue;
    }

    const ministry = entry.ministry === true;
    const pioneerAux = entry.pioneerAux === true;
    const bibleStudiesRaw = typeof entry.bibleStudies === "number" ? entry.bibleStudies : 0;
    if (!Number.isInteger(bibleStudiesRaw) || bibleStudiesRaw < 0 || bibleStudiesRaw > MAX_BIBLE_STUDIES) {
      return mobileError(400, "invalid_request", "Bible studies must be a whole number.");
    }
    const hoursOpt = hoursToTenths(entry.hours);
    if (!hoursOpt.ok) {
      return mobileError(400, "invalid_request", "Hours must be between 0 and 744.");
    }

    const rawRemarks = typeof entry.remarks === "string" ? entry.remarks.trim() : "";
    if (isLeader && rawRemarks !== "") {
      return mobileError(
        400,
        "remarks_not_allowed",
        "Group overseer fill-ins cannot include remarks.",
      );
    }
    if (rawRemarks.length > MAX_REMARKS_CHARS) {
      return mobileError(400, "invalid_request", "Remarks are too long.");
    }
    const remarks = rawRemarks !== "" ? rawRemarks : null;

    if (isLeader) {
      if (!ministry && (bibleStudiesRaw > 0 || hoursOpt.value !== null || pioneerAux)) {
        return mobileError(
          400,
          "report_needs_ministry",
          "Tick Shared in the ministry before entering studies, auxiliary pioneer, or hours.",
        );
      }
      if (hoursOpt.value !== null && !pioneerAux) {
        return mobileError(
          400,
          "hours_not_reported",
          "Hours are only reported for auxiliary or regular pioneers.",
        );
      }
      if (existing) {
        const unchanged =
          existing.sharedInMinistry === ministry &&
          existing.bibleStudies === bibleStudiesRaw &&
          existing.auxiliaryPioneer === pioneerAux &&
          existing.hoursTenths === hoursOpt.value;
        if (unchanged) {
          continue;
        }
        return mobileError(
          409,
          "report_already_sent",
          "A report has already been saved for this publisher.",
        );
      }
    }

    let creditHoursTenths: number | null = existing ? existing.creditHoursTenths : null;
    if (Object.hasOwn(entry, "creditHours")) {
      const creditOpt = hoursToTenths(entry.creditHours);
      if (!creditOpt.ok) {
        return mobileError(400, "invalid_request", "Credit hours must be between 0 and 744.");
      }
      if (isLeader && creditOpt.value !== null) {
        return mobileError(
          400,
          "credit_not_reported",
          "Credit hours can only be entered by pioneers.",
        );
      }
      creditHoursTenths = creditOpt.value;
    }

    const reportKey = buildReportKey(participant.participantUid, year, month);
    const submitter: "leader" | "congregation" = isLeader ? "leader" : "congregation";
    planned.push({
      kind: existing ? "update" : "create",
      participantUid: participant.participantUid,
      participantId: participant.id,
      existingId: existing ? existing.id : null,
      reportKey,
      sharedInMinistry: ministry,
      bibleStudies: bibleStudiesRaw,
      auxiliaryPioneer: pioneerAux,
      hoursTenths: hoursOpt.value,
      creditHoursTenths,
      remarks,
      submittedBy: submitter,
    });
  }

  // Coalesce duplicate participantId entries (keeping the last entry for each key)
  // so parallel writes never race on the same row or reportKey.
  const lastIndexByUid: Record<string, number> = {};
  for (let i = 0; i < planned.length; i += 1) {
    const op = planned[i];
    if (!op) continue;
    lastIndexByUid[`p:${op.participantUid}`] = i;
  }

  const writeOps: PlannedFieldServiceMutation[] = [];
  let savedCount = 0;
  for (let i = 0; i < planned.length; i += 1) {
    const op = planned[i];
    if (!op) continue;
    if (lastIndexByUid[`p:${op.participantUid}`] !== i) continue;
    if (op.kind === "clear") {
      if (op.existingId !== null) {
        writeOps.push(op);
      }
      continue;
    }
    writeOps.push(op);
    savedCount += 1;
  }

  const nowIso = new Date().toISOString();
  const ranges = buildMobileBatchRanges(writeOps.length);
  for (let r = 0; r < ranges.length; r += 1) {
    const range = ranges[r];
    if (!range) continue;
    const batch: Promise<unknown>[] = [];
    for (let i = range.start; i < range.end; i += 1) {
      const op = writeOps[i];
      if (!op) continue;
      if (op.kind === "clear" && op.existingId !== null) {
        batch.push(db.system.service_reports.purge(op.existingId));
      } else if (op.kind === "update" && op.existingId !== null) {
        batch.push(
          db.system.service_reports.update(op.existingId, {
            sharedInMinistry: op.sharedInMinistry,
            bibleStudies: op.bibleStudies,
            auxiliaryPioneer: op.auxiliaryPioneer,
            hoursTenths: op.hoursTenths,
            creditHoursTenths: op.creditHoursTenths,
            remarks: op.remarks,
            submittedBy: op.submittedBy,
            submittedByParticipantId: device.participantRowId,
            locked: isAdmin,
            updatedAt: nowIso,
          }),
        );
      } else {
        batch.push(
          db.system.service_reports.create({
            reportKey: op.reportKey,
            participantId: op.participantId,
            participantUid: op.participantUid,
            month,
            year,
            sharedInMinistry: op.sharedInMinistry,
            bibleStudies: op.bibleStudies,
            auxiliaryPioneer: op.auxiliaryPioneer,
            hoursTenths: op.hoursTenths,
            creditHoursTenths: op.creditHoursTenths,
            remarks: op.remarks,
            submittedBy: op.submittedBy,
            submittedByParticipantId: device.participantRowId,
            locked: isAdmin,
            createdAt: nowIso,
            updatedAt: nowIso,
          }),
        );
      }
    }
    if (batch.length > 0) {
      await Promise.all(batch);
    }
  }

  return mobileJson(200, { saved: savedCount, month, year });
}

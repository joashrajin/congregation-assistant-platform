import { createHash } from "node:crypto";
import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";
import { canManagePublicTalks } from "../../../../../lib/mobile-ministry";
import { isValidPeriod } from "../../../../../lib/mobile-pioneers";
import { readVapidConfig } from "../../../../../lib/web-push-sender";
import { webPushFanoutJob } from "../../../../../web-push-fanout";

export const access = "anyone";

function tokenForDraft(kind: string, month: string, count: number): string {
  return createHash("sha256").update(`${kind}|${month}|${count}`).digest("hex").slice(0, 32);
}

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/schedule-drafts/publish",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (device.mode !== "admin" && !canManagePublicTalks(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Publishing schedule drafts requires authorization.");
  }
  const body = parseJsonObject(request.body);
  if (!body) return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  const kindRaw = typeof body.kind === "string" ? body.kind.trim() : "";
  const month = typeof body.month === "string" ? body.month.trim() : "";
  const expectedToken = typeof body.expectedToken === "string" ? body.expectedToken.trim() : "";

  if (
    (kindRaw !== "midweek" &&
      kindRaw !== "support" &&
      kindRaw !== "service" &&
      kindRaw !== "publicTalks") ||
    !isValidPeriod(month)
  ) {
    return mobileError(400, "invalid_request", "Valid kind and month (YYYY-MM) are required.");
  }
  const kind: "midweek" | "support" | "service" | "publicTalks" =
    kindRaw === "midweek"
      ? "midweek"
      : kindRaw === "support"
        ? "support"
        : kindRaw === "service"
          ? "service"
          : "publicTalks";
  if (kind !== "publicTalks" && device.mode !== "admin") {
    return mobileError(
      403,
      "forbidden",
      "Publishing non-public-talk schedule drafts requires an administrator device.",
    );
  }
  const draftKey = `${kind}|${month}`;

  const [pubRows, talkRows] = await Promise.all([
    db.system.schedule_draft_publications.list({ where: { draftKey }, limit: 1 }),
    kind === "publicTalks"
      ? db.system.public_talks.list({ limit: 300 })
      : Promise.resolve([]),
  ]);

  const monthDraftTalks = talkRows.filter(
    (t) => t.isDraft && t.talkDate.startsWith(month),
  );
  const existingPub = pubRows[0];
  const currentToken = existingPub
    ? existingPub.stateToken
    : tokenForDraft(kind, month, monthDraftTalks.length);
  if (expectedToken !== "" && expectedToken !== currentToken) {
    return mobileError(409, "draft_changed", "This draft changed since you opened it.");
  }

  const nowIso = new Date().toISOString();
  for (let i = 0; i < monthDraftTalks.length; i += 1) {
    const t = monthDraftTalks[i];
    if (!t) continue;
    await db.system.public_talks.update(t.id, { isDraft: false, updatedAt: nowIso });
  }

  const nextToken = tokenForDraft(kind, month, 0);
  if (existingPub) {
    await db.system.schedule_draft_publications.update(existingPub.id, {
      published: true,
      publishedAt: nowIso,
      stateToken: nextToken,
      updatedAt: nowIso,
    });
  } else {
    await db.system.schedule_draft_publications.create({
      draftKey,
      kind,
      month,
      published: true,
      publishedAt: nowIso,
      stateToken: nextToken,
      updatedAt: nowIso,
    });
  }

  if (readVapidConfig()) {
    try {
      await webPushFanoutJob.enqueue({
        category: "assignments",
        excludeDeviceUid: device.deviceUid,
        targetScope: { kind: "all" },
        payload: {
          type: "assignments",
          tag: `clm-schedule-${kind}-${month}`,
          title: "Schedule updated",
          body: `The ${month} schedule has been published.`,
          url: "/app",
        },
      });
    } catch {
      // Best-effort push delivery must never fail schedule publication.
    }
  }

  return mobileJson(200, {
    kind,
    month,
    published: true,
    publishedAt: nowIso,
    publishedCount: monthDraftTalks.length,
    stateToken: nextToken,
    told: monthDraftTalks.length,
  });
}

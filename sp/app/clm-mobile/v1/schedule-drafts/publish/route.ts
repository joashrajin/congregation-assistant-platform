import { createHash } from "node:crypto";
import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../../lib/mobile-http";
import { canManagePublicTalks } from "../../../../../lib/mobile-ministry";
import { isValidPeriod, monthDateBounds } from "../../../../../lib/mobile-pioneers";
import { readVapidConfig } from "../../../../../lib/web-push-sender";
import { webPushFanoutJob } from "../../../../../web-push-fanout";

export const access = "anyone";

const PUBLISH_WRITE_CHUNK_SIZE = 4;

function tokenForDraft(kind: string, month: string, count: number): string {
  return createHash("sha256").update(`${kind}|${month}|${count}`).digest("hex").slice(0, 32);
}

async function runInBoundedChunks(
  tasks: (() => Promise<void>)[],
  chunkSize: number,
): Promise<void> {
  const step = chunkSize > 0 ? chunkSize : 1;
  for (let i = 0; i < tasks.length; i += step) {
    const end = i + step < tasks.length ? i + step : tasks.length;
    const batch: Promise<void>[] = [];
    for (let j = i; j < end; j += 1) {
      const task = tasks[j];
      if (task) {
        batch.push(task());
      }
    }
    await Promise.all(batch);
  }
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
  const yearNum = Number.parseInt(month.slice(0, 4), 10);
  const monthNum = Number.parseInt(month.slice(5, 7), 10);
  const bounds = monthDateBounds(yearNum, monthNum);

  const [pubRows, talkRows] = await Promise.all([
    db.system.schedule_draft_publications.list({
      where: { draftKey },
      limit: 1,
      columns: { id: true, stateToken: true },
    }),
    kind === "publicTalks"
      ? db.system.public_talks.list({
          where: { isDraft: true, talkDate: { gte: bounds.from, lte: bounds.to } },
          orderBy: { talkDate: "asc" },
          limit: 300,
          columns: { id: true, talkDate: true, isDraft: true },
        })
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
  const updateTasks: (() => Promise<void>)[] = [];
  for (let i = 0; i < monthDraftTalks.length; i += 1) {
    const t = monthDraftTalks[i];
    if (!t) continue;
    const talkId = t.id;
    updateTasks.push(async () => {
      await db.system.public_talks.update(talkId, { isDraft: false, updatedAt: nowIso });
    });
  }
  await runInBoundedChunks(updateTasks, PUBLISH_WRITE_CHUNK_SIZE);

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

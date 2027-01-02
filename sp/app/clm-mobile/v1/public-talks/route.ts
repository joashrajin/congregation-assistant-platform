import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import {
  mobileError,
  mobileJson,
  parseJsonObject,
  requireMobileAuth,
} from "../../../../lib/mobile-http";
import { canManagePublicTalks } from "../../../../lib/mobile-ministry";
import { isValidIsoDate } from "../../../../lib/mobile-pioneers";
import { generateUid } from "../../../../lib/mobile-requests";

export const access = "anyone";

export async function GET(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "GET",
    routePath: "/clm-mobile/v1/public-talks",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  const canManage = canManagePublicTalks(device.mode, device.participantRoleKind);
  const [talks, awayTalks] = await Promise.all([
    canManage
      ? db.system.public_talks.list({
          orderBy: { talkDate: "desc" },
          limit: 200,
          columns: {
            talkUid: true,
            talkDate: true,
            outlineNumber: true,
            title: true,
            songNumber: true,
            speakerName: true,
            speakerCongregation: true,
            chairmanName: true,
            watchtowerReaderName: true,
            hospitalityGroup: true,
            hospitalityHostName: true,
            notes: true,
            isDraft: true,
          },
        })
      : db.system.public_talks.list({
          where: { isDraft: false },
          orderBy: { talkDate: "desc" },
          limit: 200,
          columns: {
            talkUid: true,
            talkDate: true,
            outlineNumber: true,
            title: true,
            songNumber: true,
            speakerName: true,
            speakerCongregation: true,
            chairmanName: true,
            watchtowerReaderName: true,
            hospitalityGroup: true,
            hospitalityHostName: true,
            notes: true,
            isDraft: true,
          },
        }),
    db.system.away_talks.list({
      orderBy: { talkDate: "desc" },
      limit: 100,
      columns: {
        awayTalkUid: true,
        talkDate: true,
        speakerName: true,
        hostCongregation: true,
        outlineNumber: true,
        title: true,
        notes: true,
      },
    }),
  ]);

  const orderedTalks = [...talks].reverse();
  const orderedAwayTalks = [...awayTalks].reverse();
  const visibleTalks = canManage ? orderedTalks : orderedTalks.filter((t) => !t.isDraft);
  return mobileJson(200, {
    contractVersion: 1,
    canManage,
    talks: visibleTalks.map((t) => ({
      id: t.talkUid,
      date: t.talkDate,
      outlineNumber: t.outlineNumber ?? null,
      title: t.title,
      songNumber: t.songNumber ?? null,
      speakerName: t.speakerName,
      speakerCongregation: t.speakerCongregation,
      chairmanName: t.chairmanName ?? null,
      watchtowerReaderName: t.watchtowerReaderName ?? null,
      hospitalityGroup: t.hospitalityGroup ?? null,
      hospitalityHostName: t.hospitalityHostName ?? null,
      notes: t.notes ?? "",
      isDraft: t.isDraft,
    })),
    awayTalks: orderedAwayTalks.map((a) => ({
      id: a.awayTalkUid,
      date: a.talkDate,
      speakerName: a.speakerName,
      hostCongregation: a.hostCongregation,
      outlineNumber: a.outlineNumber ?? null,
      title: a.title,
      notes: a.notes ?? "",
    })),
  });
}

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const auth = await requireMobileAuth(request, db, {
    method: "POST",
    routePath: "/clm-mobile/v1/public-talks",
    requiredScopes: ["schedule:read"],
  });
  if (!auth.ok) return auth.response!;
  const device = auth.device!;
  if (!canManagePublicTalks(device.mode, device.participantRoleKind)) {
    return mobileError(403, "forbidden", "Managing public talks requires authorization.");
  }
  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Request body must be a JSON object.");
  }
  const talkDate = typeof body.date === "string" ? body.date.trim() : "";
  if (!isValidIsoDate(talkDate)) {
    return mobileError(400, "invalid_request", "Valid date (YYYY-MM-DD) is required.");
  }
  const talkUid = generateUid("talk");
  const outlineNumber = typeof body.outlineNumber === "number" ? Math.floor(body.outlineNumber) : undefined;
  const songNumber = typeof body.songNumber === "number" ? Math.floor(body.songNumber) : undefined;
  const title = typeof body.title === "string" ? body.title.trim().slice(0, 240) : "";
  const speakerName = typeof body.speakerName === "string" ? body.speakerName.trim().slice(0, 120) : "";
  const speakerCongregation =
    typeof body.speakerCongregation === "string" ? body.speakerCongregation.trim().slice(0, 120) : "";
  const chairmanName =
    (typeof body.chairmanName === "string" ? body.chairmanName.trim() : "") !== "" ? (typeof body.chairmanName === "string" ? body.chairmanName.trim() : "").slice(0, 120)
      : undefined;
  const watchtowerReaderName =
    (typeof body.watchtowerReaderName === "string" ? body.watchtowerReaderName.trim() : "") !== "" ? (typeof body.watchtowerReaderName === "string" ? body.watchtowerReaderName.trim() : "").slice(0, 120)
      : undefined;
  const isDraft = body.isDraft === true;
  const notes =
    (typeof body.notes === "string" ? body.notes.trim() : "") !== "" ? (typeof body.notes === "string" ? body.notes.trim() : "").slice(0, 1000)
      : undefined;

  await db.system.public_talks.create({
    talkUid,
    talkDate,
    outlineNumber,
    title,
    songNumber,
    speakerName,
    speakerCongregation,
    chairmanName,
    watchtowerReaderName,
    notes,
    isDraft,
    updatedAt: new Date().toISOString(),
  });

  return mobileJson(201, {
    id: talkUid,
    date: talkDate,
    outlineNumber: outlineNumber ?? null,
    title,
    speakerName,
    speakerCongregation,
    isDraft,
  });
}

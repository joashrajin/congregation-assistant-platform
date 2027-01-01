import { job } from "spacepress";
import { canSeeNoticeAudience, type NoticeAudienceType } from "./lib/mobile-notices";
import { canManageAssignmentNotices } from "./lib/mobile-requests";
import { fanOutWebPushSystem, type WebPushCategory } from "./lib/web-push-fanout";
import { readVapidConfig } from "./lib/web-push-sender";

export type WebPushTargetScopeKind = "all" | "notice_audience" | "assignment_notice_managers";

export interface WebPushTargetScope {
  kind: WebPushTargetScopeKind;
  audienceType?: NoticeAudienceType;
  audienceGroupLabel?: string | null;
}

export interface WebPushNotificationPayload {
  type: WebPushCategory;
  tag: string;
  title: string;
  body: string;
  url: string;
}

export interface WebPushFanoutJobInput {
  category: WebPushCategory;
  payload: WebPushNotificationPayload;
  excludeDeviceUid?: string;
  maxSubscriptions?: number;
  targetScope: WebPushTargetScope;
}

export const webPushFanoutJob = job(
  { retries: 0 },
  async ({ db }, input: WebPushFanoutJobInput) => {
    let configured = false;
    try {
      configured = readVapidConfig() !== null;
    } catch {
      return;
    }
    if (!configured) {
      return;
    }

    let participantIds: number[] | undefined = undefined;
    const scope = input.targetScope;

    if (scope.kind === "notice_audience") {
      const audienceType = scope.audienceType ?? "all";
      const audienceGroupLabel = scope.audienceGroupLabel ?? null;
      if (audienceType !== "all") {
        const recipients = await db.participants.list({
          where: { active: true },
          limit: 2500,
          columns: { id: true, roleKind: true, groupLabel: true },
        });
        const ids: number[] = [];
        const seen: Record<string, true> = {};
        for (let i = 0; i < recipients.length; i += 1) {
          const p = recipients[i];
          if (!p) continue;
          if (
            canSeeNoticeAudience(
              {
                audienceType,
                audienceGroupLabel,
              },
              {
                roleKind: p.roleKind ?? "",
                groupLabel: p.groupLabel ?? null,
                isAdmin: false,
              },
            )
          ) {
            const key = `p:${p.id}`;
            if (!Object.hasOwn(seen, key)) {
              seen[key] = true;
              ids.push(p.id);
            }
          }
        }
        participantIds = ids;
      }
    } else if (scope.kind === "assignment_notice_managers") {
      const [activeParticipants, adminDevices] = await Promise.all([
        db.participants.list({
          where: { active: true },
          limit: 2500,
          columns: { id: true, roleKind: true },
        }),
        db.mobile_devices.list({
          where: { mode: "admin" },
          limit: 500,
          columns: { participantId: true, revokedAt: true },
        }),
      ]);
      const ids: number[] = [];
      const seen: Record<string, true> = {};
      for (let i = 0; i < activeParticipants.length; i += 1) {
        const p = activeParticipants[i];
        if (!p) continue;
        if (canManageAssignmentNotices("", p.roleKind ?? "")) {
          const key = `p:${p.id}`;
          if (!Object.hasOwn(seen, key)) {
            seen[key] = true;
            ids.push(p.id);
          }
        }
      }
      for (let i = 0; i < adminDevices.length; i += 1) {
        const d = adminDevices[i];
        if (!d) continue;
        if (!d.revokedAt && typeof d.participantId === "number") {
          const key = `p:${d.participantId}`;
          if (!Object.hasOwn(seen, key)) {
            seen[key] = true;
            ids.push(d.participantId);
          }
        }
      }
      participantIds = ids;
    }

    const notificationPayload: Record<string, unknown> = {
      type: input.payload.type,
      tag: input.payload.tag,
      title: input.payload.title,
      body: input.payload.body,
      url: input.payload.url,
    };

    await fanOutWebPushSystem(db, {
      category: input.category,
      payload: notificationPayload,
      participantIds,
      excludeDeviceUid: input.excludeDeviceUid,
      maxSubscriptions: input.maxSubscriptions,
    });
  },
);

import type { RouteCtx, RouteRequest, RouteResponse } from "spacepress/server";
import { constantTimeEqualHex, readValidConfiguredKeys } from "../../../../lib/crypto";
import { slugifyPeerId } from "../../../../lib/hall-bridge";
import {
  HALL_ROTA_HEADERS,
  buildHallRotaViewResponse,
  hasOnlyAllowedKeys,
  isValidHallRotaKey,
} from "../../../../lib/mobile-admin-pairing";
import { hashMobileSecret } from "../../../../lib/mobile-auth";
import { addDaysIso, mondayOfDate } from "../../../../lib/mobile-hall-duties";
import { mobileError, parseJsonObject } from "../../../../lib/mobile-http";

export const access = "anyone";

export async function POST(request: RouteRequest, { db }: RouteCtx): Promise<RouteResponse> {
  const body = parseJsonObject(request.body);
  if (!body) {
    return mobileError(400, "invalid_request", "Expected a JSON object with exactly key.");
  }
  if (!hasOnlyAllowedKeys(body, ["key"]) || !Object.hasOwn(body, "key")) {
    return mobileError(400, "invalid_request", "Expected a JSON object with exactly key.");
  }

  const keyValue = typeof body.key === "string" ? body.key : "";
  if (keyValue === "" || !isValidHallRotaKey(keyValue)) {
    return mobileError(
      404,
      "hall_rota_link_invalid",
      "This link is incomplete. Ask whoever sent it for the link again.",
    );
  }

  const keys = readValidConfiguredKeys();
  if (!keys) {
    return mobileError(503, "mobile_unavailable", "Mobile authentication keys are not configured.");
  }

  const storedRows = await db.system.hall_rota_links.list({
    where: { singletonKey: "default" },
    limit: 1,
  });
  const stored = storedRows[0];
  if (!stored) {
    return mobileError(
      404,
      "hall_rota_link_invalid",
      "This link has been turned off or replaced. Ask whoever sent it for the new link.",
    );
  }
  const candidateHash = hashMobileSecret("hall_rota.link", keyValue, keys.tokenKey);
  if (!constantTimeEqualHex(stored.tokenHash, candidateHash)) {
    return mobileError(
      404,
      "hall_rota_link_invalid",
      "This link has been turned off or replaced. Ask whoever sent it for the new link.",
    );
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const fromMonday = mondayOfDate(todayIso);
  const toMonday = addDaysIso(fromMonday, 25 * 7);

  const [settingsRows, peerRows, dutyRows] = await Promise.all([
    db.system.workspace_settings.list({ where: { singletonKey: "default" }, limit: 1 }),
    db.system.hall_bridge_peers.list({ limit: 50 }),
    db.system.hall_bridge_duties.list({
      where: { weekStart: { gte: fromMonday, lte: toMonday } },
      limit: 500,
    }),
  ]);

  const settings = settingsRows[0];
  const ownCongName = settings ? settings.congregationName : "Our congregation";
  const ownPeerId = slugifyPeerId(ownCongName);

  const payload = buildHallRotaViewResponse({
    ownCongName,
    ownPeerId,
    todayIso,
    peerRows,
    dutyRows,
  });

  return {
    status: 200,
    headers: HALL_ROTA_HEADERS,
    body: JSON.stringify(payload) ?? "{}",
  };
}

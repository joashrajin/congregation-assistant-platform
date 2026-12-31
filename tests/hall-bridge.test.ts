import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildBridgePathAndQuery,
  buildDutyKey,
  hashBridgeNonce,
  hashBridgePairingToken,
  isBridgeTimestampFresh,
  isValidPeerId,
  mergeChecklistItem,
  mergeChecklistStates,
  parseChecklistStateJson,
  safeJsonParseStringArray,
  sanitizeChecklistState,
  signBridgeRequest,
  verifyBridgeSignature,
} from "../sp/lib/hall-bridge";

describe("sp/lib/hall-bridge", () => {
  it("validates peer IDs strictly", () => {
    expect(isValidPeerId("mhill")).toBe(true);
    expect(isValidPeerId("ptn-south")).toBe(true);
    expect(isValidPeerId("hall_01")).toBe(true);
    expect(isValidPeerId("A")).toBe(false);
    expect(isValidPeerId("UpperCase")).toBe(false);
    expect(isValidPeerId("../escape")).toBe(false);
  });

  it("sorts query entries deterministically when building signed paths", () => {
    expect(
      buildBridgePathAndQuery("/clm-hall-bridge/v1/changes", [
        ["since", "2026-12-28T00:00:00Z"],
        ["limit", "50"],
      ]),
    ).toBe("/clm-hall-bridge/v1/changes?limit=50&since=2026-12-28T00%3A00%3A00Z");

    expect(buildBridgePathAndQuery("/clm-hall-bridge/v1/snapshot", [])).toBe(
      "/clm-hall-bridge/v1/snapshot",
    );
  });

  it("signs and verifies canonical HMAC-SHA256 requests and rejects tampering", () => {
    const secret = "bridge-secret-value-for-test";
    const path = "/clm-hall-bridge/v1/sync/push";
    const ts = "1766935800";
    const nonce = "nonce-1234567890abcdef";
    const body = JSON.stringify({ hallUid: "hall_mhill_001", hallDuties: [] });

    const sig = signBridgeRequest(secret, "POST", path, ts, nonce, body);
    expect(verifyBridgeSignature(secret, "post", path, ts, nonce, body, sig)).toBe(true);
    expect(verifyBridgeSignature(secret, "POST", path, ts, nonce, body + " ", sig)).toBe(false);
    expect(verifyBridgeSignature("wrong-secret", "POST", path, ts, nonce, body, sig)).toBe(false);
    expect(verifyBridgeSignature(secret, "GET", path, ts, nonce, body, sig)).toBe(false);
    expect(verifyBridgeSignature(secret, "POST", path, ts, nonce, body, "not-hex")).toBe(false);
  });

  it("enforces ±300s timestamp freshness window", () => {
    const nowMs = 1_766_935_800_000;
    expect(isBridgeTimestampFresh("1766935800", nowMs)).toBe(true);
    expect(isBridgeTimestampFresh("1766936100", nowMs)).toBe(true);
    expect(isBridgeTimestampFresh("1766935500", nowMs)).toBe(true);
    expect(isBridgeTimestampFresh("1766936101", nowMs)).toBe(false);
    expect(isBridgeTimestampFresh("1766935499", nowMs)).toBe(false);
    expect(isBridgeTimestampFresh("abc", nowMs)).toBe(false);
  });

  it("hashes nonces and pairing tokens deterministically with purpose separation", () => {
    const tokenKey = randomBytes(32);
    const n1 = hashBridgeNonce("mhill", "nonce-abc", tokenKey);
    const n2 = hashBridgeNonce("mhill", "nonce-abc", tokenKey);
    const n3 = hashBridgeNonce("ptn-south", "nonce-abc", tokenKey);
    expect(n1).toBe(n2);
    expect(n1).not.toBe(n3);

    const p1 = hashBridgePairingToken("pair-token-xyz", tokenKey);
    const p2 = hashBridgePairingToken("pair-token-xyz", tokenKey);
    expect(p1).toBe(p2);
    expect(p1).not.toBe(n1);
  });

  it("strips participantId and any extra fields when sanitizing checklistState", () => {
    const sanitized = sanitizeChecklistState({
      "s1-i1": {
        status: "done",
        updatedAt: "2026-12-28T11:20:00Z",
        participantId: "p-secret-123",
        displayName: "Should Be Dropped",
      },
      "s1-i2": {
        status: "invalid",
        updatedAt: "2026-12-28T11:20:00Z",
      },
    });
    expect(sanitized).toEqual({
      "s1-i1": {
        status: "done",
        updatedAt: "2026-12-28T11:20:00Z",
      },
    });
  });

  it("merges checklist items deterministically by updatedAt and status rank", () => {
    const base = {
      "s1-i1": { status: "na" as const, updatedAt: "2026-12-28T10:00:00Z" },
    };

    // Older update is ignored
    const older = mergeChecklistItem(base, "s1-i1", "done", "2026-12-28T09:59:59Z");
    expect(older.changed).toBe(false);
    expect(older.state["s1-i1"]?.status).toBe("na");

    // Same timestamp tie breaks done > na > ""
    const tie = mergeChecklistItem(base, "s1-i1", "done", "2026-12-28T10:00:00Z");
    expect(tie.changed).toBe(true);
    expect(tie.state["s1-i1"]?.status).toBe("done");

    // Newer update wins even if clearing
    const newer = mergeChecklistItem(tie.state, "s1-i1", "", "2026-12-28T12:00:00Z");
    expect(newer.changed).toBe(true);
    expect(newer.state["s1-i1"]?.status).toBe("");

    // Batch merge preserves untouched items
    const batch = mergeChecklistStates(base, {
      "s1-i2": { status: "done", updatedAt: "2026-12-28T11:00:00Z" },
    });
    expect(batch["s1-i1"]?.status).toBe("na");
    expect(batch["s1-i2"]?.status).toBe("done");
    expect(buildDutyKey("2026-12-28", "cleaning")).toBe("2026-12-28:cleaning");
  });

  it("parses and sanitizes checklist state JSON with safe fallback on malformed or non-object inputs", () => {
    const parsed = parseChecklistStateJson(
      JSON.stringify({
        "s1-i1": {
          status: "done",
          updatedAt: "2026-12-28T11:20:00Z",
          participantId: "p-secret-123",
        },
        "s1-i2": {
          status: "bogus",
          updatedAt: "2026-12-28T11:20:00Z",
        },
      }),
    );
    expect(parsed).toEqual({
      "s1-i1": {
        status: "done",
        updatedAt: "2026-12-28T11:20:00Z",
      },
    });
    expect(parseChecklistStateJson("{not-json")).toEqual({});
    expect(parseChecklistStateJson("[]")).toEqual({});
    expect(parseChecklistStateJson("null")).toEqual({});
    expect(parseChecklistStateJson('"text"')).toEqual({});
  });

  it("parses JSON string arrays while preserving empty strings and falling back to [] on invalid inputs", () => {
    expect(safeJsonParseStringArray('["alpha", "", "beta", 42, null, true]')).toEqual([
      "alpha",
      "",
      "beta",
    ]);
    expect(safeJsonParseStringArray("{not-json")).toEqual([]);
    expect(safeJsonParseStringArray('{"a":"b"}')).toEqual([]);
    expect(safeJsonParseStringArray("null")).toEqual([]);
  });
});

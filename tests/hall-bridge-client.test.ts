import { describe, expect, it } from "vitest";
import {
  buildSignedBridgeHeaders,
  extractBridgePath,
  parseHallRotaLink,
  parsePairingPayload,
  slugifyPeerId,
} from "../sp/lib/hall-bridge-client";
import { verifyBridgeSignature } from "../sp/lib/hall-bridge";

describe("sp/lib/hall-bridge-client", () => {
  it("slugifies congregation display names safely", () => {
    expect(slugifyPeerId("Lakeside South")).toBe("lakeside-south");
    expect(slugifyPeerId("  Riverside (Main Hall)! ")).toBe("riverside-main-hall");
    expect(slugifyPeerId("A")).toBe("congregation");
  });

  it("validates pairing JSON strictly and requires https://", () => {
    const valid = parsePairingPayload(
      JSON.stringify({
        hostBaseUrl: "https://riverside.example.org/wp-json/clm-hall-bridge/v1/",
        hostPeerId: "Riverside",
        hallUid: "hall_riverside_001",
        hallName: "Riverside Kingdom Hall",
        token: "abcdefghijklmnopqrstuvwxyz012345",
      }),
    );
    expect(valid).toEqual({
      hostBaseUrl: "https://riverside.example.org/wp-json/clm-hall-bridge/v1",
      hostPeerId: "riverside",
      hallUid: "hall_riverside_001",
      hallName: "Riverside Kingdom Hall",
      token: "abcdefghijklmnopqrstuvwxyz012345",
    });

    expect(
      parsePairingPayload(
        JSON.stringify({
          hostBaseUrl: "http://insecure.example.org/clm-hall-bridge/v1",
          hostPeerId: "riverside",
          hallUid: "hall_riverside_001",
          token: "abcdefghijklmnopqrstuvwxyz012345",
        }),
      ),
    ).toBeNull();
    expect(parsePairingPayload("not-json")).toBeNull();
  });

  it("parses legacy WordPress Hall_Rota_Link URLs with #k= fragment", () => {
    const key = "A".repeat(43);
    const parsed = parseHallRotaLink(`https://riverside.example.org/clm/hall-rota/#k=${key}`);
    expect(parsed).toEqual({
      origin: "https://riverside.example.org",
      endpointUrl: "https://riverside.example.org/wp-json/clm-mobile/v1/hall-rota",
      key,
    });

    expect(parseHallRotaLink(`http://riverside.example.org/clm/hall-rota/#k=${key}`)).toBeNull();
    expect(parseHallRotaLink("https://riverside.example.org/clm/hall-rota/#k=too-short")).toBeNull();
  });

  it("extracts bridge paths and builds verifiable CLM-HALL-BRIDGE-V1 headers", () => {
    const path = extractBridgePath(
      "https://riverside.example.org/wp-json/clm-hall-bridge/v1/",
      "/changes",
    );
    expect(path).toBe("/wp-json/clm-hall-bridge/v1/changes");

    const headers = buildSignedBridgeHeaders({
      secret: "shared-secret-value",
      peerId: "lakeside-south",
      method: "GET",
      pathAndQuery: `${path}?since=2026-12-28T00%3A00%3A00Z`,
      rawBody: "",
      timestampSec: 1766935800,
      nonce: "nonce-1234567890abcdef",
    });

    expect(headers["x-clm-bridge-version"]).toBe("1");
    expect(headers["x-clm-bridge-peer"]).toBe("lakeside-south");
    expect(
      verifyBridgeSignature(
        "shared-secret-value",
        "GET",
        `${path}?since=2026-12-28T00%3A00%3A00Z`,
        headers["x-clm-bridge-timestamp"] ?? "",
        headers["x-clm-bridge-nonce"] ?? "",
        "",
        headers["x-clm-bridge-signature"] ?? "",
      ),
    ).toBe(true);
  });
});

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
    expect(slugifyPeerId("Ptn South")).toBe("ptn-south");
    expect(slugifyPeerId("  Mhill (Main Hall)! ")).toBe("mhill-main-hall");
    expect(slugifyPeerId("A")).toBe("congregation");
  });

  it("validates pairing JSON strictly and requires https://", () => {
    const valid = parsePairingPayload(
      JSON.stringify({
        hostBaseUrl: "https://mhill.example.org/wp-json/clm-hall-bridge/v1/",
        hostPeerId: "Mhill",
        hallUid: "hall_mhill_001",
        hallName: "Mhill Kingdom Hall",
        token: "abcdefghijklmnopqrstuvwxyz012345",
      }),
    );
    expect(valid).toEqual({
      hostBaseUrl: "https://mhill.example.org/wp-json/clm-hall-bridge/v1",
      hostPeerId: "mhill",
      hallUid: "hall_mhill_001",
      hallName: "Mhill Kingdom Hall",
      token: "abcdefghijklmnopqrstuvwxyz012345",
    });

    expect(
      parsePairingPayload(
        JSON.stringify({
          hostBaseUrl: "http://insecure.example.org/clm-hall-bridge/v1",
          hostPeerId: "mhill",
          hallUid: "hall_mhill_001",
          token: "abcdefghijklmnopqrstuvwxyz012345",
        }),
      ),
    ).toBeNull();
    expect(parsePairingPayload("not-json")).toBeNull();
  });

  it("parses legacy WordPress Hall_Rota_Link URLs with #k= fragment", () => {
    const key = "A".repeat(43);
    const parsed = parseHallRotaLink(`https://mhill.example.org/clm/hall-rota/#k=${key}`);
    expect(parsed).toEqual({
      origin: "https://mhill.example.org",
      endpointUrl: "https://mhill.example.org/wp-json/clm-mobile/v1/hall-rota",
      key,
    });

    expect(parseHallRotaLink(`http://mhill.example.org/clm/hall-rota/#k=${key}`)).toBeNull();
    expect(parseHallRotaLink("https://mhill.example.org/clm/hall-rota/#k=too-short")).toBeNull();
  });

  it("extracts bridge paths and builds verifiable CLM-HALL-BRIDGE-V1 headers", () => {
    const path = extractBridgePath(
      "https://mhill.example.org/wp-json/clm-hall-bridge/v1/",
      "/changes",
    );
    expect(path).toBe("/wp-json/clm-hall-bridge/v1/changes");

    const headers = buildSignedBridgeHeaders({
      secret: "shared-secret-value",
      peerId: "ptn-south",
      method: "GET",
      pathAndQuery: `${path}?since=2026-12-28T00%3A00%3A00Z`,
      rawBody: "",
      timestampSec: 1766935800,
      nonce: "nonce-1234567890abcdef",
    });

    expect(headers["x-clm-bridge-version"]).toBe("1");
    expect(headers["x-clm-bridge-peer"]).toBe("ptn-south");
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

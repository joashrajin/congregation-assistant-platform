import jsQR from "jsqr";
import { describe, expect, it } from "vitest";
import { encodeQrMatrix, renderQrDataUri, renderQrSvg } from "../sp/lib/qr-svg";

function decodeMatrixWithJsQr(text: string): { decoded: string | null; version: number } {
  const matrix = encodeQrMatrix(text);
  const quiet = 4;
  const scale = 4;
  const side = (matrix.size + quiet * 2) * scale;
  const rgba = new Uint8ClampedArray(side * side * 4);
  rgba.fill(255);

  for (let y = 0; y < matrix.size; y += 1) {
    const row = matrix.modules[y];
    if (!row) continue;
    for (let x = 0; x < matrix.size; x += 1) {
      if (!row[x]) continue;
      for (let sy = 0; sy < scale; sy += 1) {
        for (let sx = 0; sx < scale; sx += 1) {
          const px = (x + quiet) * scale + sx;
          const py = (y + quiet) * scale + sy;
          const idx = (py * side + px) * 4;
          rgba[idx] = 0;
          rgba[idx + 1] = 0;
          rgba[idx + 2] = 0;
          rgba[idx + 3] = 255;
        }
      }
    }
  }

  const result = jsQR(rgba, side, side);
  return { decoded: result ? result.data : null, version: matrix.version };
}

describe("pure-TS QR code SVG encoder", () => {
  it("encodes short payloads cleanly and decodes with jsQR", () => {
    const text = "hello-clm";
    const { decoded, version } = decodeMatrixWithJsQr(text);
    expect(version).toBe(1);
    expect(decoded).toBe(text);
  });

  it("encodes realistic Android pairing QR JSON v2 payloads cleanly", () => {
    const payload = JSON.stringify({
      version: 2,
      server: "https://congregation-assistant-platform.space.fast/clm-mobile/v1",
      pairingCode: "V-_nU3snGc3G2XuXjy8po7w_sl_30oHGgYqlrCSpBSI",
      mode: "admin",
      clientType: "android",
    });
    const { decoded, version } = decodeMatrixWithJsQr(payload);
    expect(version).toBeGreaterThanOrEqual(7);
    expect(decoded).toBe(payload);
  });

  it("encodes longer Version 10+ payloads (including version info bits) cleanly", () => {
    const longText = "A".repeat(240);
    const { decoded, version } = decodeMatrixWithJsQr(longText);
    expect(version).toBeGreaterThanOrEqual(11);
    expect(decoded).toBe(longText);
  });

  it("emits valid SVG markup and base64 data URI", () => {
    const svg = renderQrSvg("https://example.org", { sizePx: 280 });
    expect(svg).toContain("<svg ");
    expect(svg).toContain('<path d="M');
    expect(svg).toContain('width="280"');

    const uri = renderQrDataUri("https://example.org", 280);
    expect(uri.startsWith("data:image/svg+xml;base64,")).toBe(true);
    const decodedSvg = Buffer.from(
      uri.slice("data:image/svg+xml;base64,".length),
      "base64",
    ).toString("utf8");
    expect(decodedSvg).toBe(svg);
  });
});

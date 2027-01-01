// Pure-TypeScript ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1–14)
// Compiles cleanly under both Node 22 and SpacePress PHP 8 compiler with zero runtime dependencies.

interface VersionSpec {
  version: number;
  ecPerBlock: number;
  g1Blocks: number;
  g1Data: number;
  g2Blocks: number;
  g2Data: number;
  alignment: readonly number[];
}

const VERSION_SPECS: readonly VersionSpec[] = [
  { version: 1, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, alignment: [] },
  {
    version: 2,
    ecPerBlock: 16,
    g1Blocks: 1,
    g1Data: 28,
    g2Blocks: 0,
    g2Data: 0,
    alignment: [6, 18],
  },
  {
    version: 3,
    ecPerBlock: 26,
    g1Blocks: 1,
    g1Data: 44,
    g2Blocks: 0,
    g2Data: 0,
    alignment: [6, 22],
  },
  {
    version: 4,
    ecPerBlock: 18,
    g1Blocks: 2,
    g1Data: 32,
    g2Blocks: 0,
    g2Data: 0,
    alignment: [6, 26],
  },
  {
    version: 5,
    ecPerBlock: 24,
    g1Blocks: 2,
    g1Data: 43,
    g2Blocks: 0,
    g2Data: 0,
    alignment: [6, 30],
  },
  {
    version: 6,
    ecPerBlock: 16,
    g1Blocks: 4,
    g1Data: 27,
    g2Blocks: 0,
    g2Data: 0,
    alignment: [6, 34],
  },
  {
    version: 7,
    ecPerBlock: 18,
    g1Blocks: 4,
    g1Data: 31,
    g2Blocks: 0,
    g2Data: 0,
    alignment: [6, 22, 38],
  },
  {
    version: 8,
    ecPerBlock: 22,
    g1Blocks: 2,
    g1Data: 38,
    g2Blocks: 2,
    g2Data: 39,
    alignment: [6, 24, 42],
  },
  {
    version: 9,
    ecPerBlock: 22,
    g1Blocks: 3,
    g1Data: 36,
    g2Blocks: 2,
    g2Data: 37,
    alignment: [6, 26, 46],
  },
  {
    version: 10,
    ecPerBlock: 26,
    g1Blocks: 4,
    g1Data: 43,
    g2Blocks: 1,
    g2Data: 44,
    alignment: [6, 28, 50],
  },
  {
    version: 11,
    ecPerBlock: 30,
    g1Blocks: 1,
    g1Data: 50,
    g2Blocks: 4,
    g2Data: 51,
    alignment: [6, 30, 54],
  },
  {
    version: 12,
    ecPerBlock: 22,
    g1Blocks: 6,
    g1Data: 36,
    g2Blocks: 2,
    g2Data: 37,
    alignment: [6, 32, 58],
  },
  {
    version: 13,
    ecPerBlock: 22,
    g1Blocks: 8,
    g1Data: 37,
    g2Blocks: 1,
    g2Data: 38,
    alignment: [6, 34, 62],
  },
  {
    version: 14,
    ecPerBlock: 24,
    g1Blocks: 4,
    g1Data: 40,
    g2Blocks: 5,
    g2Data: 41,
    alignment: [6, 26, 46, 66],
  },
];

export interface QrMatrix {
  size: number;
  version: number;
  modules: boolean[][];
}

function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i -= 1) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function buildRsDivisor(degree: number): number[] {
  const result: number[] = [];
  for (let i = 0; i < degree - 1; i += 1) {
    result.push(0);
  }
  result.push(1);
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < result.length; j += 1) {
      const cur = result[j] ?? 0;
      const next = j + 1 < result.length ? (result[j + 1] ?? 0) : 0;
      result[j] = gfMul(cur, root) ^ next;
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

function computeRsRemainder(data: readonly number[], divisor: readonly number[]): number[] {
  const rem: number[] = [];
  for (let i = 0; i < divisor.length; i += 1) {
    rem.push(0);
  }
  for (let i = 0; i < data.length; i += 1) {
    const b = data[i] ?? 0;
    const head = rem[0] ?? 0;
    const factor = b ^ head;
    for (let j = 0; j < rem.length - 1; j += 1) {
      rem[j] = rem[j + 1] ?? 0;
    }
    rem[rem.length - 1] = 0;
    for (let j = 0; j < divisor.length; j += 1) {
      const cur = rem[j] ?? 0;
      const coef = divisor[j] ?? 0;
      rem[j] = cur ^ gfMul(coef, factor);
    }
  }
  return rem;
}

function selectVersion(byteLength: number): VersionSpec {
  for (let i = 0; i < VERSION_SPECS.length; i += 1) {
    const spec = VERSION_SPECS[i];
    if (!spec) continue;
    const countBits = spec.version >= 10 ? 16 : 8;
    const dataCodewords = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
    const totalBits = dataCodewords * 8;
    const neededBits = 4 + countBits + byteLength * 8;
    if (neededBits <= totalBits) {
      return spec;
    }
  }
  throw new Error("qr_payload_too_large: Payload exceeds QR Version 14 Level M capacity.");
}

function appendBits(bits: number[], val: number, len: number): void {
  for (let i = len - 1; i >= 0; i -= 1) {
    bits.push((val >>> i) & 1);
  }
}

function encodeDataCodewords(bytes: readonly number[], spec: VersionSpec): number[] {
  const dataCapacity = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
  const capacityBits = dataCapacity * 8;
  const countBits = spec.version >= 10 ? 16 : 8;
  const bits: number[] = [];

  appendBits(bits, 0b0100, 4); // Byte mode
  appendBits(bits, bytes.length, countBits);
  for (let i = 0; i < bytes.length; i += 1) {
    appendBits(bits, bytes[i] ?? 0, 8);
  }

  // Terminator (up to 4 zero bits)
  const remaining = capacityBits - bits.length;
  const terminator = remaining < 4 ? remaining : 4;
  appendBits(bits, 0, terminator);

  // Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let cw = 0;
    for (let j = 0; j < 8; j += 1) {
      cw = (cw << 1) | (bits[i + j] ?? 0);
    }
    codewords.push(cw);
  }

  let padToggle = 0;
  while (codewords.length < dataCapacity) {
    codewords.push(padToggle === 0 ? 0xec : 0x11);
    padToggle = 1 - padToggle;
  }

  return codewords;
}

function addEccAndInterleave(data: readonly number[], spec: VersionSpec): number[] {
  const divisor = buildRsDivisor(spec.ecPerBlock);
  const dataBlocks: number[][] = [];
  const eccBlocks: number[][] = [];
  let offset = 0;

  for (let i = 0; i < spec.g1Blocks; i += 1) {
    const block: number[] = [];
    for (let j = 0; j < spec.g1Data; j += 1) {
      block.push(data[offset + j] ?? 0);
    }
    offset += spec.g1Data;
    dataBlocks.push(block);
    eccBlocks.push(computeRsRemainder(block, divisor));
  }

  for (let i = 0; i < spec.g2Blocks; i += 1) {
    const block: number[] = [];
    for (let j = 0; j < spec.g2Data; j += 1) {
      block.push(data[offset + j] ?? 0);
    }
    offset += spec.g2Data;
    dataBlocks.push(block);
    eccBlocks.push(computeRsRemainder(block, divisor));
  }

  const out: number[] = [];
  const maxDataLen = spec.g2Blocks > 0 ? spec.g2Data : spec.g1Data;
  for (let i = 0; i < maxDataLen; i += 1) {
    for (let b = 0; b < dataBlocks.length; b += 1) {
      const blk = dataBlocks[b];
      if (blk && i < blk.length) {
        out.push(blk[i] ?? 0);
      }
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (let b = 0; b < eccBlocks.length; b += 1) {
      const blk = eccBlocks[b];
      if (blk && i < blk.length) {
        out.push(blk[i] ?? 0);
      }
    }
  }

  return out;
}

function makeGrid(size: number, initial: boolean): boolean[][] {
  const grid: boolean[][] = [];
  for (let y = 0; y < size; y += 1) {
    const row: boolean[] = [];
    for (let x = 0; x < size; x += 1) {
      row.push(initial);
    }
    grid.push(row);
  }
  return grid;
}

function setModule(
  modules: boolean[][],
  isFunction: boolean[][],
  x: number,
  y: number,
  dark: boolean,
): void {
  const size = modules.length;
  if (x < 0 || y < 0 || x >= size || y >= size) return;
  const row = modules[y];
  const fRow = isFunction[y];
  if (!row || !fRow) return;
  row[x] = dark;
  fRow[x] = true;
}

function drawFinderPattern(
  modules: boolean[][],
  isFunction: boolean[][],
  cx: number,
  cy: number,
): void {
  for (let dy = -4; dy <= 4; dy += 1) {
    for (let dx = -4; dx <= 4; dx += 1) {
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      const dark = dist !== 2 && dist !== 4;
      setModule(modules, isFunction, cx + dx, cy + dy, dark);
    }
  }
}

function drawAlignmentPattern(
  modules: boolean[][],
  isFunction: boolean[][],
  cx: number,
  cy: number,
): void {
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      setModule(modules, isFunction, cx + dx, cy + dy, dist !== 1);
    }
  }
}

function drawFormatBits(modules: boolean[][], isFunction: boolean[][], mask: number): void {
  // Error Correction Level M format indicator bits = 00
  const data = (0b00 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i += 1) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  const bits = ((data << 10) | rem) ^ 0x5412;
  const size = modules.length;

  const getBit = (idx: number): boolean => ((bits >>> idx) & 1) !== 0;

  // First copy
  for (let i = 0; i <= 5; i += 1) setModule(modules, isFunction, 8, i, getBit(i));
  setModule(modules, isFunction, 8, 7, getBit(6));
  setModule(modules, isFunction, 8, 8, getBit(7));
  setModule(modules, isFunction, 7, 8, getBit(8));
  for (let i = 9; i < 15; i += 1) setModule(modules, isFunction, 14 - i, 8, getBit(i));

  // Second copy
  for (let i = 0; i < 8; i += 1) setModule(modules, isFunction, size - 1 - i, 8, getBit(i));
  for (let i = 8; i < 15; i += 1) setModule(modules, isFunction, 8, size - 15 + i, getBit(i));
  setModule(modules, isFunction, 8, size - 8, true); // Dark module
}

function drawVersionBits(modules: boolean[][], isFunction: boolean[][], version: number): void {
  if (version < 7) return;
  let rem = version;
  for (let i = 0; i < 12; i += 1) {
    rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  }
  const bits = (version << 12) | rem;
  const size = modules.length;
  for (let i = 0; i < 18; i += 1) {
    const dark = ((bits >>> i) & 1) !== 0;
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    setModule(modules, isFunction, a, b, dark);
    setModule(modules, isFunction, b, a, dark);
  }
}

function placeFunctionPatterns(
  modules: boolean[][],
  isFunction: boolean[][],
  spec: VersionSpec,
): void {
  const size = modules.length;
  // Timing patterns
  for (let i = 0; i < size; i += 1) {
    setModule(modules, isFunction, 6, i, i % 2 === 0);
    setModule(modules, isFunction, i, 6, i % 2 === 0);
  }

  // Finder patterns + separators
  drawFinderPattern(modules, isFunction, 3, 3);
  drawFinderPattern(modules, isFunction, size - 4, 3);
  drawFinderPattern(modules, isFunction, 3, size - 4);

  // Alignment patterns
  const align = spec.alignment;
  for (let i = 0; i < align.length; i += 1) {
    for (let j = 0; j < align.length; j += 1) {
      const skipTopLeft = i === 0 && j === 0;
      const skipTopRight = i === 0 && j === align.length - 1;
      const skipBottomLeft = i === align.length - 1 && j === 0;
      if (!skipTopLeft && !skipTopRight && !skipBottomLeft) {
        drawAlignmentPattern(modules, isFunction, align[j] ?? 0, align[i] ?? 0);
      }
    }
  }

  // Reserve format & version info modules
  drawFormatBits(modules, isFunction, 0);
  drawVersionBits(modules, isFunction, spec.version);
}

function drawCodewords(
  modules: boolean[][],
  isFunction: boolean[][],
  allCodewords: readonly number[],
): void {
  const size = modules.length;
  let bitIdx = 0;
  const totalBits = allCodewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    const colRight = right === 6 ? 5 : right;
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = colRight - j;
        const upward = ((colRight + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        const fRow = isFunction[y];
        const mRow = modules[y];
        if (!fRow || !mRow || fRow[x]) {
          continue;
        }
        let dark = false;
        if (bitIdx < totalBits) {
          const cw = allCodewords[bitIdx >>> 3] ?? 0;
          dark = ((cw >>> (7 - (bitIdx & 7))) & 1) !== 0;
          bitIdx += 1;
        }
        mRow[x] = dark;
      }
    }
    if (right === 6) {
      right = 5;
    }
  }
}

function maskInvert(mask: number, x: number, y: number): boolean {
  if (mask === 0) return (x + y) % 2 === 0;
  if (mask === 1) return y % 2 === 0;
  if (mask === 2) return x % 3 === 0;
  if (mask === 3) return (x + y) % 3 === 0;
  if (mask === 4) return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
  if (mask === 5) return ((x * y) % 2) + ((x * y) % 3) === 0;
  if (mask === 6) return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
  return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
}

function applyMask(modules: boolean[][], isFunction: boolean[][], mask: number): void {
  const size = modules.length;
  for (let y = 0; y < size; y += 1) {
    const row = modules[y];
    const fRow = isFunction[y];
    if (!row || !fRow) continue;
    for (let x = 0; x < size; x += 1) {
      if (!fRow[x] && maskInvert(mask, x, y)) {
        row[x] = !(row[x] ?? false);
      }
    }
  }
}

function computePenalty(modules: boolean[][]): number {
  const size = modules.length;
  let score = 0;

  // Rule 1: adjacent same-color runs in rows and columns
  for (let y = 0; y < size; y += 1) {
    const row = modules[y];
    if (!row) continue;
    let runColor = row[0] ?? false;
    let runLen = 1;
    for (let x = 1; x < size; x += 1) {
      const c = row[x] ?? false;
      if (c === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = c;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let x = 0; x < size; x += 1) {
    const firstRow = modules[0];
    let runColor = firstRow ? (firstRow[x] ?? false) : false;
    let runLen = 1;
    for (let y = 1; y < size; y += 1) {
      const r = modules[y];
      const c = r ? (r[x] ?? false) : false;
      if (c === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = c;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let y = 0; y < size - 1; y += 1) {
    const r0 = modules[y];
    const r1 = modules[y + 1];
    if (!r0 || !r1) continue;
    for (let x = 0; x < size - 1; x += 1) {
      const c = r0[x] ?? false;
      if (c === (r0[x + 1] ?? false) && c === (r1[x] ?? false) && c === (r1[x + 1] ?? false)) {
        score += 3;
      }
    }
  }

  // Rule 4: dark/light balance
  let darkCount = 0;
  for (let y = 0; y < size; y += 1) {
    const row = modules[y];
    if (!row) continue;
    for (let x = 0; x < size; x += 1) {
      if (row[x]) darkCount += 1;
    }
  }
  const total = size * size;
  const k = Math.floor(Math.abs(darkCount * 20 - total * 10) / total);
  score += k * 10;
  return score;
}

export function encodeQrMatrix(text: string): QrMatrix {
  const buf = Buffer.from(text, "utf8");
  const hex = buf.toString("hex") as string;
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    bytes.push(Number.parseInt(hex.slice(i, i + 2), 16));
  }
  const spec = selectVersion(bytes.length);
  const dataCodewords = encodeDataCodewords(bytes, spec);
  const allCodewords = addEccAndInterleave(dataCodewords, spec);
  const size = spec.version * 4 + 17;

  const modules = makeGrid(size, false);
  const isFunction = makeGrid(size, false);
  placeFunctionPatterns(modules, isFunction, spec);
  drawCodewords(modules, isFunction, allCodewords);

  let bestMask = 0;
  let bestScore = Number.MAX_SAFE_INTEGER;
  for (let m = 0; m < 8; m += 1) {
    applyMask(modules, isFunction, m);
    drawFormatBits(modules, isFunction, m);
    const s = computePenalty(modules);
    if (s < bestScore) {
      bestScore = s;
      bestMask = m;
    }
    applyMask(modules, isFunction, m);
  }

  applyMask(modules, isFunction, bestMask);
  drawFormatBits(modules, isFunction, bestMask);

  return { size, version: spec.version, modules };
}

export function renderQrSvg(
  text: string,
  options?: { sizePx?: number; quietZone?: number },
): string {
  const sizePx = options && options.sizePx !== undefined ? options.sizePx : 280;
  const quietZone = options && options.quietZone !== undefined ? options.quietZone : 4;
  const matrix = encodeQrMatrix(text);
  const viewSize = matrix.size + quietZone * 2;
  const parts: string[] = [];

  for (let y = 0; y < matrix.size; y += 1) {
    const row = matrix.modules[y];
    if (!row) continue;
    for (let x = 0; x < matrix.size; x += 1) {
      if (row[x]) {
        parts.push(`M${x + quietZone},${y + quietZone}h1v1h-1z`);
      }
    }
  }

  const d = parts.join("");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges">`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
    `<path d="${d}" fill="#000000"/>`,
    `</svg>`,
  ].join("");
}

export function renderQrDataUri(text: string, sizePx: number = 280): string {
  const svg = renderQrSvg(text, { sizePx, quietZone: 4 });
  const encoded = Buffer.from(svg, "utf8").toString("base64") as string;
  return `data:image/svg+xml;base64,${encoded}`;
}

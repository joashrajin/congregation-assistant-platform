export const DEFAULT_MOBILE_BATCH_SIZE = 25;

export interface MobileBatchRange {
  start: number;
  end: number;
}

/**
 * Normalizes a requested batch size to a positive integer, defaulting to
 * `DEFAULT_MOBILE_BATCH_SIZE` (25).
 */
export function normalizeMobileBatchSize(batchSize?: number): number {
  if (typeof batchSize !== "number") {
    return DEFAULT_MOBILE_BATCH_SIZE;
  }
  if (!Number.isInteger(batchSize) || batchSize <= 0) {
    return DEFAULT_MOBILE_BATCH_SIZE;
  }
  return batchSize;
}

/**
 * Splits `totalCount` items into sequential `[start, end)` ranges of at most
 * `batchSize` (default 25) so callers can run direct typed `Promise.all`
 * write waves without generic higher-order DB callbacks.
 */
export function buildMobileBatchRanges(
  totalCount: number,
  batchSize?: number,
): MobileBatchRange[] {
  const effectiveSize = normalizeMobileBatchSize(batchSize);
  const ranges: MobileBatchRange[] = [];
  if (totalCount <= 0) {
    return ranges;
  }
  for (let start = 0; start < totalCount; start += effectiveSize) {
    const end = Math.min(start + effectiveSize, totalCount);
    ranges.push({ start, end });
  }
  return ranges;
}

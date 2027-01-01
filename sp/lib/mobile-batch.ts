export const DEFAULT_MOBILE_BATCH_SIZE = 25;

/**
 * Executes async work over `items` in sequential chunks of at most `batchSize`
 * concurrent operations via `Promise.all`.
 */
export async function runInBoundedBatches<T>(
  items: readonly T[],
  worker: (item: T) => Promise<unknown>,
  batchSize: number = DEFAULT_MOBILE_BATCH_SIZE,
): Promise<void> {
  const effectiveSize =
    Number.isInteger(batchSize) && batchSize > 0 ? batchSize : DEFAULT_MOBILE_BATCH_SIZE;

  for (let start = 0; start < items.length; start += effectiveSize) {
    const end = Math.min(start + effectiveSize, items.length);
    const chunk: Promise<unknown>[] = [];
    for (let i = start; i < end; i += 1) {
      const item = items[i];
      if (item !== undefined) {
        chunk.push(worker(item));
      }
    }
    if (chunk.length > 0) {
      await Promise.all(chunk);
    }
  }
}

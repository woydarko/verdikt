/**
 * Standard single-elimination bracket seeding order: for a bracket of size
 * n (a power of two), returns the sequence of 1-indexed seed numbers in
 * the physical slot order they should occupy, so that seed 1 and seed 2
 * (the two "best" seeds) can only meet in the final, seeds 1-4 can't meet
 * before the semifinal, etc.
 *
 * seedOrder(2) = [1, 2]
 * seedOrder(2n) is built from seedOrder(n) by replacing each seed s with
 * the pair (s, 2n + 1 - s), preserving order — e.g. seedOrder(4) = [1, 4, 2, 3].
 */
export function seedOrder(bracketSize: number): number[] {
  if (bracketSize < 2 || (bracketSize & (bracketSize - 1)) !== 0) {
    throw new Error(`bracketSize must be a power of two >= 2, got ${bracketSize}`);
  }
  let order = [1, 2];
  let size = 2;
  while (size < bracketSize) {
    const nextSize = size * 2;
    order = order.flatMap((s) => [s, nextSize + 1 - s]);
    size = nextSize;
  }
  return order;
}

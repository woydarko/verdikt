import type Redis from "ioredis";

const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;

/**
 * PRD 4.4: "State-changing on-chain actions accept an idempotency key to
 * prevent double submission on retries." A retried HTTP request could build
 * and submit a *second*, independently-valid transaction (new sequence
 * number) that also succeeds — Stellar's own replay protection only
 * prevents re-submitting the identical signed tx twice, not this. Caches
 * the first successful result under (scope, key) and replays it on repeat
 * calls instead of re-executing.
 */
export async function withIdempotency<T>(
  redis: Redis,
  scope: string,
  idempotencyKey: string,
  fn: () => Promise<T>,
): Promise<T> {
  const cacheKey = `idempotency:${scope}:${idempotencyKey}`;
  const cached = await redis.get(cacheKey);
  if (cached) {
    return JSON.parse(cached) as T;
  }

  const result = await fn();
  await redis.set(cacheKey, JSON.stringify(result), "EX", IDEMPOTENCY_TTL_SECONDS);
  return result;
}

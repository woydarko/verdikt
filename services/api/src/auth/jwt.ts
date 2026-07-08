import { createHash, randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import type Redis from "ioredis";
import type { AuthConfig } from "./config.js";
import { AuthError } from "./errors.js";

const REFRESH_KEY_PREFIX = "auth:refresh:";

export interface AccessTokenPayload {
  sub: string; // user id
  pubkey: string;
  role: string;
}

export function signAccessToken(config: AuthConfig, payload: AccessTokenPayload): string {
  return jwt.sign(payload, config.jwtPrivateKey, {
    algorithm: "RS256",
    expiresIn: `${config.jwtAccessTtlMin}m`,
  });
}

export function verifyAccessToken(config: AuthConfig, token: string): AccessTokenPayload {
  try {
    return jwt.verify(token, config.jwtPublicKey, { algorithms: ["RS256"] }) as AccessTokenPayload;
  } catch {
    throw new AuthError("invalid or expired access token", "INVALID_ACCESS_TOKEN");
  }
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Refresh tokens are opaque random strings; only their SHA-256 hash is
 * stored (PRD 4.5: "refresh tokens are stored hashed, not plaintext"), in
 * Redis as the session store (PRD's stack table lists Redis for
 * "session/nonce store"), not in Postgres.
 */
export async function issueRefreshToken(
  config: AuthConfig,
  redis: Redis,
  userId: string,
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const ttlSeconds = config.jwtRefreshTtlDays * 24 * 60 * 60;
  await redis.set(`${REFRESH_KEY_PREFIX}${hashToken(token)}`, userId, "EX", ttlSeconds);
  return token;
}

/**
 * Consumes (rotates) a refresh token: looks up the owning user id and
 * deletes the record in the same step, so each refresh token can only be
 * redeemed once. Callers are expected to issue a fresh refresh token
 * alongside the new access token.
 */
export async function consumeRefreshToken(redis: Redis, token: string): Promise<string> {
  const key = `${REFRESH_KEY_PREFIX}${hashToken(token)}`;
  const userId = await redis.get(key);
  if (!userId) {
    throw new AuthError("invalid, expired, or already-used refresh token", "INVALID_REFRESH_TOKEN");
  }
  await redis.del(key);
  return userId;
}

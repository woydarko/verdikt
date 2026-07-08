import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { AuthConfig } from "./config.js";
import { AuthError } from "./errors.js";
import { signAccessToken, verifyAccessToken } from "./jwt.js";

function mkKeypair() {
  return generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

function mkConfig(overrides: Partial<AuthConfig> = {}): AuthConfig {
  const { publicKey, privateKey } = mkKeypair();
  return {
    jwtPrivateKey: privateKey,
    jwtPublicKey: publicKey,
    jwtAccessTtlMin: 15,
    jwtRefreshTtlDays: 30,
    redisUrl: "redis://unused",
    serverKeypair: undefined as never,
    homeDomain: "localhost",
    webAuthDomain: "localhost",
    challengeTtlSeconds: 300,
    networkPassphrase: "Test SDF Network ; September 2015",
    ...overrides,
  };
}

describe("signAccessToken / verifyAccessToken", () => {
  it("round-trips a token signed and verified with the same RS256 keypair", () => {
    const config = mkConfig();
    const token = signAccessToken(config, { sub: "user-1", pubkey: "GA...", role: "organizer" });

    const decoded = verifyAccessToken(config, token);
    expect(decoded.sub).toBe("user-1");
    expect(decoded.pubkey).toBe("GA...");
    expect(decoded.role).toBe("organizer");
  });

  it("rejects a token signed with a different private key (forged token defense)", () => {
    const legit = mkConfig();
    const attacker = mkConfig();
    const forgedToken = signAccessToken(attacker, { sub: "user-1", pubkey: "GA...", role: "admin" });

    expect(() => verifyAccessToken(legit, forgedToken)).toThrow(AuthError);
  });

  it("rejects an expired token", () => {
    const config = mkConfig({ jwtAccessTtlMin: -1 });
    const token = signAccessToken(config, { sub: "user-1", pubkey: "GA...", role: "user" });

    expect(() => verifyAccessToken(config, token)).toThrow(AuthError);
  });

  it("rejects a garbage token string", () => {
    const config = mkConfig();
    expect(() => verifyAccessToken(config, "not-a-jwt")).toThrow(AuthError);
  });
});

import { Keypair, TransactionBuilder, Transaction } from "@stellar/stellar-sdk";
import { PrismaClient } from "@prisma/client";
import Redis from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadAuthConfig } from "./config.js";

/**
 * Real end-to-end test for VK-5: no mocked Redis, Postgres, or JWT signing.
 * A random Keypair stands in for a wallet (Freighter/LOBSTR/Albedo) — the
 * signature it produces over the SEP-10 challenge is a genuine Ed25519
 * signature verified by the real WebAuth.verifyChallengeTxSigners code
 * path, not a stub. Requires local Postgres + Redis (docker compose up).
 *
 * Run with: pnpm test:integration
 */
describe("auth flow (real Redis + real Postgres)", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let redis: Redis;
  let prisma: PrismaClient;
  const wallet = Keypair.random();

  beforeAll(async () => {
    const config = loadAuthConfig();
    redis = new Redis(config.redisUrl);
    prisma = new PrismaClient();
    app = await buildApp({ redis, prisma });
    await app.ready();
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { stellarPublicKey: wallet.publicKey() } });
    await app.close();
    redis.disconnect();
  });

  it("issues a challenge, verifies a real wallet signature, and issues JWTs", async () => {
    const challengeRes = await app.inject({
      method: "GET",
      url: `/api/v1/auth/challenge?pubkey=${wallet.publicKey()}`,
    });
    expect(challengeRes.statusCode).toBe(200);
    const { data: challengeData } = challengeRes.json();
    expect(typeof challengeData.transaction).toBe("string");

    const tx = TransactionBuilder.fromXDR(
      challengeData.transaction,
      challengeData.networkPassphrase,
    ) as Transaction;
    tx.sign(wallet);
    const signedXDR = tx.toXDR();

    const verifyRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/verify",
      payload: { pubkey: wallet.publicKey(), signedXDR },
    });
    expect(verifyRes.statusCode).toBe(200);
    const { data } = verifyRes.json();
    expect(typeof data.accessToken).toBe("string");
    expect(typeof data.refreshToken).toBe("string");
    expect(data.user.pubkey).toBe(wallet.publicKey());
    expect(data.user.role).toBe("user");

    const dbUser = await prisma.user.findUnique({ where: { stellarPublicKey: wallet.publicKey() } });
    expect(dbUser).not.toBeNull();

    // refresh: exchange the refresh token for a new pair, and confirm the
    // old refresh token is now dead (single-use / rotation)
    const refreshRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: { refreshToken: data.refreshToken },
    });
    expect(refreshRes.statusCode).toBe(200);
    const refreshed = refreshRes.json().data;
    expect(typeof refreshed.accessToken).toBe("string");
    expect(refreshed.refreshToken).not.toBe(data.refreshToken);

    const reuseRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      payload: { refreshToken: data.refreshToken },
    });
    expect(reuseRes.statusCode).toBe(401);
  });

  it("rejects replaying the same signed challenge twice (single-use nonce)", async () => {
    const challengeRes = await app.inject({
      method: "GET",
      url: `/api/v1/auth/challenge?pubkey=${wallet.publicKey()}`,
    });
    const { data: challengeData } = challengeRes.json();

    const tx = TransactionBuilder.fromXDR(
      challengeData.transaction,
      challengeData.networkPassphrase,
    ) as Transaction;
    tx.sign(wallet);
    const signedXDR = tx.toXDR();

    const first = await app.inject({
      method: "POST",
      url: "/api/v1/auth/verify",
      payload: { pubkey: wallet.publicKey(), signedXDR },
    });
    expect(first.statusCode).toBe(200);

    const replay = await app.inject({
      method: "POST",
      url: "/api/v1/auth/verify",
      payload: { pubkey: wallet.publicKey(), signedXDR },
    });
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.code).toBe("CHALLENGE_NOT_FOUND");
  });

  it("rejects a challenge signed by the wrong keypair", async () => {
    const impostor = Keypair.random();
    const challengeRes = await app.inject({
      method: "GET",
      url: `/api/v1/auth/challenge?pubkey=${wallet.publicKey()}`,
    });
    const { data: challengeData } = challengeRes.json();

    const tx = TransactionBuilder.fromXDR(
      challengeData.transaction,
      challengeData.networkPassphrase,
    ) as Transaction;
    tx.sign(impostor); // wrong signer for the requested pubkey

    const verifyRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/verify",
      payload: { pubkey: wallet.publicKey(), signedXDR: tx.toXDR() },
    });
    expect(verifyRes.statusCode).toBe(401);
  });
});

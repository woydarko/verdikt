import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Keypair, TransactionBuilder, Transaction } from "@stellar/stellar-sdk";
import { PrismaClient } from "@prisma/client";
import Redis from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadAuthConfig } from "../auth/config.js";
import { signAccessToken } from "../auth/jwt.js";
import { createSorobanServer, loadStellarConfig } from "../stellar/config.js";
import { readEscrowState, readPot } from "../stellar/escrowContract.js";

/**
 * Real end-to-end test for VK-12: no mocked Stellar RPC, Postgres, or
 * Redis. Exercises the full organizer-funded create -> init -> fund ->
 * confirm flow via app.inject(), asserting real on-chain state (not just
 * response shapes) after each step — same standard as VK-11's
 * escrowContract.integration.test.ts.
 *
 * Requires: `stellar` CLI on PATH with the `vk-organizer` identity already
 * created + funded (see CONTRIBUTING.md), and STELLAR_BACKEND_SECRET /
 * PLATFORM_FEE_RECIPIENT set to funded Testnet accounts (see services/api/.env).
 *
 * Run with: pnpm test:integration
 */
function getSecret(alias: string): string {
  return execFileSync("stellar", ["keys", "secret", alias], { encoding: "utf-8" }).trim();
}

describe("tournaments API (live Testnet + real Postgres + real Redis)", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let prisma: PrismaClient;
  let redis: Redis;
  let organizerKp: Keypair;
  let userId: string;
  let accessToken: string;
  let tournamentId: string;
  let escrowContractId: string;
  // Every tournament row created by any test in this file — cleaned up in
  // afterAll regardless of which individual test created it, so a failing
  // assertion mid-test never leaves an orphaned row (and, transitively, a
  // blocked user-row cleanup via the organizer_id FK) behind.
  const createdTournamentIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient();
    const authConfig = loadAuthConfig();
    redis = new Redis(authConfig.redisUrl);
    app = await buildApp({ prisma, redis });
    await app.ready();

    organizerKp = Keypair.fromSecret(getSecret("vk-organizer"));
    const user = await prisma.user.upsert({
      where: { stellarPublicKey: organizerKp.publicKey() },
      update: {},
      create: { stellarPublicKey: organizerKp.publicKey(), role: "user" },
    });
    userId = user.id;
    accessToken = signAccessToken(authConfig, { sub: user.id, pubkey: user.stellarPublicKey, role: user.role });
  }, 30_000);

  afterAll(async () => {
    if (createdTournamentIds.length > 0) {
      await prisma.tournament.deleteMany({ where: { id: { in: createdTournamentIds } } });
    }
    await prisma.user.deleteMany({ where: { id: userId } });
    await app.close();
    redis.disconnect();
  });

  it("creates an organizer-funded tournament, deploys + inits a real escrow instance", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tournaments",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: {
        title: "VK-12 integration test cup",
        game: "test-game",
        maxParticipants: 8,
        prizeModel: "organizer_funded",
        asset: "XLM",
        prizeSplits: [70, 20, 10],
        startTime: new Date(Date.now() + 3600_000).toISOString(),
        committedAmount: "50",
      },
    });

    expect(res.statusCode).toBe(201);
    const { data } = res.json();
    tournamentId = data.tournament.id;
    escrowContractId = data.tournament.escrowContractId;
    createdTournamentIds.push(tournamentId);

    expect(escrowContractId).toMatch(/^C[A-Z0-9]{55}$/);
    expect(data.tournament.status).toBe("open");
    expect(data.funding).not.toBeNull();
    expect(data.funding.summary.amount).toBe("50");
    expect(typeof data.funding.unsignedXDR).toBe("string");

    const stellarConfig = loadStellarConfig();
    const server = createSorobanServer(stellarConfig);
    const state = await readEscrowState(stellarConfig, server, {
      contractId: escrowContractId,
      readerPublicKey: organizerKp.publicKey(),
    });
    expect(state).toBe("Funding");
    const pot = await readPot(stellarConfig, server, {
      contractId: escrowContractId,
      readerPublicKey: organizerKp.publicKey(),
    });
    expect(pot).toBe(0n);
  }, 30_000);

  it("silently strips a smuggled platformFeeBps/feeRecipient from the request body rather than acting on it", async () => {
    // Real finding while writing this test: Fastify's default AJV options
    // set removeAdditional: true, so additionalProperties: false doesn't
    // reject a request carrying unknown fields (a 400, which is what this
    // test originally — wrongly — asserted) — it silently deletes them
    // before the handler ever sees req.body. That's actually a stronger
    // guarantee for this specific concern (the fields never exist to be
    // acted on, vs. failing loud), but it does mean the request below
    // succeeds normally rather than being rejected. The direct proof that
    // buildInitTx() itself always receives the server's own
    // platformConfig — independent of anything in the request, stripped or
    // not — lives in service.test.ts's mocked unit test.
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tournaments",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: {
        title: "VK-12 fee-smuggle attempt (expected to succeed, values ignored)",
        game: "test-game",
        maxParticipants: 4,
        prizeModel: "organizer_funded",
        asset: "XLM",
        prizeSplits: [100],
        startTime: new Date(Date.now() + 3600_000).toISOString(),
        committedAmount: "10",
        platformFeeBps: 0,
        feeRecipient: "GATTACKER00000000000000000000000000000000000000000000000",
      },
    });
    expect(res.statusCode).toBe(201);
    const { data } = res.json();
    createdTournamentIds.push(data.tournament.id);
    expect(data.tournament).not.toHaveProperty("platformFeeBps");
    expect(data.tournament).not.toHaveProperty("feeRecipient");
  }, 30_000);

  it("funds the real escrow via /fund/confirm, with a genuine on-chain balance change", async () => {
    const stellarConfig = loadStellarConfig();
    const server = createSorobanServer(stellarConfig);

    const challengeRes = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournamentId}/fund/confirm`,
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { signedXDR: "placeholder", idempotencyKey: randomUUID() },
    });
    // building the real fund tx requires the unsignedXDR from creation;
    // re-derive and sign it exactly as a real wallet client would.
    expect(challengeRes.statusCode).toBe(400); // "placeholder" isn't valid XDR

    const createRes = await app.inject({
      method: "GET",
      url: `/api/v1/tournaments/${tournamentId}`,
    });
    const tournament = createRes.json().data;
    expect(tournament.escrowContractId).toBe(escrowContractId);

    const { buildFundTx } = await import("../stellar/escrowContract.js");
    const fundXdr = await buildFundTx(stellarConfig, server, {
      contractId: escrowContractId,
      fromPublicKey: organizerKp.publicKey(),
      amount: 50_0000000n,
    });
    const tx = TransactionBuilder.fromXDR(fundXdr, stellarConfig.networkPassphrase) as Transaction;
    tx.sign(organizerKp);

    const idempotencyKey = randomUUID();
    const confirmRes = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournamentId}/fund/confirm`,
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { signedXDR: tx.toXDR(), idempotencyKey },
    });
    expect(confirmRes.statusCode).toBe(200);
    expect(confirmRes.json().data.status).toBe("SUCCESS");

    const pot = await readPot(stellarConfig, server, {
      contractId: escrowContractId,
      readerPublicKey: organizerKp.publicKey(),
    });
    expect(pot).toBe(50_0000000n);

    // idempotent replay: the exact same idempotencyKey must not attempt to
    // resubmit the already-consumed signed tx (which would fail on-chain —
    // a spent sequence number) and instead returns the cached result.
    const replayRes = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournamentId}/fund/confirm`,
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { signedXDR: tx.toXDR(), idempotencyKey },
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.json().data.txHash).toBe(confirmRes.json().data.txHash);
  }, 30_000);

  it("lists and fetches the tournament through the public read endpoints", async () => {
    const listRes = await app.inject({ method: "GET", url: "/api/v1/tournaments?status=open&pageSize=5" });
    expect(listRes.statusCode).toBe(200);
    const listBody = listRes.json();
    expect(listBody.meta).toMatchObject({ page: 1, pageSize: 5 });
    expect(listBody.data.some((t: { id: string }) => t.id === tournamentId)).toBe(true);

    const detailRes = await app.inject({ method: "GET", url: `/api/v1/tournaments/${tournamentId}` });
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.json().data.escrowContractId).toBe(escrowContractId);
  });

  it("rejects fund/confirm from someone who isn't the tournament's organizer", async () => {
    const authConfig = loadAuthConfig();
    const impostorToken = signAccessToken(authConfig, {
      sub: randomUUID(),
      pubkey: Keypair.random().publicKey(),
      role: "user",
    });

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournamentId}/fund/confirm`,
      headers: { authorization: `Bearer ${impostorToken}` },
      payload: { signedXDR: "irrelevant", idempotencyKey: randomUUID() },
    });
    expect(res.statusCode).toBe(403);
  });
});

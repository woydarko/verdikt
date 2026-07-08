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
import { readPot } from "../stellar/escrowContract.js";

/**
 * Real end-to-end test for VK-13: no mocked Stellar RPC, Postgres, or Redis.
 * Covers both prize models against real Testnet contracts created through
 * VK-12's own create endpoint, matching the "verified for real" standard
 * used throughout this project.
 */
function getSecret(alias: string): string {
  return execFileSync("stellar", ["keys", "secret", alias], { encoding: "utf-8" }).trim();
}

async function makeUser(prisma: PrismaClient, authConfig: ReturnType<typeof loadAuthConfig>, pubkey: string) {
  const user = await prisma.user.upsert({
    where: { stellarPublicKey: pubkey },
    update: {},
    create: { stellarPublicKey: pubkey, role: "user" },
  });
  const accessToken = signAccessToken(authConfig, { sub: user.id, pubkey, role: user.role });
  return { id: user.id, accessToken };
}

describe("participants API (live Testnet + real Postgres + real Redis)", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let prisma: PrismaClient;
  let redis: Redis;
  let organizerKp: Keypair;
  let winnerKp: Keypair;
  let organizer: { id: string; accessToken: string };
  let winner: { id: string; accessToken: string };
  const createdTournamentIds: string[] = [];
  const createdUserIds = new Set<string>();

  beforeAll(async () => {
    prisma = new PrismaClient();
    const authConfig = loadAuthConfig();
    redis = new Redis(authConfig.redisUrl);
    app = await buildApp({ prisma, redis });
    await app.ready();

    organizerKp = Keypair.fromSecret(getSecret("vk-organizer"));
    winnerKp = Keypair.fromSecret(getSecret("vk-winner"));
    organizer = await makeUser(prisma, authConfig, organizerKp.publicKey());
    winner = await makeUser(prisma, authConfig, winnerKp.publicKey());
    createdUserIds.add(organizer.id).add(winner.id);
  }, 30_000);

  afterAll(async () => {
    if (createdTournamentIds.length > 0) {
      await prisma.tournament.deleteMany({ where: { id: { in: createdTournamentIds } } });
    }
    await prisma.user.deleteMany({ where: { id: { in: [...createdUserIds] } } });
    await app.close();
    redis.disconnect();
  });

  async function createTournament(body: Record<string, unknown>) {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tournaments",
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: {
        title: "VK-13 integration test",
        game: "test-game",
        asset: "XLM",
        startTime: new Date(Date.now() + 3600_000).toISOString(),
        ...body,
      },
    });
    expect(res.statusCode).toBe(201);
    const { data } = res.json();
    createdTournamentIds.push(data.tournament.id);
    return data.tournament as { id: string; escrowContractId: string };
  }

  it("organizer_funded: join registers the participant immediately, no on-chain step", async () => {
    const tournament = await createTournament({
      maxParticipants: 2,
      prizeModel: "organizer_funded",
      prizeSplits: [100],
      committedAmount: "10",
    });

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/join`,
      headers: { authorization: `Bearer ${winner.accessToken}` },
    });
    expect(res.statusCode).toBe(201);
    const { data } = res.json();
    expect(data.funding).toBeNull();
    expect(data.participant.userId).toBe(winner.id);

    const listRes = await app.inject({ method: "GET", url: `/api/v1/tournaments/${tournament.id}/participants` });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().data).toHaveLength(1);
    expect(listRes.json().data[0].pubkey).toBe(winnerKp.publicKey());

    // second join by the same user is rejected
    const dupRes = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/join`,
      headers: { authorization: `Bearer ${winner.accessToken}` },
    });
    expect(dupRes.statusCode).toBe(409);
  }, 30_000);

  it("organizer_funded: rejects joining once maxParticipants is reached", async () => {
    const tournament = await createTournament({
      maxParticipants: 2,
      prizeModel: "organizer_funded",
      prizeSplits: [100],
      committedAmount: "10",
    });
    const authConfig = loadAuthConfig();

    const first = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/join`,
      headers: { authorization: `Bearer ${winner.accessToken}` },
    });
    expect(first.statusCode).toBe(201);

    // fills the 2nd (and last) slot — no funding needed, organizer_funded
    // join is a pure DB action, so a fresh random Keypair works fine here.
    const fillerKp = Keypair.random();
    const filler = await makeUser(prisma, authConfig, fillerKp.publicKey());
    createdUserIds.add(filler.id);
    const fillRes = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/join`,
      headers: { authorization: `Bearer ${filler.accessToken}` },
    });
    expect(fillRes.statusCode).toBe(201);

    // a third, distinct user should now be rejected — capacity is full
    const strangerKp = Keypair.random();
    const stranger = await makeUser(prisma, authConfig, strangerKp.publicKey());
    createdUserIds.add(stranger.id);

    const second = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/join`,
      headers: { authorization: `Bearer ${stranger.accessToken}` },
    });
    expect(second.statusCode).toBe(409);
  }, 30_000);

  it("entry_fee: join returns an unsigned deposit_entry tx; confirm moves real funds and registers the participant", async () => {
    const tournament = await createTournament({
      maxParticipants: 4,
      prizeModel: "entry_fee",
      prizeSplits: [100],
      entryFeeAmount: "10",
      committedAmount: "40",
    });

    const joinRes = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/join`,
      headers: { authorization: `Bearer ${winner.accessToken}` },
    });
    expect(joinRes.statusCode).toBe(200);
    const joinData = joinRes.json().data;
    expect(joinData.participant).toBeNull();
    expect(joinData.funding.summary.amount).toBe("10");

    const stellarConfig = loadStellarConfig();
    const server = createSorobanServer(stellarConfig);
    const potBefore = await readPot(stellarConfig, server, {
      contractId: tournament.escrowContractId,
      readerPublicKey: winnerKp.publicKey(),
    });
    expect(potBefore).toBe(0n);

    const tx = TransactionBuilder.fromXDR(joinData.funding.unsignedXDR, stellarConfig.networkPassphrase) as Transaction;
    tx.sign(winnerKp);

    const idempotencyKey = randomUUID();
    const confirmRes = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/join/confirm`,
      headers: { authorization: `Bearer ${winner.accessToken}` },
      payload: { signedXDR: tx.toXDR(), idempotencyKey },
    });
    expect(confirmRes.statusCode).toBe(200);
    expect(confirmRes.json().data.status).toBe("SUCCESS");
    expect(confirmRes.json().data.participant.userId).toBe(winner.id);

    const potAfter = await readPot(stellarConfig, server, {
      contractId: tournament.escrowContractId,
      readerPublicKey: winnerKp.publicKey(),
    });
    expect(potAfter).toBe(10_0000000n);

    // replaying the same idempotency key doesn't attempt a second on-chain submission
    const replayRes = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/join/confirm`,
      headers: { authorization: `Bearer ${winner.accessToken}` },
      payload: { signedXDR: tx.toXDR(), idempotencyKey },
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.json().data.txHash).toBe(confirmRes.json().data.txHash);

    const listRes = await app.inject({ method: "GET", url: `/api/v1/tournaments/${tournament.id}/participants` });
    expect(listRes.json().data).toHaveLength(1);
  }, 45_000);

  it("/me/tournaments returns organized and joined tournaments correctly", async () => {
    const organized = await app.inject({
      method: "GET",
      url: "/api/v1/me/tournaments?role=organizer",
      headers: { authorization: `Bearer ${organizer.accessToken}` },
    });
    expect(organized.statusCode).toBe(200);
    expect(organized.json().data.length).toBeGreaterThanOrEqual(3);

    const joined = await app.inject({
      method: "GET",
      url: "/api/v1/me/tournaments?role=participant",
      headers: { authorization: `Bearer ${winner.accessToken}` },
    });
    expect(joined.statusCode).toBe(200);
    expect(joined.json().data.length).toBeGreaterThanOrEqual(2);
  });
});

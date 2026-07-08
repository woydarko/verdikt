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
import { readEscrowState } from "../stellar/escrowContract.js";

/**
 * Real end-to-end test for VK-14: no mocked Stellar RPC, Postgres, or
 * Redis. Builds a genuinely full organizer-funded tournament through the
 * real VK-12/VK-13 endpoints, closes registration for real, and checks the
 * escrow's actual on-chain state (Locked) plus the generated bracket
 * structure.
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

describe("brackets API (live Testnet + real Postgres + real Redis)", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let prisma: PrismaClient;
  let redis: Redis;
  let organizerKp: Keypair;
  let winnerKp: Keypair;
  let feeRecipientKp: Keypair;
  let organizer: { id: string; accessToken: string };
  let winner: { id: string; accessToken: string };
  let secondPlayer: { id: string; accessToken: string };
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
    feeRecipientKp = Keypair.fromSecret(getSecret("vk-fee-recipient"));
    organizer = await makeUser(prisma, authConfig, organizerKp.publicKey());
    winner = await makeUser(prisma, authConfig, winnerKp.publicKey());
    secondPlayer = await makeUser(prisma, authConfig, feeRecipientKp.publicKey());
    createdUserIds.add(organizer.id).add(winner.id).add(secondPlayer.id);
  }, 30_000);

  afterAll(async () => {
    if (createdTournamentIds.length > 0) {
      await prisma.tournament.deleteMany({ where: { id: { in: createdTournamentIds } } });
    }
    await prisma.user.deleteMany({ where: { id: { in: [...createdUserIds] } } });
    await app.close();
    redis.disconnect();
  });

  async function createTournament(maxParticipants: number, committedAmount: string) {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/tournaments",
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: {
        title: "VK-14 integration test",
        game: "test-game",
        asset: "XLM",
        startTime: new Date(Date.now() + 3600_000).toISOString(),
        maxParticipants,
        prizeModel: "organizer_funded",
        prizeSplits: [70, 30],
        committedAmount,
      },
    });
    expect(res.statusCode).toBe(201);
    const { data } = res.json();
    createdTournamentIds.push(data.tournament.id);
    return data as { tournament: { id: string; escrowContractId: string }; funding: { unsignedXDR: string } };
  }

  async function fundTournament(tournamentId: string, unsignedXDR: string, stellarConfig: ReturnType<typeof loadStellarConfig>) {
    const tx = TransactionBuilder.fromXDR(unsignedXDR, stellarConfig.networkPassphrase) as Transaction;
    tx.sign(organizerKp);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournamentId}/fund/confirm`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: { signedXDR: tx.toXDR(), idempotencyKey: randomUUID() },
    });
    expect(res.statusCode).toBe(200);
  }

  it("closes registration on a fully-filled tournament: locks the real escrow and generates a correct bracket", async () => {
    const stellarConfig = loadStellarConfig();
    const server = createSorobanServer(stellarConfig);
    const { tournament, funding } = await createTournament(2, "20");
    await fundTournament(tournament.id, funding.unsignedXDR, stellarConfig);

    const join1 = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/join`,
      headers: { authorization: `Bearer ${winner.accessToken}` },
    });
    expect(join1.statusCode).toBe(201);
    const join2 = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/join`,
      headers: { authorization: `Bearer ${secondPlayer.accessToken}` },
    });
    expect(join2.statusCode).toBe(201);

    const closeRes = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/close-registration`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
    });
    expect(closeRes.statusCode).toBe(200);
    const closeData = closeRes.json().data;
    expect(closeData.matchesCreated).toBe(1);
    expect(closeData.escrowState).toBe("Locked");

    const state = await readEscrowState(stellarConfig, server, {
      contractId: tournament.escrowContractId,
      readerPublicKey: organizerKp.publicKey(),
    });
    expect(state).toBe("Locked");

    const tournamentDetail = await app.inject({ method: "GET", url: `/api/v1/tournaments/${tournament.id}` });
    expect(tournamentDetail.json().data.status).toBe("in_progress");

    const bracketRes = await app.inject({ method: "GET", url: `/api/v1/tournaments/${tournament.id}/bracket` });
    expect(bracketRes.statusCode).toBe(200);
    const matches = bracketRes.json().data;
    expect(matches).toHaveLength(1);
    expect(matches[0].round).toBe(1);
    expect(matches[0].status).toBe("pending");
    expect(matches[0].nextMatchId).toBeNull();
    const pubkeys = [matches[0].participantA.pubkey, matches[0].participantB.pubkey].sort();
    expect(pubkeys).toEqual([winnerKp.publicKey(), feeRecipientKp.publicKey()].sort());
  }, 60_000);

  it("rejects closing registration before the bracket is fully filled", async () => {
    const stellarConfig = loadStellarConfig();
    const { tournament, funding } = await createTournament(4, "40");
    await fundTournament(tournament.id, funding.unsignedXDR, stellarConfig);

    const join1 = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/join`,
      headers: { authorization: `Bearer ${winner.accessToken}` },
    });
    expect(join1.statusCode).toBe(201);

    const closeRes = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/close-registration`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
    });
    expect(closeRes.statusCode).toBe(409);
  }, 30_000);

  it("rejects close-registration from someone who isn't the organizer", async () => {
    const stellarConfig = loadStellarConfig();
    const { tournament, funding } = await createTournament(2, "20");
    await fundTournament(tournament.id, funding.unsignedXDR, stellarConfig);

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/close-registration`,
      headers: { authorization: `Bearer ${winner.accessToken}` },
    });
    expect(res.statusCode).toBe(403);
  }, 30_000);
});

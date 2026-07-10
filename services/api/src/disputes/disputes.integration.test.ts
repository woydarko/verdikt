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
 * Real end-to-end test for VK-16: no mocked Stellar RPC, Postgres, or
 * Redis. Builds a real 4-player bracket, reports both semifinals, disputes
 * one, and checks the escrow's actual on-chain state (DisputeHold) — then
 * disputes the *second* semifinal too, proving the "already in
 * DisputeHold" skip path doesn't error out on a real contract.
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

describe("disputes API (live Testnet + real Postgres + real Redis)", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let prisma: PrismaClient;
  let redis: Redis;
  let organizer: { id: string; accessToken: string };
  const players: { id: string; accessToken: string }[] = [];
  const createdTournamentIds: string[] = [];
  const createdUserIds = new Set<string>();

  beforeAll(async () => {
    prisma = new PrismaClient();
    const authConfig = loadAuthConfig();
    redis = new Redis(authConfig.redisUrl);
    app = await buildApp({ prisma, redis });
    await app.ready();

    const organizerKp = Keypair.fromSecret(getSecret("vk-organizer"));
    organizer = await makeUser(prisma, authConfig, organizerKp.publicKey());
    createdUserIds.add(organizer.id);
    for (let i = 0; i < 4; i++) {
      const user = await makeUser(prisma, authConfig, Keypair.random().publicKey());
      createdUserIds.add(user.id);
      players.push(user);
    }
  }, 30_000);

  afterAll(async () => {
    if (createdTournamentIds.length > 0) {
      await prisma.tournament.deleteMany({ where: { id: { in: createdTournamentIds } } });
    }
    await prisma.user.deleteMany({ where: { id: { in: [...createdUserIds] } } });
    await app.close();
    redis.disconnect();
  });

  it("files a dispute, sets the real on-chain guard, and a second dispute doesn't error while already held", async () => {
    const stellarConfig = loadStellarConfig();
    const server = createSorobanServer(stellarConfig);

    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/tournaments",
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: {
        title: "VK-16 integration test",
        game: "test-game",
        asset: "XLM",
        startTime: new Date(Date.now() + 3600_000).toISOString(),
        maxParticipants: 4,
        prizeModel: "organizer_funded",
        prizeSplits: [70, 30],
        committedAmount: "40",
        disputeWindowSecs: 3600, // long enough that reports stay "reported", not confirmed, during this test
      },
    });
    expect(createRes.statusCode).toBe(201);
    const { tournament, funding } = createRes.json().data;
    createdTournamentIds.push(tournament.id);

    const organizerKp = Keypair.fromSecret(getSecret("vk-organizer"));
    const fundTx = TransactionBuilder.fromXDR(funding.unsignedXDR, stellarConfig.networkPassphrase) as Transaction;
    fundTx.sign(organizerKp);
    await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/fund/confirm`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: { signedXDR: fundTx.toXDR(), idempotencyKey: randomUUID() },
    });

    for (const player of players) {
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/join`,
        headers: { authorization: `Bearer ${player.accessToken}` },
      });
      expect(res.statusCode).toBe(201);
    }

    const closeRes = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/close-registration`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
    });
    expect(closeRes.statusCode).toBe(200);

    const bracketRes = await app.inject({ method: "GET", url: `/api/v1/tournaments/${tournament.id}/bracket` });
    const round1 = bracketRes.json().data.filter((m: { round: number }) => m.round === 1) as Array<{
      id: string;
      participantA: { id: string };
      participantB: { id: string };
    }>;
    expect(round1).toHaveLength(2);

    // report both semifinals so there's something to dispute
    for (const m of round1) {
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/matches/${m.id}/report`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
        payload: { winnerId: m.participantA.id, score: "2-0" },
      });
      expect(res.statusCode).toBe(200);
    }

    const disputerOfMatch1 = players.find((p) => p.id === round1[0]!.participantA.id) ?? players[0]!;
    const disputeRes = await app.inject({
      method: "POST",
      url: `/api/v1/matches/${round1[0]!.id}/dispute`,
      headers: { authorization: `Bearer ${disputerOfMatch1.accessToken}` },
      payload: { reason: "opponent used an emulator", evidenceUrls: ["https://example.com/proof1.png"] },
    });
    expect(disputeRes.statusCode).toBe(201);
    const dispute1 = disputeRes.json().data;
    expect(dispute1.status).toBe("open");

    const state1 = await readEscrowState(stellarConfig, server, {
      contractId: tournament.escrowContractId,
      readerPublicKey: organizerKp.publicKey(),
    });
    expect(state1).toBe("DisputeHold");

    const matchAfterDispute = await app.inject({ method: "GET", url: `/api/v1/matches/${round1[0]!.id}` });
    expect(matchAfterDispute.json().data.status).toBe("disputed");

    // second dispute on the OTHER semifinal, while the escrow is already
    // in DisputeHold from the first — must not error on-chain
    const disputerOfMatch2 = players.find((p) => p.id === round1[1]!.participantA.id) ?? players[1]!;
    const disputeRes2 = await app.inject({
      method: "POST",
      url: `/api/v1/matches/${round1[1]!.id}/dispute`,
      headers: { authorization: `Bearer ${disputerOfMatch2.accessToken}` },
      payload: { reason: "score was wrong", evidenceUrls: ["https://example.com/proof2.png"] },
    });
    expect(disputeRes2.statusCode).toBe(201);

    const state2 = await readEscrowState(stellarConfig, server, {
      contractId: tournament.escrowContractId,
      readerPublicKey: organizerKp.publicKey(),
    });
    expect(state2).toBe("DisputeHold");

    const getDisputeRes = await app.inject({
      method: "GET",
      url: `/api/v1/disputes/${dispute1.id}`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
    });
    expect(getDisputeRes.statusCode).toBe(200);
    expect(getDisputeRes.json().data.reason).toBe("opponent used an emulator");
  }, 60_000);

  it("rejects a dispute from someone who isn't a participant in that match", async () => {
    const stellarConfig = loadStellarConfig();
    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/tournaments",
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: {
        title: "VK-16 integration test (non-participant guard)",
        game: "test-game",
        asset: "XLM",
        startTime: new Date(Date.now() + 3600_000).toISOString(),
        maxParticipants: 2,
        prizeModel: "organizer_funded",
        prizeSplits: [100],
        committedAmount: "20",
        disputeWindowSecs: 3600,
      },
    });
    const { tournament, funding } = createRes.json().data;
    createdTournamentIds.push(tournament.id);

    const organizerKp = Keypair.fromSecret(getSecret("vk-organizer"));
    const fundTx = TransactionBuilder.fromXDR(funding.unsignedXDR, stellarConfig.networkPassphrase) as Transaction;
    fundTx.sign(organizerKp);
    await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/fund/confirm`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: { signedXDR: fundTx.toXDR(), idempotencyKey: randomUUID() },
    });
    await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/join`,
      headers: { authorization: `Bearer ${players[0]!.accessToken}` },
    });
    await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/join`,
      headers: { authorization: `Bearer ${players[1]!.accessToken}` },
    });
    await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/close-registration`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
    });
    const bracketRes = await app.inject({ method: "GET", url: `/api/v1/tournaments/${tournament.id}/bracket` });
    const final = bracketRes.json().data[0];
    await app.inject({
      method: "POST",
      url: `/api/v1/matches/${final.id}/report`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: { winnerId: final.participantA.id, score: "2-0" },
    });

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/matches/${final.id}/dispute`,
      headers: { authorization: `Bearer ${players[2]!.accessToken}` }, // not in this match
      payload: { reason: "bystander complaint", evidenceUrls: ["https://example.com/x.png"] },
    });
    expect(res.statusCode).toBe(403);
  }, 30_000);
});

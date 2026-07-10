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
 * Real end-to-end test for VK-18: no mocked Stellar RPC, Postgres, or
 * Redis. Exercises the admin-authorized resolve step and the real
 * on-chain set_dispute_hold(false) call.
 *
 * The AI verdict itself (aiRecommendedWinnerId/aiConfidence/needsHumanReview)
 * is seeded directly via Prisma rather than obtained from a live Claude API
 * call — this file tests VK-18's resolve/escalation logic in isolation from
 * VK-17's live-model call (which has its own dedicated, currently-unexecuted
 * integration test in aiModeration.integration.test.ts pending a real
 * ANTHROPIC_API_KEY). Everything downstream of that seeded verdict — the
 * admin gate, the match/tournament state transition, and the real on-chain
 * guard clearing — is exercised for real here.
 */
function getSecret(alias: string): string {
  return execFileSync("stellar", ["keys", "secret", alias], { encoding: "utf-8" }).trim();
}

async function makeUser(
  prisma: PrismaClient,
  authConfig: ReturnType<typeof loadAuthConfig>,
  pubkey: string,
  role: "user" | "admin" = "user",
) {
  const user = await prisma.user.upsert({
    where: { stellarPublicKey: pubkey },
    update: { role },
    create: { stellarPublicKey: pubkey, role },
  });
  const accessToken = signAccessToken(authConfig, { sub: user.id, pubkey, role: user.role });
  return { id: user.id, accessToken };
}

describe("dispute resolution (live Testnet + real Postgres + real Redis)", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let prisma: PrismaClient;
  let redis: Redis;
  let organizer: { id: string; accessToken: string };
  let admin: { id: string; accessToken: string };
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
    admin = await makeUser(prisma, authConfig, Keypair.random().publicKey(), "admin");
    createdUserIds.add(admin.id);
    for (let i = 0; i < 2; i++) {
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

  async function setUpDisputedFinal(title: string) {
    const stellarConfig = loadStellarConfig();
    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/tournaments",
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: {
        title,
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

    await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/close-registration`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
    });

    const bracketRes = await app.inject({ method: "GET", url: `/api/v1/tournaments/${tournament.id}/bracket` });
    const final = bracketRes.json().data[0] as {
      id: string;
      participantA: { id: string };
      participantB: { id: string };
    };

    await app.inject({
      method: "POST",
      url: `/api/v1/matches/${final.id}/report`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: { winnerId: final.participantA.id, score: "2-0" },
    });

    const disputer = players.find((p) => p.id === final.participantB.id) ?? players[1]!;
    const disputeRes = await app.inject({
      method: "POST",
      url: `/api/v1/matches/${final.id}/dispute`,
      headers: { authorization: `Bearer ${disputer.accessToken}` },
      payload: { reason: "opponent used an emulator", evidenceUrls: ["https://example.com/proof.png"] },
    });
    expect(disputeRes.statusCode).toBe(201);

    return { tournament, final, stellarConfig };
  }

  it("resolves an ai_reviewed dispute using the AI's recommendation and clears the real on-chain guard", async () => {
    const { tournament, final, stellarConfig } = await setUpDisputedFinal("VK-18 auto-apply integration test");
    const server = createSorobanServer(stellarConfig);
    const organizerKp = Keypair.fromSecret(getSecret("vk-organizer"));

    const stateBeforeResolve = await readEscrowState(stellarConfig, server, {
      contractId: tournament.escrowContractId,
      readerPublicKey: organizerKp.publicKey(),
    });
    expect(stateBeforeResolve).toBe("DisputeHold");

    const disputeRow = await prisma.dispute.findFirstOrThrow({ where: { matchId: final.id } });
    await prisma.dispute.update({
      where: { id: disputeRow.id },
      data: {
        aiRecommendedWinnerId: final.participantB.id,
        aiConfidence: "0.95",
        aiRationale: "seeded for VK-18 integration test — see file header comment",
        needsHumanReview: false,
        status: "ai_reviewed",
      },
    });

    const resolveRes = await app.inject({
      method: "POST",
      url: `/api/v1/disputes/${disputeRow.id}/resolve`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: {},
    });
    expect(resolveRes.statusCode).toBe(200);
    expect(resolveRes.json().data.status).toBe("resolved");

    const matchAfter = await app.inject({ method: "GET", url: `/api/v1/matches/${final.id}` });
    expect(matchAfter.json().data.status).toBe("resolved");
    expect(matchAfter.json().data.confirmedWinnerId).toBe(final.participantB.id);

    const tournamentAfter = await app.inject({
      method: "GET",
      url: `/api/v1/tournaments/${tournament.id}`,
    });
    expect(tournamentAfter.json().data.status).toBe("completed");

    const stateAfterResolve = await readEscrowState(stellarConfig, server, {
      contractId: tournament.escrowContractId,
      readerPublicKey: organizerKp.publicKey(),
    });
    expect(stateAfterResolve).toBe("Locked");
  }, 60_000);

  it("requires an explicit winnerId to resolve an escalated dispute, then applies the admin's override", async () => {
    const { final } = await setUpDisputedFinal("VK-18 escalation integration test");

    const disputeRow = await prisma.dispute.findFirstOrThrow({ where: { matchId: final.id } });
    await prisma.dispute.update({
      where: { id: disputeRow.id },
      data: {
        aiRecommendedWinnerId: final.participantA.id,
        aiConfidence: "0.4",
        aiRationale: "seeded for VK-18 integration test — low confidence, below threshold",
        needsHumanReview: false,
        status: "escalated",
      },
    });

    const withoutOverride = await app.inject({
      method: "POST",
      url: `/api/v1/disputes/${disputeRow.id}/resolve`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: {},
    });
    expect(withoutOverride.statusCode).toBe(400);

    const withOverride = await app.inject({
      method: "POST",
      url: `/api/v1/disputes/${disputeRow.id}/resolve`,
      headers: { authorization: `Bearer ${admin.accessToken}` },
      payload: { winnerId: final.participantB.id },
    });
    expect(withOverride.statusCode).toBe(200);

    const matchAfter = await app.inject({ method: "GET", url: `/api/v1/matches/${final.id}` });
    expect(matchAfter.json().data.confirmedWinnerId).toBe(final.participantB.id);
  }, 60_000);

  it("rejects a resolve attempt from a non-admin caller", async () => {
    const { final } = await setUpDisputedFinal("VK-18 non-admin resolve rejection test");
    const disputeRow = await prisma.dispute.findFirstOrThrow({ where: { matchId: final.id } });
    await prisma.dispute.update({
      where: { id: disputeRow.id },
      data: { status: "ai_reviewed", aiRecommendedWinnerId: final.participantB.id, aiConfidence: "0.9" },
    });

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/disputes/${disputeRow.id}/resolve`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: {},
    });
    expect(res.statusCode).toBe(403);
  }, 30_000);
});

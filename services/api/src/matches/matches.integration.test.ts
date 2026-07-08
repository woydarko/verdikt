import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Keypair, TransactionBuilder, Transaction } from "@stellar/stellar-sdk";
import { PrismaClient } from "@prisma/client";
import Redis from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadAuthConfig } from "../auth/config.js";
import { signAccessToken } from "../auth/jwt.js";
import { loadStellarConfig } from "../stellar/config.js";

/**
 * Real end-to-end test for VK-15: no mocked Postgres or Redis (this
 * ticket's endpoints don't touch chain — PRD 7.4: report/confirm's Chain
 * column is "No"/"On-chain state (advance)" only in the off-chain sense of
 * advancing bracket state, not a contract call). Builds a real, fully
 * on-chain-locked 4-participant bracket through VK-12/13/14's own real
 * Testnet-backed endpoints, then plays it out: two round-1 matches, both
 * winners advancing into a real final, which completes the tournament.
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

describe("matches API (live Testnet + real Postgres + real Redis)", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let prisma: PrismaClient;
  let redis: Redis;
  let organizer: { id: string; accessToken: string };
  const players: { id: string; accessToken: string; pubkey: string }[] = [];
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

    // 4 distinct players — organizer_funded joins are pure DB actions, so
    // fresh random keypairs work fine (no funding needed).
    for (let i = 0; i < 4; i++) {
      const kp = Keypair.random();
      const user = await makeUser(prisma, authConfig, kp.publicKey());
      createdUserIds.add(user.id);
      players.push({ ...user, pubkey: kp.publicKey() });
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

  it("plays out a full 4-player bracket: two round-1 matches advance into a real final, which completes the tournament", async () => {
    const stellarConfig = loadStellarConfig();

    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/tournaments",
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: {
        title: "VK-15 integration test",
        game: "test-game",
        asset: "XLM",
        startTime: new Date(Date.now() + 3600_000).toISOString(),
        maxParticipants: 4,
        prizeModel: "organizer_funded",
        prizeSplits: [70, 30],
        committedAmount: "40",
        disputeWindowSecs: 2,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const { tournament, funding } = createRes.json().data;
    createdTournamentIds.push(tournament.id);

    const fundTx = TransactionBuilder.fromXDR(funding.unsignedXDR, stellarConfig.networkPassphrase) as Transaction;
    fundTx.sign(Keypair.fromSecret(getSecret("vk-organizer")));
    const fundConfirmRes = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/fund/confirm`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: { signedXDR: fundTx.toXDR(), idempotencyKey: randomUUID() },
    });
    expect(fundConfirmRes.statusCode).toBe(200);

    for (const player of players) {
      const joinRes = await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/join`,
        headers: { authorization: `Bearer ${player.accessToken}` },
      });
      expect(joinRes.statusCode).toBe(201);
    }

    const closeRes = await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/close-registration`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
    });
    expect(closeRes.statusCode).toBe(200);
    expect(closeRes.json().data.matchesCreated).toBe(3); // 4-player bracket: 2 semis + 1 final

    const bracketRes = await app.inject({ method: "GET", url: `/api/v1/tournaments/${tournament.id}/bracket` });
    const matches = bracketRes.json().data as Array<{
      id: string;
      round: number;
      slot: number;
      nextMatchId: string | null;
      participantA: { id: string } | null;
      participantB: { id: string } | null;
    }>;

    const round1 = matches.filter((m) => m.round === 1);
    const final = matches.find((m) => m.round === 2)!;
    expect(round1).toHaveLength(2);
    expect(final.nextMatchId).toBeNull();

    async function report(matchId: string, winnerId: string) {
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/matches/${matchId}/report`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
        payload: { winnerId, score: "2-0" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.status).toBe("reported");
    }

    async function confirmEventually(matchId: string) {
      // dispute window is 2s; poll confirm until it succeeds rather than a
      // fixed sleep, so this isn't flaky under slower CI machines.
      for (let attempt = 0; attempt < 10; attempt++) {
        const res = await app.inject({
          method: "POST",
          url: `/api/v1/matches/${matchId}/confirm`,
          headers: { authorization: `Bearer ${organizer.accessToken}` },
        });
        if (res.statusCode === 200) return res.json().data;
        expect(res.statusCode).toBe(409); // window not elapsed yet — retry
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      throw new Error(`confirm never succeeded for match ${matchId}`);
    }

    const winner1 = round1[0]!.participantA!.id;
    const winner2 = round1[1]!.participantA!.id;
    await report(round1[0]!.id, winner1);
    await report(round1[1]!.id, winner2);
    await confirmEventually(round1[0]!.id);
    await confirmEventually(round1[1]!.id);

    const finalAfterSemis = await app.inject({ method: "GET", url: `/api/v1/matches/${final.id}` });
    const finalData = finalAfterSemis.json().data;
    expect([finalData.participantAId, finalData.participantBId].sort()).toEqual([winner1, winner2].sort());

    await report(final.id, winner1);
    const finalResult = await confirmEventually(final.id);
    expect(finalResult.status).toBe("confirmed");
    expect(finalResult.confirmedWinnerId).toBe(winner1);

    const tournamentDetail = await app.inject({ method: "GET", url: `/api/v1/tournaments/${tournament.id}` });
    expect(tournamentDetail.json().data.status).toBe("completed");

    const participantsRes = await app.inject({
      method: "GET",
      url: `/api/v1/tournaments/${tournament.id}/participants`,
    });
    const participants = participantsRes.json().data as Array<{ id: string; status: string }>;
    const champion = participants.find((p) => p.id === winner1)!;
    expect(champion.status).toBe("winner");
    const eliminatedCount = participants.filter((p) => p.status === "eliminated").length;
    expect(eliminatedCount).toBe(3); // both round-1 losers + the final's loser
  }, 60_000);

  it("rejects reporting a match before both participants are known (round-2 slot still pending)", async () => {
    // reuse the same tournament shape but only exercise the guard directly
    // against a not-yet-populated final slot — cheaper than building a
    // second full bracket just for this one assertion.
    const stellarConfig = loadStellarConfig();
    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/tournaments",
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: {
        title: "VK-15 integration test (pending slot guard)",
        game: "test-game",
        asset: "XLM",
        startTime: new Date(Date.now() + 3600_000).toISOString(),
        maxParticipants: 4,
        prizeModel: "organizer_funded",
        prizeSplits: [70, 30],
        committedAmount: "40",
        disputeWindowSecs: 2,
      },
    });
    const { tournament, funding } = createRes.json().data;
    createdTournamentIds.push(tournament.id);

    const fundTx = TransactionBuilder.fromXDR(funding.unsignedXDR, stellarConfig.networkPassphrase) as Transaction;
    fundTx.sign(Keypair.fromSecret(getSecret("vk-organizer")));
    await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/fund/confirm`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: { signedXDR: fundTx.toXDR(), idempotencyKey: randomUUID() },
    });
    for (const player of players) {
      await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/join`,
        headers: { authorization: `Bearer ${player.accessToken}` },
      });
    }
    await app.inject({
      method: "POST",
      url: `/api/v1/tournaments/${tournament.id}/close-registration`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
    });

    const bracketRes = await app.inject({ method: "GET", url: `/api/v1/tournaments/${tournament.id}/bracket` });
    const final = bracketRes.json().data.find((m: { round: number }) => m.round === 2);

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/matches/${final.id}/report`,
      headers: { authorization: `Bearer ${organizer.accessToken}` },
      payload: { winnerId: "irrelevant", score: "2-0" },
    });
    expect(res.statusCode).toBe(409);
  }, 30_000);
});

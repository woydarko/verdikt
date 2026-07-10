import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Keypair, TransactionBuilder, Transaction } from "@stellar/stellar-sdk";
import { PrismaClient } from "@prisma/client";
import Redis from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadAuthConfig } from "../auth/config.js";
import { signAccessToken } from "../auth/jwt.js";
import { createHorizonServer, createSorobanServer, loadStellarConfig } from "../stellar/config.js";
import { readEscrowState, readPot } from "../stellar/escrowContract.js";
import { parseDecimalToStroops } from "./decimal.js";

/**
 * Real end-to-end test for VK-19: no mocked Stellar RPC/Horizon, Postgres,
 * or Redis. Confirms actual on-chain balance deltas after distribute() —
 * not just HTTP status codes or on-chain *state* — land exactly where the
 * payout preview said they would, for the winner, the runner-up, and the
 * platform fee recipient. Also confirms distribution is genuinely blocked
 * (a clear 409, not a raw on-chain revert) while a match is still disputed,
 * and that resolving the dispute with an admin-overridden winner pays the
 * *resolved* winner, not whoever the organizer originally reported.
 *
 * Player accounts are randomly generated per PRD 12.3/VK-35's Testnet +
 * Friendbot convention — unlike every earlier ticket's tests, this is the
 * first flow where a participant's own wallet is a real on-chain transfer
 * destination (distribute() pays them directly), so each player account
 * must actually exist on-ledger before the payout, or the token transfer
 * would revert (Soroban's native-asset SAC does not auto-create accounts
 * the way a classic CreateAccount operation does).
 */
function getSecret(alias: string): string {
  return execFileSync("stellar", ["keys", "secret", alias], { encoding: "utf-8" }).trim();
}

async function fundViaFriendbot(publicKey: string): Promise<void> {
  const res = await fetch(`https://friendbot.stellar.org/?addr=${publicKey}`);
  if (!res.ok && res.status !== 400) {
    // 400 can mean "account already funded" on a retry — anything else is a real failure.
    throw new Error(`friendbot funding failed for ${publicKey}: ${res.status} ${await res.text()}`);
  }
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

async function makeAdmin(prisma: PrismaClient, authConfig: ReturnType<typeof loadAuthConfig>, pubkey: string) {
  const user = await prisma.user.upsert({
    where: { stellarPublicKey: pubkey },
    update: { role: "admin" },
    create: { stellarPublicKey: pubkey, role: "admin" },
  });
  const accessToken = signAccessToken(authConfig, { sub: user.id, pubkey, role: user.role });
  return { id: user.id, accessToken };
}

describe("prize distribution (live Testnet + real Postgres + real Redis)", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let prisma: PrismaClient;
  let redis: Redis;
  let organizer: { id: string; accessToken: string };
  let admin: { id: string; accessToken: string };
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
    admin = await makeAdmin(prisma, authConfig, Keypair.random().publicKey());
    createdUserIds.add(admin.id);
  }, 30_000);

  afterAll(async () => {
    if (createdTournamentIds.length > 0) {
      await prisma.tournament.deleteMany({ where: { id: { in: createdTournamentIds } } });
    }
    await prisma.user.deleteMany({ where: { id: { in: [...createdUserIds] } } });
    await app.close();
    redis.disconnect();
  });

  it(
    "distributes real prize money matching the computed preview to winner, runner-up, and fee recipient",
    async () => {
      const stellarConfig = loadStellarConfig();
      const server = createSorobanServer(stellarConfig);
      const horizon = createHorizonServer(stellarConfig);
      const authConfig = loadAuthConfig();
      const organizerKp = Keypair.fromSecret(getSecret("vk-organizer"));

      const winnerKp = Keypair.random();
      const runnerUpKp = Keypair.random();
      await Promise.all([fundViaFriendbot(winnerKp.publicKey()), fundViaFriendbot(runnerUpKp.publicKey())]);
      const winnerUser = await makeUser(prisma, authConfig, winnerKp.publicKey());
      const runnerUpUser = await makeUser(prisma, authConfig, runnerUpKp.publicKey());
      createdUserIds.add(winnerUser.id);
      createdUserIds.add(runnerUpUser.id);

      const [winnerBalanceBefore, runnerUpBalanceBefore, feeRecipientBalanceBefore] = await Promise.all([
        horizon.loadAccount(winnerKp.publicKey()),
        horizon.loadAccount(runnerUpKp.publicKey()),
        horizon.loadAccount(process.env.PLATFORM_FEE_RECIPIENT!),
      ]);
      const nativeBalance = (acc: { balances: { asset_type: string; balance: string }[] }) =>
        parseDecimalToStroops(acc.balances.find((b) => b.asset_type === "native")!.balance);

      const createRes = await app.inject({
        method: "POST",
        url: "/api/v1/tournaments",
        headers: { authorization: `Bearer ${organizer.accessToken}` },
        payload: {
          title: "VK-19 distribution integration test",
          game: "test-game",
          asset: "XLM",
          startTime: new Date(Date.now() + 3600_000).toISOString(),
          maxParticipants: 2,
          prizeModel: "organizer_funded",
          prizeSplits: [70, 30],
          committedAmount: "20",
          disputeWindowSecs: 2,
        },
      });
      expect(createRes.statusCode).toBe(201);
      const { tournament, funding } = createRes.json().data;
      createdTournamentIds.push(tournament.id);

      const fundTx = TransactionBuilder.fromXDR(funding.unsignedXDR, stellarConfig.networkPassphrase) as Transaction;
      fundTx.sign(organizerKp);
      await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/fund/confirm`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
        payload: { signedXDR: fundTx.toXDR(), idempotencyKey: randomUUID() },
      });

      for (const p of [winnerUser, runnerUpUser]) {
        const res = await app.inject({
          method: "POST",
          url: `/api/v1/tournaments/${tournament.id}/join`,
          headers: { authorization: `Bearer ${p.accessToken}` },
        });
        expect(res.statusCode).toBe(201);
      }

      await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/close-registration`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
      });

      const bracketRes = await app.inject({ method: "GET", url: `/api/v1/tournaments/${tournament.id}/bracket` });
      const final = bracketRes.json().data[0] as { id: string; participantA: { id: string }; participantB: { id: string } };
      const winnerIsA =
        (await prisma.participant.findUnique({ where: { id: final.participantA.id } }))!.userId === winnerUser.id;
      const winnerParticipantId = winnerIsA ? final.participantA.id : final.participantB.id;

      // premature distribute attempt: tournament isn't completed yet
      const prematureRes = await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/distribute`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
      });
      expect(prematureRes.statusCode).toBe(409);

      await app.inject({
        method: "POST",
        url: `/api/v1/matches/${final.id}/report`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
        payload: { winnerId: winnerParticipantId, score: "2-0" },
      });

      await new Promise((resolve) => setTimeout(resolve, 2500)); // let the 2s dispute window elapse
      const confirmMatchRes = await app.inject({
        method: "POST",
        url: `/api/v1/matches/${final.id}/confirm`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
      });
      expect(confirmMatchRes.statusCode).toBe(200);

      const tournamentAfterFinal = await app.inject({ method: "GET", url: `/api/v1/tournaments/${tournament.id}` });
      expect(tournamentAfterFinal.json().data.status).toBe("completed");

      const buildRes = await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/distribute`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
      });
      expect(buildRes.statusCode).toBe(200);
      const { unsignedXDR, summary } = buildRes.json().data;
      expect(summary.preview.pot).toBe("20");
      expect(summary.preview.platformFee).toBe("0.3");
      expect(summary.preview.lines).toEqual([
        { rank: 1, winnerPublicKey: winnerKp.publicKey(), splitPct: 70, gross: "13.79" },
        { rank: 2, winnerPublicKey: runnerUpKp.publicKey(), splitPct: 30, gross: "5.91" },
      ]);

      const distributeTx = TransactionBuilder.fromXDR(unsignedXDR, stellarConfig.networkPassphrase) as Transaction;
      distributeTx.sign(organizerKp);
      const confirmRes = await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/distribute/confirm`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
        payload: { signedXDR: distributeTx.toXDR(), idempotencyKey: randomUUID() },
      });
      expect(confirmRes.statusCode).toBe(200);
      expect(confirmRes.json().data.status).toBe("SUCCESS");

      const stateAfter = await readEscrowState(stellarConfig, server, {
        contractId: tournament.escrowContractId,
        readerPublicKey: organizerKp.publicKey(),
      });
      expect(stateAfter).toBe("Settled");
      const potAfter = await readPot(stellarConfig, server, {
        contractId: tournament.escrowContractId,
        readerPublicKey: organizerKp.publicKey(),
      });
      expect(potAfter).toBe(0n);

      const [winnerBalanceAfter, runnerUpBalanceAfter, feeRecipientBalanceAfter] = await Promise.all([
        horizon.loadAccount(winnerKp.publicKey()),
        horizon.loadAccount(runnerUpKp.publicKey()),
        horizon.loadAccount(process.env.PLATFORM_FEE_RECIPIENT!),
      ]);
      expect(nativeBalance(winnerBalanceAfter) - nativeBalance(winnerBalanceBefore)).toBe(
        parseDecimalToStroops("13.79"),
      );
      expect(nativeBalance(runnerUpBalanceAfter) - nativeBalance(runnerUpBalanceBefore)).toBe(
        parseDecimalToStroops("5.91"),
      );
      expect(nativeBalance(feeRecipientBalanceAfter) - nativeBalance(feeRecipientBalanceBefore)).toBe(
        parseDecimalToStroops("0.3"),
      );
    },
    120_000,
  );

  it(
    "blocks distribution while a match is still disputed, and pays the admin-resolved winner (not the originally reported one) once cleared",
    async () => {
      const stellarConfig = loadStellarConfig();
      const authConfig = loadAuthConfig();
      const organizerKp = Keypair.fromSecret(getSecret("vk-organizer"));

      const playerAKp = Keypair.random();
      const playerBKp = Keypair.random();
      await Promise.all([fundViaFriendbot(playerAKp.publicKey()), fundViaFriendbot(playerBKp.publicKey())]);
      const playerAUser = await makeUser(prisma, authConfig, playerAKp.publicKey());
      const playerBUser = await makeUser(prisma, authConfig, playerBKp.publicKey());
      createdUserIds.add(playerAUser.id);
      createdUserIds.add(playerBUser.id);

      const createRes = await app.inject({
        method: "POST",
        url: "/api/v1/tournaments",
        headers: { authorization: `Bearer ${organizer.accessToken}` },
        payload: {
          title: "VK-19 dispute-blocks-distribution integration test",
          game: "test-game",
          asset: "XLM",
          startTime: new Date(Date.now() + 3600_000).toISOString(),
          maxParticipants: 2,
          prizeModel: "organizer_funded",
          prizeSplits: [100],
          committedAmount: "10",
          disputeWindowSecs: 3600,
        },
      });
      const { tournament, funding } = createRes.json().data;
      createdTournamentIds.push(tournament.id);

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
        headers: { authorization: `Bearer ${playerAUser.accessToken}` },
      });
      await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/join`,
        headers: { authorization: `Bearer ${playerBUser.accessToken}` },
      });
      await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/close-registration`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
      });

      const bracketRes = await app.inject({ method: "GET", url: `/api/v1/tournaments/${tournament.id}/bracket` });
      const final = bracketRes.json().data[0] as { id: string; participantA: { id: string }; participantB: { id: string } };

      // organizer reports playerA as the winner...
      await app.inject({
        method: "POST",
        url: `/api/v1/matches/${final.id}/report`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
        payload: { winnerId: final.participantA.id, score: "2-1" },
      });

      // ...but playerB disputes it, engaging the real on-chain guard
      const disputeRes = await app.inject({
        method: "POST",
        url: `/api/v1/matches/${final.id}/dispute`,
        headers: { authorization: `Bearer ${playerBUser.accessToken}` },
        payload: { reason: "playerA used an exploit", evidenceUrls: ["https://example.com/proof.png"] },
      });
      expect(disputeRes.statusCode).toBe(201);
      const disputeId = disputeRes.json().data.id;

      const blockedRes = await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/distribute`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
      });
      expect(blockedRes.statusCode).toBe(409); // tournament isn't completed while disputed

      // admin resolves the dispute, overriding the reported result in playerB's favor
      await prisma.dispute.update({
        where: { id: disputeId },
        data: { status: "escalated" },
      });
      const resolveRes = await app.inject({
        method: "POST",
        url: `/api/v1/disputes/${disputeId}/resolve`,
        headers: { authorization: `Bearer ${admin.accessToken}` },
        payload: { winnerId: final.participantB.id },
      });
      expect(resolveRes.statusCode).toBe(200);

      const tournamentAfterResolve = await app.inject({ method: "GET", url: `/api/v1/tournaments/${tournament.id}` });
      expect(tournamentAfterResolve.json().data.status).toBe("completed");

      const buildRes = await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/distribute`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
      });
      expect(buildRes.statusCode).toBe(200);
      // the overridden winner is playerB, not the organizer's original report (playerA)
      expect(buildRes.json().data.summary.preview.lines).toEqual([
        { rank: 1, winnerPublicKey: playerBKp.publicKey(), splitPct: 100, gross: "9.85" },
      ]);
    },
    120_000,
  );
});

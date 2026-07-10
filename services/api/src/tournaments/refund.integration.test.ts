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
import { readEscrowState } from "../stellar/escrowContract.js";
import { parseDecimalToStroops } from "./decimal.js";

/**
 * Real end-to-end test for VK-20: no mocked Stellar RPC/Horizon, Postgres,
 * or Redis. Confirms the cancel-then-pull-claim flow (post-VK-8's pull-based
 * refund redesign, see VER-15's comments) actually moves real money back to
 * each contributor's own wallet — the cancel action itself must move none.
 */
function getSecret(alias: string): string {
  return execFileSync("stellar", ["keys", "secret", alias], { encoding: "utf-8" }).trim();
}

async function fundViaFriendbot(publicKey: string): Promise<void> {
  const res = await fetch(`https://friendbot.stellar.org/?addr=${publicKey}`);
  if (!res.ok && res.status !== 400) {
    throw new Error(`friendbot funding failed for ${publicKey}: ${res.status} ${await res.text()}`);
  }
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

describe("cancellation & refund (live Testnet + real Postgres + real Redis)", () => {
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
    admin = await makeUser(prisma, authConfig, Keypair.random().publicKey(), "admin");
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
    "cancels an organizer_funded tournament pre-start; the organizer claims their exact contribution back, and a second claim is rejected",
    async () => {
      const stellarConfig = loadStellarConfig();
      const server = createSorobanServer(stellarConfig);
      const horizon = createHorizonServer(stellarConfig);
      const organizerKp = Keypair.fromSecret(getSecret("vk-organizer"));

      const createRes = await app.inject({
        method: "POST",
        url: "/api/v1/tournaments",
        headers: { authorization: `Bearer ${organizer.accessToken}` },
        payload: {
          title: "VK-20 cancel pre-start integration test",
          game: "test-game",
          asset: "XLM",
          startTime: new Date(Date.now() + 3600_000).toISOString(),
          maxParticipants: 2,
          prizeModel: "organizer_funded",
          prizeSplits: [100],
          committedAmount: "15",
          disputeWindowSecs: 1800,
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

      // captured right after the outbound fund() transfer settles, so the
      // only thing this delta can reflect from here on is the refund claim
      // itself (plus this test's own small tx fees) — not the fund() outflow.
      const organizerBalanceBefore = parseDecimalToStroops(
        (await horizon.loadAccount(organizerKp.publicKey())).balances.find((b) => b.asset_type === "native")!
          .balance,
      );

      // a stranger (non-organizer, non-admin) may not cancel
      const strangerUser = await makeUser(prisma, loadAuthConfig(), Keypair.random().publicKey());
      createdUserIds.add(strangerUser.id);
      const strangerCancelRes = await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/cancel`,
        headers: { authorization: `Bearer ${strangerUser.accessToken}` },
      });
      expect(strangerCancelRes.statusCode).toBe(403);

      const cancelRes = await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/cancel`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
      });
      expect(cancelRes.statusCode).toBe(200);
      expect(cancelRes.json().data.status).toBe("cancelled");

      const stateAfterCancel = await readEscrowState(stellarConfig, server, {
        contractId: tournament.escrowContractId,
        readerPublicKey: organizerKp.publicKey(),
      });
      expect(stateAfterCancel).toBe("Refunded");

      const buildClaimRes = await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/claim-refund`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
      });
      expect(buildClaimRes.statusCode).toBe(200);
      const { unsignedXDR } = buildClaimRes.json().data;

      const claimTx = TransactionBuilder.fromXDR(unsignedXDR, stellarConfig.networkPassphrase) as Transaction;
      claimTx.sign(organizerKp);
      const confirmClaimRes = await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/claim-refund/confirm`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
        payload: { signedXDR: claimTx.toXDR(), idempotencyKey: randomUUID() },
      });
      expect(confirmClaimRes.statusCode).toBe(200);
      expect(confirmClaimRes.json().data.status).toBe("SUCCESS");

      const organizerBalanceAfter = parseDecimalToStroops(
        (await horizon.loadAccount(organizerKp.publicKey())).balances.find((b) => b.asset_type === "native")!
          .balance,
      );
      // organizer signs only their own claim_refund() tx between the two
      // snapshots (cancel is admin-signed) — the delta should be +15 XLM
      // minus that one tx's own small network fee.
      const delta = organizerBalanceAfter - organizerBalanceBefore;
      const fifteenXlm = parseDecimalToStroops("15");
      const maxPlausibleFee = parseDecimalToStroops("0.05");
      expect(delta).toBeGreaterThan(fifteenXlm - maxPlausibleFee);
      expect(delta).toBeLessThanOrEqual(fifteenXlm);

      // second claim attempt is rejected off-chain before ever building a doomed tx
      const secondClaimRes = await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/claim-refund`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
      });
      expect(secondClaimRes.statusCode).toBe(409);
    },
    120_000,
  );

  it(
    "blocks the organizer from cancelling once in_progress, allows an admin to, and each entry_fee contributor claims their own exact contribution",
    async () => {
      const stellarConfig = loadStellarConfig();
      const server = createSorobanServer(stellarConfig);
      const horizon = createHorizonServer(stellarConfig);
      const authConfig = loadAuthConfig();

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
          title: "VK-20 post-start admin-cancel integration test",
          game: "test-game",
          asset: "XLM",
          startTime: new Date(Date.now() + 3600_000).toISOString(),
          maxParticipants: 2,
          prizeModel: "entry_fee",
          entryFeeAmount: "5",
          prizeSplits: [100],
          committedAmount: "10",
          disputeWindowSecs: 1800,
        },
      });
      expect(createRes.statusCode).toBe(201);
      const { tournament } = createRes.json().data;
      createdTournamentIds.push(tournament.id);

      for (const [kp, user] of [
        [playerAKp, playerAUser],
        [playerBKp, playerBUser],
      ] as const) {
        const joinRes = await app.inject({
          method: "POST",
          url: `/api/v1/tournaments/${tournament.id}/join`,
          headers: { authorization: `Bearer ${user.accessToken}` },
        });
        expect(joinRes.statusCode).toBe(200);
        const { unsignedXDR } = joinRes.json().data.funding;
        const depositTx = TransactionBuilder.fromXDR(unsignedXDR, stellarConfig.networkPassphrase) as Transaction;
        depositTx.sign(kp);
        const confirmRes = await app.inject({
          method: "POST",
          url: `/api/v1/tournaments/${tournament.id}/join/confirm`,
          headers: { authorization: `Bearer ${user.accessToken}` },
          payload: { signedXDR: depositTx.toXDR(), idempotencyKey: randomUUID() },
        });
        expect(confirmRes.statusCode).toBe(200);
      }

      const closeRes = await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/close-registration`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
      });
      expect(closeRes.statusCode).toBe(200);

      const organizerCancelRes = await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/cancel`,
        headers: { authorization: `Bearer ${organizer.accessToken}` },
      });
      expect(organizerCancelRes.statusCode).toBe(403);

      const adminCancelRes = await app.inject({
        method: "POST",
        url: `/api/v1/tournaments/${tournament.id}/cancel`,
        headers: { authorization: `Bearer ${admin.accessToken}` },
      });
      expect(adminCancelRes.statusCode).toBe(200);

      const stateAfterCancel = await readEscrowState(stellarConfig, server, {
        contractId: tournament.escrowContractId,
        readerPublicKey: Keypair.fromSecret(getSecret("vk-organizer")).publicKey(),
      });
      expect(stateAfterCancel).toBe("Refunded");

      for (const [kp, user] of [
        [playerAKp, playerAUser],
        [playerBKp, playerBUser],
      ] as const) {
        const balanceBefore = parseDecimalToStroops(
          (await horizon.loadAccount(kp.publicKey())).balances.find((b) => b.asset_type === "native")!.balance,
        );

        const buildRes = await app.inject({
          method: "POST",
          url: `/api/v1/tournaments/${tournament.id}/claim-refund`,
          headers: { authorization: `Bearer ${user.accessToken}` },
        });
        expect(buildRes.statusCode).toBe(200);
        const claimTx = TransactionBuilder.fromXDR(
          buildRes.json().data.unsignedXDR,
          stellarConfig.networkPassphrase,
        ) as Transaction;
        claimTx.sign(kp);
        const confirmRes = await app.inject({
          method: "POST",
          url: `/api/v1/tournaments/${tournament.id}/claim-refund/confirm`,
          headers: { authorization: `Bearer ${user.accessToken}` },
          payload: { signedXDR: claimTx.toXDR(), idempotencyKey: randomUUID() },
        });
        expect(confirmRes.statusCode).toBe(200);

        const balanceAfter = parseDecimalToStroops(
          (await horizon.loadAccount(kp.publicKey())).balances.find((b) => b.asset_type === "native")!.balance,
        );
        const delta = balanceAfter - balanceBefore;
        const fiveXlm = parseDecimalToStroops("5");
        const maxPlausibleFee = parseDecimalToStroops("0.01");
        expect(delta).toBeGreaterThan(fiveXlm - maxPlausibleFee);
        expect(delta).toBeLessThanOrEqual(fiveXlm);
      }
    },
    120_000,
  );
});

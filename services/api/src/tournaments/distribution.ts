import type { PrismaClient } from "@prisma/client";
import type { rpc } from "@stellar/stellar-sdk";
import { Keypair } from "@stellar/stellar-sdk";
import type { StellarConfig } from "../stellar/config.js";
import {
  buildDistributeTx,
  buildMarkDistributableTx,
  buildSetWinnersTx,
  readEscrowState,
  readPot,
} from "../stellar/escrowContract.js";
import { signAndSubmit, submitAndConfirm, validateSignedTx } from "../stellar/txService.js";
import { stroopsToDecimalString } from "./decimal.js";
import { ConflictError, ForbiddenError, NotFoundError } from "./errors.js";
import type { PlatformConfig } from "./platformConfig.js";

export interface DistributionDeps {
  prisma: PrismaClient;
  server: rpc.Server;
  stellarConfig: StellarConfig;
  platformConfig: PlatformConfig;
  adminKeypair: Keypair;
}

interface RankedWinner {
  rank: number;
  participantId: string;
  stellarPublicKey: string;
}

/**
 * PRD 3.6/VK-19: the final match (the one no other match advances into,
 * i.e. nextMatchId is null) is the only source of truth for who gets paid.
 * Per the VK-19 scope decision (prizeSplits capped at 2 ranks, see PRD 3.6
 * and VK-12's create-tournament validation): rank 1 is always the final's
 * confirmedWinnerId, rank 2 (if prizeSplits has a second entry) is always
 * the final's other participant. There is no rank-3+ case to handle — a
 * single-elim bracket without a 3rd-place playoff has no determinate
 * ranking for earlier eliminations, so distribution logic deliberately
 * does not attempt one.
 */
async function resolveRankedWinners(
  prisma: PrismaClient,
  tournamentId: string,
  prizeSplits: number[],
): Promise<RankedWinner[]> {
  const final = await prisma.match.findFirst({
    where: { tournamentId, nextMatchId: null },
    include: {
      participantA: { include: { user: { select: { stellarPublicKey: true } } } },
      participantB: { include: { user: { select: { stellarPublicKey: true } } } },
    },
  });
  if (!final) {
    throw new ConflictError("tournament has no final match — bracket was never generated");
  }
  if (!final.confirmedWinnerId || !final.participantAId || !final.participantBId) {
    throw new ConflictError("the final match has no confirmed winner yet");
  }

  const winnerIsA = final.confirmedWinnerId === final.participantAId;
  const winner = winnerIsA ? final.participantA! : final.participantB!;
  const runnerUp = winnerIsA ? final.participantB! : final.participantA!;

  const ranked: RankedWinner[] = [
    { rank: 1, participantId: winner.id, stellarPublicKey: winner.user.stellarPublicKey },
  ];
  if (prizeSplits.length === 2) {
    ranked.push({ rank: 2, participantId: runnerUp.id, stellarPublicKey: runnerUp.user.stellarPublicKey });
  }
  return ranked;
}

interface PayoutPreviewLine {
  rank: number;
  winnerPublicKey: string;
  splitPct: number;
  gross: string;
}

interface PayoutPreview {
  pot: string;
  platformFeeBps: number;
  platformFee: string;
  lines: PayoutPreviewLine[];
}

/**
 * Mirrors contracts/escrow's distribute() arithmetic exactly (fee =
 * balance*bps/10000; remaining = balance-fee; each payout =
 * remaining*pct/100; integer-division dust goes to rank 1) — purely for
 * the human-readable preview returned alongside the unsigned tx (PRD 7.7's
 * "summary" field, and PRD 5.10's payout summary table). The contract
 * computes and enforces the real amounts independently; this is not itself
 * a source of truth for what gets paid.
 */
function computePayoutPreview(
  potStroops: bigint,
  platformFeeBps: number,
  ranked: RankedWinner[],
  prizeSplits: number[],
): PayoutPreview {
  const fee = (potStroops * BigInt(platformFeeBps)) / 10_000n;
  const remaining = potStroops - fee;

  const payouts = prizeSplits.map((pct) => (remaining * BigInt(pct)) / 100n);
  const paidOut = payouts.reduce((sum, p) => sum + p, 0n);
  const dust = remaining - paidOut;
  payouts[0] = (payouts[0] ?? 0n) + dust;

  return {
    pot: stroopsToDecimalString(potStroops),
    platformFeeBps,
    platformFee: stroopsToDecimalString(fee),
    lines: ranked.map((w, i) => ({
      rank: w.rank,
      winnerPublicKey: w.stellarPublicKey,
      splitPct: prizeSplits[i]!,
      gross: stroopsToDecimalString(payouts[i] ?? 0n),
    })),
  };
}

export interface BuildDistributionResult {
  unsignedXDR: string;
  network: string;
  summary: { operation: string; contract: string; preview: PayoutPreview };
}

/**
 * PRD 3.6/7.6/8.2 (VK-19): orchestrates the admin-authorized steps
 * (set_winners, mark_distributable) that must happen before distribute()
 * is even callable, then builds the unsigned distribute() tx for the
 * organizer to sign. Fails with a specific, clear error rather than
 * letting an ineligible tournament hit an on-chain revert — mirrors the
 * "clear API error, not a generic 500" discipline already applied to
 * close-registration (VK-14).
 *
 * Distribution is blocked while any match is disputed — enforced twice:
 * once here as a specific API-level error (checked before any on-chain
 * call), and again by the contract itself (DisputeHold blocks
 * mark_distributable — see set_dispute_hold in VK-16/VK-8) as the actual
 * fund-safety backstop.
 */
export async function buildDistribution(
  deps: DistributionDeps,
  params: { tournamentId: string; callerId: string; callerPubkey: string },
): Promise<BuildDistributionResult> {
  const { prisma, server, stellarConfig, platformConfig, adminKeypair } = deps;

  // PRD 4.8/5.12 (VK-33): the admin dashboard's global "pause distributions"
  // switch. Checked here (not just in the UI) so it's actually enforced —
  // an already-locked escrow stays locked (funds remain locked, not lost)
  // rather than losing its distribution rights while paused.
  const platformSettings = await prisma.platformSettings.findUnique({ where: { id: 1 } });
  if (platformSettings?.distributionsPaused) {
    throw new ConflictError("distributions are currently paused platform-wide by an admin");
  }

  const tournament = await prisma.tournament.findUnique({ where: { id: params.tournamentId } });
  if (!tournament) throw new NotFoundError(`tournament not found: ${params.tournamentId}`);
  if (tournament.organizerId !== params.callerId) {
    throw new ForbiddenError("only the tournament's organizer may distribute its prizes");
  }
  if (tournament.status !== "completed") {
    throw new ConflictError(`tournament is not ready to distribute (status: ${tournament.status})`);
  }
  if (!tournament.escrowContractId) {
    throw new ConflictError("tournament has no escrow contract");
  }

  const stillDisputed = await prisma.match.findFirst({
    where: { tournamentId: tournament.id, status: "disputed" },
  });
  if (stillDisputed) {
    throw new ConflictError("distribution is blocked while a match in this tournament is still disputed");
  }

  const prizeSplits = tournament.prizeSplits as number[];
  const ranked = await resolveRankedWinners(prisma, tournament.id, prizeSplits);

  const state = await readEscrowState(stellarConfig, server, {
    contractId: tournament.escrowContractId,
    readerPublicKey: adminKeypair.publicKey(),
  });

  if (state === "DisputeHold") {
    throw new ConflictError("distribution is blocked while the escrow dispute guard is engaged");
  }
  if (state === "Settled") {
    throw new ConflictError("this tournament's prizes have already been distributed");
  }
  if (state === "Funding" || state === "Refunded") {
    throw new ConflictError(`escrow is not in a state that supports distribution (state: ${state})`);
  }

  if (state === "Locked") {
    const setWinnersXdr = await buildSetWinnersTx(stellarConfig, server, {
      contractId: tournament.escrowContractId,
      callerPublicKey: adminKeypair.publicKey(),
      winnerPublicKeys: ranked.map((w) => w.stellarPublicKey),
    });
    await signAndSubmit(server, setWinnersXdr, stellarConfig.networkPassphrase, adminKeypair);

    const markDistributableXdr = await buildMarkDistributableTx(stellarConfig, server, {
      contractId: tournament.escrowContractId,
      callerPublicKey: adminKeypair.publicKey(),
    });
    await signAndSubmit(server, markDistributableXdr, stellarConfig.networkPassphrase, adminKeypair);
  }
  // state === "Distributable" already: both admin steps already ran (e.g. a
  // previous /distribute build call got this far but the organizer never
  // signed/confirmed) — skip straight to building the distribute() tx.

  const potStroops = await readPot(stellarConfig, server, {
    contractId: tournament.escrowContractId,
    readerPublicKey: adminKeypair.publicKey(),
  });
  const preview = computePayoutPreview(potStroops, platformConfig.platformFeeBps, ranked, prizeSplits);

  const distributeXdr = await buildDistributeTx(stellarConfig, server, {
    contractId: tournament.escrowContractId,
    feePayerPublicKey: params.callerPubkey,
  });

  return {
    unsignedXDR: distributeXdr,
    network: "testnet",
    summary: { operation: "distribute", contract: tournament.escrowContractId, preview },
  };
}

export interface ConfirmDistributionResult {
  txHash: string;
  status: "SUCCESS";
  ledger: number;
}

/**
 * PRD 7.2/7.6: re-validates the organizer's signed distribute() transaction
 * against the exact contract/method/source expected (distribute() takes no
 * arguments — see buildDistributeTx) before ever submitting it.
 */
export async function confirmDistribution(
  deps: { prisma: PrismaClient; server: rpc.Server; stellarConfig: StellarConfig },
  params: { tournamentId: string; callerId: string; callerPubkey: string; signedXDR: string },
): Promise<ConfirmDistributionResult> {
  const { prisma, server, stellarConfig } = deps;

  const tournament = await prisma.tournament.findUnique({ where: { id: params.tournamentId } });
  if (!tournament) throw new NotFoundError(`tournament not found: ${params.tournamentId}`);
  if (tournament.organizerId !== params.callerId) {
    throw new ForbiddenError("only the tournament's organizer may confirm its distribution transaction");
  }
  if (!tournament.escrowContractId) {
    throw new ConflictError("tournament has no escrow contract");
  }

  const tx = validateSignedTx(params.signedXDR, {
    sourcePublicKey: params.callerPubkey,
    contractId: tournament.escrowContractId,
    method: "distribute",
    args: [],
    networkPassphrase: stellarConfig.networkPassphrase,
  });

  const result = await submitAndConfirm(server, tx);
  return { txHash: result.txHash, status: result.status, ledger: result.ledger };
}

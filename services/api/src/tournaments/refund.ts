import type { PrismaClient } from "@prisma/client";
import type { rpc } from "@stellar/stellar-sdk";
import { Keypair } from "@stellar/stellar-sdk";
import type { StellarConfig } from "../stellar/config.js";
import { buildClaimRefundTx, buildRefundTx, readEscrowState } from "../stellar/escrowContract.js";
import { scAddress, signAndSubmit, submitAndConfirm, validateSignedTx } from "../stellar/txService.js";
import { ConflictError, ForbiddenError, NotFoundError } from "./errors.js";
import { serializeTournament, type SerializedTournament } from "./service.js";

export interface CancelTournamentDeps {
  prisma: PrismaClient;
  server: rpc.Server;
  stellarConfig: StellarConfig;
  adminKeypair: Keypair;
}

/**
 * PRD 3.7/VK-20 (see VER-15's design-change note, post-VK-8's pull-based
 * refund redesign): cancel is a **trigger only** — it moves no funds itself,
 * it just calls the contract's refund() (Funding/Locked -> Refunded),
 * opening the claim window. Each contributor (organizer included) then
 * self-serves their own claim_refund() via buildClaimRefund/confirmClaimRefund
 * below — this endpoint cannot pay anyone on their behalf.
 *
 * Cancellation policy (PRD 3.7): pre-start (draft/open), the organizer or an
 * admin may cancel. Once IN_PROGRESS, only an admin may — this is the
 * "defined policy... to prevent abuse" the PRD names for post-start
 * cancellation, since an organizer cancelling mid-tournament to dodge an
 * unfavorable result would otherwise be trivial.
 */
export async function cancelTournament(
  deps: CancelTournamentDeps,
  params: { tournamentId: string; callerId: string; callerRole: string },
): Promise<SerializedTournament> {
  const { prisma, server, stellarConfig, adminKeypair } = deps;

  const tournament = await prisma.tournament.findUnique({ where: { id: params.tournamentId } });
  if (!tournament) throw new NotFoundError(`tournament not found: ${params.tournamentId}`);

  if (tournament.status === "completed" || tournament.status === "cancelled") {
    throw new ConflictError(`tournament cannot be cancelled (status: ${tournament.status})`);
  }
  if (tournament.status === "in_progress") {
    if (params.callerRole !== "admin") {
      throw new ForbiddenError("only an admin may cancel a tournament that has already started");
    }
  } else if (tournament.organizerId !== params.callerId && params.callerRole !== "admin") {
    throw new ForbiddenError("only the tournament's organizer or an admin may cancel it");
  }

  if (!tournament.escrowContractId) {
    throw new ConflictError("tournament has no escrow contract");
  }

  const state = await readEscrowState(stellarConfig, server, {
    contractId: tournament.escrowContractId,
    readerPublicKey: adminKeypair.publicKey(),
  });
  if (state !== "Funding" && state !== "Locked") {
    throw new ConflictError(`escrow is not in a state that supports cancellation (state: ${state})`);
  }

  const refundXdr = await buildRefundTx(stellarConfig, server, {
    contractId: tournament.escrowContractId,
    callerPublicKey: adminKeypair.publicKey(),
  });
  await signAndSubmit(server, refundXdr, stellarConfig.networkPassphrase, adminKeypair);

  const updated = await prisma.tournament.update({
    where: { id: tournament.id },
    data: { status: "cancelled" },
  });
  return serializeTournament(updated);
}

export interface ClaimRefundResult {
  unsignedXDR: string;
  network: string;
  summary: { operation: string; contract: string };
}

/**
 * Builds the caller's own unsigned claim_refund() tx — same shape as
 * /join's per-user unsigned-tx pattern, not a single organizer-triggered
 * batch. Each contributor (organizer included, for ORGANIZER_FUNDED
 * tournaments) signs and submits their own claim.
 */
export async function buildClaimRefund(
  deps: { prisma: PrismaClient; server: rpc.Server; stellarConfig: StellarConfig },
  params: { tournamentId: string; callerId: string; callerPubkey: string },
): Promise<ClaimRefundResult> {
  const { prisma, server, stellarConfig } = deps;

  const tournament = await prisma.tournament.findUnique({ where: { id: params.tournamentId } });
  if (!tournament) throw new NotFoundError(`tournament not found: ${params.tournamentId}`);
  if (!tournament.escrowContractId) {
    throw new ConflictError("tournament has no escrow contract");
  }

  const existingClaim = await prisma.refundClaim.findUnique({
    where: { tournamentId_userId: { tournamentId: tournament.id, userId: params.callerId } },
  });
  if (existingClaim) {
    throw new ConflictError("you have already claimed your refund for this tournament");
  }

  const state = await readEscrowState(stellarConfig, server, {
    contractId: tournament.escrowContractId,
    readerPublicKey: params.callerPubkey,
  });
  if (state !== "Refunded") {
    throw new ConflictError(`refund has not been opened for this tournament yet (state: ${state})`);
  }

  const unsignedXDR = await buildClaimRefundTx(stellarConfig, server, {
    contractId: tournament.escrowContractId,
    callerPublicKey: params.callerPubkey,
  });

  return {
    unsignedXDR,
    network: "testnet",
    summary: { operation: "claim_refund", contract: tournament.escrowContractId },
  };
}

export interface ConfirmClaimRefundResult {
  txHash: string;
  status: "SUCCESS";
  ledger: number;
}

export async function confirmClaimRefund(
  deps: { prisma: PrismaClient; server: rpc.Server; stellarConfig: StellarConfig },
  params: { tournamentId: string; callerId: string; callerPubkey: string; signedXDR: string },
): Promise<ConfirmClaimRefundResult> {
  const { prisma, server, stellarConfig } = deps;

  const tournament = await prisma.tournament.findUnique({ where: { id: params.tournamentId } });
  if (!tournament) throw new NotFoundError(`tournament not found: ${params.tournamentId}`);
  if (!tournament.escrowContractId) {
    throw new ConflictError("tournament has no escrow contract");
  }

  const tx = validateSignedTx(params.signedXDR, {
    sourcePublicKey: params.callerPubkey,
    contractId: tournament.escrowContractId,
    method: "claim_refund",
    args: [scAddress(params.callerPubkey)],
    networkPassphrase: stellarConfig.networkPassphrase,
  });

  const result = await submitAndConfirm(server, tx);

  await prisma.refundClaim.create({
    data: { tournamentId: tournament.id, userId: params.callerId, txHash: result.txHash },
  });

  return { txHash: result.txHash, status: result.status, ledger: result.ledger };
}

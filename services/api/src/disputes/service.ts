import type { PrismaClient } from "@prisma/client";
import type { rpc } from "@stellar/stellar-sdk";
import { Keypair } from "@stellar/stellar-sdk";
import type { StellarConfig } from "../stellar/config.js";
import { buildSetDisputeHoldTx, readEscrowState } from "../stellar/escrowContract.js";
import { signAndSubmit } from "../stellar/txService.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../tournaments/errors.js";
import { evaluateDisputeWithAi } from "./aiModeration.js";

export class DisputeValidationError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = "DisputeValidationError";
  }
}

export interface FileDisputeDeps {
  prisma: PrismaClient;
  server: rpc.Server;
  stellarConfig: StellarConfig;
  adminKeypair: Keypair;
}

export interface FileDisputeParams {
  matchId: string;
  callerId: string;
  reason: string;
  evidenceUrls: string[];
}

/**
 * PRD 3.5: a participant disputes a reported result within the dispute
 * window. Engages the escrow's on-chain dispute guard so no payout can
 * occur while any match in the tournament is disputed.
 *
 * set_dispute_hold(true) is admin-only on the contract (require_auth
 * checks caller == admin, not organizer) — always backend-signed, same
 * pattern as VK-14's lock(). It also requires the escrow to currently be
 * Locked; if another match in the same tournament is already disputed
 * (escrow already in DisputeHold), the on-chain call is skipped rather
 * than attempted a second time — a second set_dispute_hold(true) while
 * already in DisputeHold would fail on-chain (InvalidStateTransition),
 * and PRD 3.5 only requires the guard to clear once *no* match is
 * disputed, not to track a count on-chain.
 */
export async function fileDispute(deps: FileDisputeDeps, params: FileDisputeParams) {
  const { prisma, server, stellarConfig, adminKeypair } = deps;

  const match = await prisma.match.findUnique({
    where: { id: params.matchId },
    include: { tournament: true },
  });
  if (!match) throw new NotFoundError(`match not found: ${params.matchId}`);

  const [participantA, participantB] = await Promise.all([
    match.participantAId ? prisma.participant.findUnique({ where: { id: match.participantAId } }) : null,
    match.participantBId ? prisma.participant.findUnique({ where: { id: match.participantBId } }) : null,
  ]);
  const isPlayerInMatch =
    participantA?.userId === params.callerId || participantB?.userId === params.callerId;
  if (!isPlayerInMatch) {
    throw new ForbiddenError("only a participant in this match may file a dispute");
  }

  if (match.status !== "reported" || !match.reportedAt) {
    throw new ConflictError(`match is not in a disputable state (status: ${match.status})`);
  }
  const windowMs = match.tournament.disputeWindowSecs * 1000;
  if (Date.now() - match.reportedAt.getTime() > windowMs) {
    throw new ConflictError("the dispute window for this match has already closed");
  }

  if (!params.reason.trim()) {
    throw new DisputeValidationError("reason must not be empty", "MISSING_REASON");
  }
  if (params.evidenceUrls.length === 0) {
    throw new DisputeValidationError("at least one evidenceUrl is required", "MISSING_EVIDENCE");
  }

  if (!match.tournament.escrowContractId) {
    throw new ConflictError("tournament has no escrow contract yet");
  }

  const state = await readEscrowState(stellarConfig, server, {
    contractId: match.tournament.escrowContractId,
    readerPublicKey: adminKeypair.publicKey(),
  });
  if (state === "Locked") {
    const holdXdr = await buildSetDisputeHoldTx(stellarConfig, server, {
      contractId: match.tournament.escrowContractId,
      callerPublicKey: adminKeypair.publicKey(),
      flag: true,
    });
    await signAndSubmit(server, holdXdr, stellarConfig.networkPassphrase, adminKeypair);
  } else if (state !== "DisputeHold") {
    throw new ConflictError(`escrow is not in a state that supports disputes (state: ${state})`);
  }

  return prisma.$transaction(async (tx) => {
    await tx.match.update({ where: { id: match.id }, data: { status: "disputed" } });
    return tx.dispute.create({
      data: {
        matchId: match.id,
        filedBy: params.callerId,
        reason: params.reason,
        evidenceUrls: params.evidenceUrls,
      },
    });
  });
}

export async function getDisputeById(prisma: PrismaClient, disputeId: string) {
  return prisma.dispute.findUnique({ where: { id: disputeId } });
}

/**
 * PRD 3.5 / VK-17: gathers both sides of the dispute — the organizer's
 * originally reported result (match.reportedWinnerId/score/evidenceUrl)
 * and the disputer's claim (dispute.reason/evidenceUrls) — sanitizes them,
 * and calls the AI moderator for a structured verdict. Stored immutably:
 * once a dispute has been evaluated it is never re-evaluated (a fresh
 * dispute row would be needed for that, which isn't this ticket's
 * concern). Does NOT apply the verdict or touch the escrow guard — that's
 * VK-18's resolve step, a separate admin-authorized action.
 */
export async function evaluateDispute(
  prisma: PrismaClient,
  anthropicApiKey: string,
  disputeId: string,
) {
  const dispute = await prisma.dispute.findUnique({
    where: { id: disputeId },
    include: { match: true },
  });
  if (!dispute) throw new NotFoundError(`dispute not found: ${disputeId}`);
  if (dispute.status !== "open") {
    throw new ConflictError(`dispute has already been evaluated (status: ${dispute.status})`);
  }
  if (!dispute.match.participantAId || !dispute.match.participantBId || !dispute.match.reportedWinnerId) {
    throw new ConflictError("match is missing the data needed to evaluate this dispute");
  }

  const verdict = await evaluateDisputeWithAi(anthropicApiKey, {
    participantAId: dispute.match.participantAId,
    participantBId: dispute.match.participantBId,
    reportedWinnerId: dispute.match.reportedWinnerId,
    score: dispute.match.score ?? "(not recorded)",
    reportEvidenceUrl: dispute.match.evidenceUrl,
    disputeReason: dispute.reason,
    disputeEvidenceUrls: dispute.evidenceUrls as string[],
  });

  return prisma.dispute.update({
    where: { id: disputeId },
    data: {
      aiRecommendedWinnerId: verdict.recommendedWinnerId,
      aiConfidence: verdict.confidence,
      aiRationale: verdict.rationale,
      needsHumanReview: verdict.needsHumanReview,
      status: "ai_reviewed",
    },
  });
}

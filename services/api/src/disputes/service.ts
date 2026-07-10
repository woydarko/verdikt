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
 * VK-28's Disputes tab needs a per-tournament list — disputes only ever
 * had a fetch-by-own-id lookup (getDisputeById), no way to list them
 * scoped to a tournament. Matches already carry tournamentId, so this
 * joins through match rather than needing a denormalized column on
 * Dispute itself.
 */
export async function getDisputesByTournament(prisma: PrismaClient, tournamentId: string) {
  return prisma.dispute.findMany({
    where: { match: { tournamentId } },
    orderBy: { createdAt: "desc" },
  });
}

/**
 * PRD 12.2/VK-18: "auto-apply if confidence>=threshold && !needsHumanReview,
 * else escalate" is a pure data classification, not a fund-moving action —
 * it only decides which of two admin-authorized paths a dispute takes in
 * resolveDispute(). It never signs or submits anything itself.
 */
export function classifyVerdict(
  verdict: { confidence: number; needsHumanReview: boolean },
  confidenceThreshold: number,
): "auto_apply" | "escalate" {
  if (verdict.needsHumanReview) return "escalate";
  return verdict.confidence >= confidenceThreshold ? "auto_apply" : "escalate";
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
 *
 * The verdict is classified into "ai_reviewed" (met the auto-apply bar —
 * still requires an admin to call resolve(), just without an override) or
 * "escalated" (below the confidence bar or the model flagged it) purely as
 * a data label; classifyVerdict() never touches the escrow guard itself.
 */
export async function evaluateDispute(
  prisma: PrismaClient,
  aiApiKey: string,
  aiModel: string,
  confidenceThreshold: number,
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

  const verdict = await evaluateDisputeWithAi(aiApiKey, aiModel, {
    participantAId: dispute.match.participantAId,
    participantBId: dispute.match.participantBId,
    reportedWinnerId: dispute.match.reportedWinnerId,
    score: dispute.match.score ?? "(not recorded)",
    reportEvidenceUrl: dispute.match.evidenceUrl,
    disputeReason: dispute.reason,
    disputeEvidenceUrls: dispute.evidenceUrls as string[],
  });

  const classification = classifyVerdict(verdict, confidenceThreshold);

  return prisma.dispute.update({
    where: { id: disputeId },
    data: {
      aiRecommendedWinnerId: verdict.recommendedWinnerId,
      aiConfidence: verdict.confidence,
      aiRationale: verdict.rationale,
      needsHumanReview: verdict.needsHumanReview,
      status: classification === "auto_apply" ? "ai_reviewed" : "escalated",
    },
  });
}

export interface ResolveDisputeDeps {
  prisma: PrismaClient;
  server: rpc.Server;
  stellarConfig: StellarConfig;
  adminKeypair: Keypair;
}

export interface ResolveDisputeParams {
  disputeId: string;
  callerId: string;
  winnerId?: string | undefined;
}

/**
 * PRD 3.5/12.2 (VK-18): the only path that turns a verdict into a state
 * change — always an explicit, admin-authorized call (route-gated to
 * req.user.role === 'admin'), never something the AI's own output can
 * trigger. An "ai_reviewed" dispute (met the confidence bar, PRD's
 * auto-apply case) can be resolved without an override — the admin is
 * still the one pressing the button — while an "escalated" dispute
 * requires an explicit winnerId because the model either wasn't confident
 * enough or flagged it for human judgment.
 *
 * Applies the same match-advancement logic as VK-15's confirmMatch()
 * (advance winner into the next round's open slot, or complete the
 * tournament if this was the final), then clears the on-chain dispute
 * guard via set_dispute_hold(false) — but only if no other match in the
 * same tournament is still disputed, mirroring fileDispute()'s idempotent
 * hold-engagement in reverse.
 */
export async function resolveDispute(deps: ResolveDisputeDeps, params: ResolveDisputeParams) {
  const { prisma, server, stellarConfig, adminKeypair } = deps;

  const dispute = await prisma.dispute.findUnique({
    where: { id: params.disputeId },
    include: { match: { include: { tournament: true } } },
  });
  if (!dispute) throw new NotFoundError(`dispute not found: ${params.disputeId}`);
  if (dispute.status !== "ai_reviewed" && dispute.status !== "escalated") {
    throw new ConflictError(`dispute is not resolvable (status: ${dispute.status})`);
  }

  const { match } = dispute;
  if (!match.participantAId || !match.participantBId) {
    throw new ConflictError("match is missing participants needed to resolve this dispute");
  }

  let winnerId: string;
  if (params.winnerId) {
    if (params.winnerId !== match.participantAId && params.winnerId !== match.participantBId) {
      throw new DisputeValidationError(
        "winnerId must be one of this match's two participants",
        "INVALID_WINNER",
      );
    }
    winnerId = params.winnerId;
  } else if (dispute.status === "escalated") {
    throw new DisputeValidationError(
      "an escalated dispute requires an explicit winnerId — the AI's recommendation did not meet the auto-apply bar",
      "WINNER_REQUIRED",
    );
  } else if (dispute.aiRecommendedWinnerId) {
    winnerId = dispute.aiRecommendedWinnerId;
  } else {
    throw new ConflictError("dispute has no AI recommendation and no winnerId was provided");
  }

  const loserId = winnerId === match.participantAId ? match.participantBId : match.participantAId;

  await prisma.$transaction(async (tx) => {
    await tx.match.update({
      where: { id: match.id },
      data: { status: "resolved", confirmedWinnerId: winnerId },
    });
    await tx.participant.update({ where: { id: loserId }, data: { status: "eliminated" } });

    if (match.nextMatchId) {
      const nextMatch = await tx.match.findUniqueOrThrow({ where: { id: match.nextMatchId } });
      const isSlotA = match.slot % 2 === 0;
      if (isSlotA) {
        await tx.match.update({ where: { id: nextMatch.id }, data: { participantAId: winnerId } });
      } else {
        await tx.match.update({ where: { id: nextMatch.id }, data: { participantBId: winnerId } });
      }
    } else {
      await tx.participant.update({ where: { id: winnerId }, data: { status: "winner" } });
      await tx.tournament.update({ where: { id: match.tournamentId }, data: { status: "completed" } });
    }

    await tx.dispute.update({
      where: { id: dispute.id },
      data: { status: "resolved", resolvedBy: params.callerId, resolvedAt: new Date() },
    });
  });

  if (match.tournament.escrowContractId) {
    const stillDisputed = await prisma.match.findFirst({
      where: { tournamentId: match.tournamentId, status: "disputed" },
    });
    if (!stillDisputed) {
      const state = await readEscrowState(stellarConfig, server, {
        contractId: match.tournament.escrowContractId,
        readerPublicKey: adminKeypair.publicKey(),
      });
      if (state === "DisputeHold") {
        const clearXdr = await buildSetDisputeHoldTx(stellarConfig, server, {
          contractId: match.tournament.escrowContractId,
          callerPublicKey: adminKeypair.publicKey(),
          flag: false,
        });
        await signAndSubmit(server, clearXdr, stellarConfig.networkPassphrase, adminKeypair);
      }
    }
  }

  return prisma.dispute.findUniqueOrThrow({ where: { id: dispute.id } });
}

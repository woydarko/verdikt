import type { PrismaClient } from "@prisma/client";
import { ConflictError, ForbiddenError, NotFoundError } from "../tournaments/errors.js";

export class MatchValidationError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = "MatchValidationError";
  }
}

async function loadMatchWithTournament(prisma: PrismaClient, matchId: string) {
  const match = await prisma.match.findUnique({
    where: { id: matchId },
    include: { tournament: true },
  });
  if (!match) throw new NotFoundError(`match not found: ${matchId}`);
  return match;
}

export interface ReportMatchParams {
  matchId: string;
  callerId: string;
  winnerId: string;
  score: string;
  evidenceUrl?: string;
}

/** PRD 3.4: organizer reports a result, opening the dispute window. No on-chain action (PRD 7.4: Chain = No). */
export async function reportMatch(prisma: PrismaClient, params: ReportMatchParams) {
  const match = await loadMatchWithTournament(prisma, params.matchId);
  if (match.tournament.organizerId !== params.callerId) {
    throw new ForbiddenError("only the tournament's organizer may report a match result");
  }
  if (match.status !== "pending") {
    throw new ConflictError(`match is not reportable (status: ${match.status})`);
  }
  if (!match.participantAId || !match.participantBId) {
    throw new ConflictError("match is still waiting on a previous round's winner");
  }
  if (params.winnerId !== match.participantAId && params.winnerId !== match.participantBId) {
    throw new MatchValidationError("winnerId must be one of this match's two participants", "INVALID_WINNER");
  }

  const updated = await prisma.match.update({
    where: { id: params.matchId },
    data: {
      reportedWinnerId: params.winnerId,
      score: params.score,
      evidenceUrl: params.evidenceUrl ?? null,
      status: "reported",
      reportedAt: new Date(),
    },
  });
  return updated;
}

export interface ConfirmMatchParams {
  matchId: string;
  callerId: string;
}

/**
 * PRD 3.4: finalizes a reported match once its dispute window has
 * elapsed (no scheduled job exists yet — this ticket, VK-15, exposes the
 * endpoint an organizer or a future scheduled caller invokes; the dispute
 * window itself, i.e. rejecting confirms filed via VK-16 as `disputed`,
 * is enforced by requiring status === 'reported' here, which VK-16 will
 * change away from once a dispute is filed). Advances the winner into
 * the pre-created next-round match's open slot (VK-14 pre-creates every
 * round's Match rows; "advancing" just means writing into whichever slot
 * is still null on `match.nextMatchId`), or finalizes the tournament if
 * this was the final.
 */
export async function confirmMatch(prisma: PrismaClient, params: ConfirmMatchParams) {
  const match = await loadMatchWithTournament(prisma, params.matchId);
  if (match.tournament.organizerId !== params.callerId) {
    throw new ForbiddenError("only the tournament's organizer may confirm a match result");
  }
  if (match.status !== "reported") {
    throw new ConflictError(`match is not confirmable (status: ${match.status})`);
  }
  if (!match.reportedWinnerId || !match.reportedAt) {
    throw new ConflictError("match has no reported result to confirm");
  }

  const windowMs = match.tournament.disputeWindowSecs * 1000;
  const elapsedMs = Date.now() - match.reportedAt.getTime();
  if (elapsedMs < windowMs) {
    const remainingSecs = Math.ceil((windowMs - elapsedMs) / 1000);
    throw new ConflictError(`dispute window has not elapsed yet (${remainingSecs}s remaining)`);
  }

  const winnerId = match.reportedWinnerId;
  const loserId = winnerId === match.participantAId ? match.participantBId! : match.participantAId!;

  await prisma.$transaction(async (tx) => {
    await tx.match.update({
      where: { id: match.id },
      data: { status: "confirmed", confirmedWinnerId: winnerId },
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
      // this was the final
      await tx.participant.update({ where: { id: winnerId }, data: { status: "winner" } });
      await tx.tournament.update({ where: { id: match.tournamentId }, data: { status: "completed" } });
    }
  });

  return prisma.match.findUniqueOrThrow({ where: { id: match.id } });
}

export async function getMatchById(prisma: PrismaClient, matchId: string) {
  return prisma.match.findUnique({
    where: { id: matchId },
    include: {
      participantA: { include: { user: { select: { stellarPublicKey: true, displayName: true } } } },
      participantB: { include: { user: { select: { stellarPublicKey: true, displayName: true } } } },
    },
  });
}

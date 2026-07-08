import type { PrismaClient } from "@prisma/client";
import type { rpc } from "@stellar/stellar-sdk";
import { Keypair } from "@stellar/stellar-sdk";
import type { StellarConfig } from "../stellar/config.js";
import { buildLockTx } from "../stellar/escrowContract.js";
import { signAndSubmit } from "../stellar/txService.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../tournaments/errors.js";
import { seedOrder } from "./seeding.js";

export interface CloseRegistrationDeps {
  prisma: PrismaClient;
  server: rpc.Server;
  stellarConfig: StellarConfig;
  adminKeypair: Keypair;
}

function shuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
  return arr;
}

/**
 * PRD 3.4 / VK-14: seeds registered participants into a single-elimination
 * bracket and creates matches rows with next_match_id links, deterministic
 * given a fixed seed assignment (only the initial seed shuffle is
 * randomized; everything downstream — pairing, round structure, nextMatchId
 * wiring — is a pure function of that assignment via the standard bracket
 * seeding order in ./seeding.ts).
 *
 * Known MVP limitation (not fund-safety-relevant, a bracket/scheduling
 * scoping choice, documented rather than escalated): only supports closing
 * registration once the tournament is at exactly maxParticipants. Real
 * single-elim brackets support byes for partial fills, but correctly
 * cascading byes through multiple rounds without ever creating a
 * genuinely unplayable (both-sides-empty) match, or wiring nextMatchId to
 * skip bye-only rounds, is real bracket-with-byes logic — out of scope
 * for this pass. Rejects with a clear 409 instead of generating something
 * subtly wrong.
 */
export async function closeRegistrationAndGenerateBracket(
  deps: CloseRegistrationDeps,
  params: { tournamentId: string; callerId: string },
): Promise<{ escrowState: string; matchesCreated: number }> {
  const { prisma, server, stellarConfig, adminKeypair } = deps;

  const tournament = await prisma.tournament.findUnique({ where: { id: params.tournamentId } });
  if (!tournament) throw new NotFoundError(`tournament not found: ${params.tournamentId}`);
  if (tournament.organizerId !== params.callerId) {
    throw new ForbiddenError("only the tournament's organizer may close registration");
  }
  if (tournament.status !== "open") {
    throw new ConflictError(`tournament is not open (status: ${tournament.status})`);
  }
  if (!tournament.escrowContractId) {
    throw new ConflictError("tournament has no escrow contract yet");
  }

  const participants = await prisma.participant.findMany({
    where: { tournamentId: params.tournamentId, status: "registered" },
    orderBy: { createdAt: "asc" },
  });
  if (participants.length !== tournament.maxParticipants) {
    throw new ConflictError(
      `close-registration requires exactly ${tournament.maxParticipants} registered participants ` +
        `(currently ${participants.length}) — partial-fill brackets (byes) aren't supported yet`,
    );
  }

  // lock() on-chain: admin is a valid caller alongside the organizer (see
  // contract's lock()), and this endpoint has no client-signed /confirm
  // step in PRD 7.2 — a single backend-signed action, same pattern as
  // VK-12's deploy/init.
  const lockXdr = await buildLockTx(stellarConfig, server, {
    contractId: tournament.escrowContractId,
    callerPublicKey: adminKeypair.publicKey(),
  });
  await signAndSubmit(server, lockXdr, stellarConfig.networkPassphrase, adminKeypair);

  const bracketSize = tournament.maxParticipants;
  const shuffled = shuffle(participants);
  const order = seedOrder(bracketSize);
  const slots = order.map((seed) => shuffled[seed - 1]!);

  await prisma.$transaction(async (tx) => {
    await Promise.all(
      slots.map((participant, i) =>
        tx.participant.update({ where: { id: participant.id }, data: { seed: i + 1 } }),
      ),
    );

    const numRounds = Math.log2(bracketSize);
    // matchIdsByRound[r][i] = created match id for round r (1-indexed), slot i (0-indexed)
    const matchIdsByRound: string[][] = [];

    for (let round = 1; round <= numRounds; round++) {
      const matchCount = bracketSize / 2 ** round;
      const ids: string[] = [];
      for (let slot = 0; slot < matchCount; slot++) {
        const participantAId = round === 1 ? slots[slot * 2]!.id : null;
        const participantBId = round === 1 ? slots[slot * 2 + 1]!.id : null;
        const match = await tx.match.create({
          data: {
            tournamentId: params.tournamentId,
            round,
            slot,
            status: "pending",
            ...(participantAId ? { participantAId } : {}),
            ...(participantBId ? { participantBId } : {}),
          },
        });
        ids.push(match.id);
      }
      matchIdsByRound.push(ids);
    }

    // wire nextMatchId: round r slot i feeds round r+1 slot floor(i/2)
    for (let round = 1; round < numRounds; round++) {
      const currentIds = matchIdsByRound[round - 1]!;
      const nextIds = matchIdsByRound[round]!;
      await Promise.all(
        currentIds.map((id, i) => tx.match.update({ where: { id }, data: { nextMatchId: nextIds[Math.floor(i / 2)]! } })),
      );
    }

    await tx.tournament.update({ where: { id: params.tournamentId }, data: { status: "in_progress" } });
  });

  const totalMatches = (bracketSize - 1); // standard single-elim: n-1 total matches for n entrants
  return { escrowState: "Locked", matchesCreated: totalMatches };
}

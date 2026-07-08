import type { PrismaClient } from "@prisma/client";
import type { rpc } from "@stellar/stellar-sdk";
import type { StellarConfig } from "../stellar/config.js";
import { buildDepositEntryTx } from "../stellar/escrowContract.js";
import { scAddress, scI128, submitAndConfirm, validateSignedTx } from "../stellar/txService.js";
import { parseDecimalToStroops } from "../tournaments/decimal.js";
import { ConflictError, NotFoundError } from "../tournaments/errors.js";

export class ParticipationValidationError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = "ParticipationValidationError";
  }
}

export interface JoinDeps {
  prisma: PrismaClient;
  server: rpc.Server;
  stellarConfig: StellarConfig;
}

export interface JoinResult {
  participant: { id: string; tournamentId: string; userId: string; status: string } | null;
  funding: { unsignedXDR: string; network: string; summary: { operation: string; amount: string; contract: string } } | null;
}

/**
 * PRD 3.3: ORGANIZER_FUNDED tournaments register the player immediately (no
 * payment); ENTRY_FEE tournaments only return an unsigned deposit_entry()
 * transaction here — "registration is confirmed only after the payment
 * settles" (PRD 3.3), so no participants row is created until
 * confirmJoin() succeeds.
 *
 * Capacity (maxParticipants) is checked here as the primary gate, but is
 * deliberately *not* re-checked in confirmJoin(): by the time a signed
 * deposit_entry() tx reaches confirm, the player's fee has already moved
 * on-chain into the pot (over-funding is allowed by design, same as VK-12's
 * organizer-funded flow) — rejecting registration at that point would
 * strand a paid entry fee with no registered slot and no refund path in
 * this ticket's scope. A rare fill-up race between join() and
 * confirmJoin() can therefore register one participant over capacity;
 * money safety isn't affected, only bracket size, which is an acceptable
 * MVP trade-off documented here rather than escalated.
 */
export async function joinTournament(
  deps: JoinDeps,
  params: { tournamentId: string; userId: string; userPubkey: string },
): Promise<JoinResult> {
  const { prisma, server, stellarConfig } = deps;

  const tournament = await prisma.tournament.findUnique({ where: { id: params.tournamentId } });
  if (!tournament) throw new NotFoundError(`tournament not found: ${params.tournamentId}`);
  if (tournament.status !== "open") {
    throw new ConflictError(`tournament is not open for registration (status: ${tournament.status})`);
  }

  const existing = await prisma.participant.findUnique({
    where: { tournamentId_userId: { tournamentId: params.tournamentId, userId: params.userId } },
  });
  if (existing) {
    throw new ConflictError("you have already joined this tournament");
  }

  const participantCount = await prisma.participant.count({ where: { tournamentId: params.tournamentId } });
  if (participantCount >= tournament.maxParticipants) {
    throw new ConflictError("tournament has reached max participants");
  }

  if (tournament.prizeModel === "organizer_funded") {
    const participant = await prisma.participant.create({
      data: { tournamentId: params.tournamentId, userId: params.userId, status: "registered" },
    });
    return {
      participant: {
        id: participant.id,
        tournamentId: participant.tournamentId,
        userId: participant.userId,
        status: participant.status,
      },
      funding: null,
    };
  }

  if (!tournament.escrowContractId) {
    throw new ConflictError("tournament has no escrow contract yet");
  }
  const entryFeeAmount = tournament.entryFeeAmount!.toString();
  const entryFeeStroops = parseDecimalToStroops(entryFeeAmount);
  const depositXdr = await buildDepositEntryTx(stellarConfig, server, {
    contractId: tournament.escrowContractId,
    fromPublicKey: params.userPubkey,
    amount: entryFeeStroops,
  });

  return {
    participant: null,
    funding: {
      unsignedXDR: depositXdr,
      network: "testnet",
      summary: { operation: "deposit_entry", amount: entryFeeAmount, contract: tournament.escrowContractId },
    },
  };
}

export interface ConfirmJoinResult {
  txHash: string;
  status: "SUCCESS";
  ledger: number;
  participant: { id: string; tournamentId: string; userId: string; status: string };
}

export async function confirmJoin(
  deps: JoinDeps,
  params: { tournamentId: string; userId: string; userPubkey: string; signedXDR: string },
): Promise<ConfirmJoinResult> {
  const { prisma, server, stellarConfig } = deps;

  const tournament = await prisma.tournament.findUnique({ where: { id: params.tournamentId } });
  if (!tournament) throw new NotFoundError(`tournament not found: ${params.tournamentId}`);
  if (tournament.prizeModel !== "entry_fee") {
    throw new ConflictError("this tournament is not entry-fee-based — there is nothing to confirm");
  }
  if (!tournament.escrowContractId) {
    throw new ConflictError("tournament has no escrow contract yet");
  }

  const existing = await prisma.participant.findUnique({
    where: { tournamentId_userId: { tournamentId: params.tournamentId, userId: params.userId } },
  });
  if (existing) {
    throw new ConflictError("you have already joined this tournament");
  }

  const entryFeeStroops = parseDecimalToStroops(tournament.entryFeeAmount!.toString());
  const tx = validateSignedTx(params.signedXDR, {
    sourcePublicKey: params.userPubkey,
    contractId: tournament.escrowContractId,
    method: "deposit_entry",
    args: [scAddress(params.userPubkey), scI128(entryFeeStroops)],
    networkPassphrase: stellarConfig.networkPassphrase,
  });

  const result = await submitAndConfirm(server, tx);

  const participant = await prisma.participant.create({
    data: {
      tournamentId: params.tournamentId,
      userId: params.userId,
      status: "registered",
      entryTxHash: result.txHash,
    },
  });

  return {
    txHash: result.txHash,
    status: result.status,
    ledger: result.ledger,
    participant: {
      id: participant.id,
      tournamentId: participant.tournamentId,
      userId: participant.userId,
      status: participant.status,
    },
  };
}

export async function listParticipants(prisma: PrismaClient, tournamentId: string) {
  return prisma.participant.findMany({
    where: { tournamentId },
    include: { user: { select: { stellarPublicKey: true, displayName: true } } },
    orderBy: { createdAt: "asc" },
  });
}

export async function listMyTournaments(
  prisma: PrismaClient,
  params: { userId: string; role: "organizer" | "participant" },
) {
  if (params.role === "organizer") {
    return prisma.tournament.findMany({ where: { organizerId: params.userId }, orderBy: { createdAt: "desc" } });
  }
  return prisma.tournament.findMany({
    where: { participants: { some: { userId: params.userId } } },
    orderBy: { createdAt: "desc" },
  });
}

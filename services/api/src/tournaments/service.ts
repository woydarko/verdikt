import type { PrismaClient, PrizeModel } from "@prisma/client";
import type { rpc } from "@stellar/stellar-sdk";
import { Keypair } from "@stellar/stellar-sdk";
import type { StellarConfig } from "../stellar/config.js";
import {
  buildCreateContractTx,
  buildFundTx,
  buildInitTx,
  contractIdFromCreateResult,
} from "../stellar/escrowContract.js";
import {
  scAddress,
  scI128,
  signAndSubmit,
  submitAndConfirm,
  validateSignedTx,
} from "../stellar/txService.js";
import { isSupportedAssetCode, resolveAssetContractId, type SupportedAssetCode } from "./assets.js";
import { parseDecimalToStroops, stroopsToDecimalString } from "./decimal.js";
import { ConflictError, ForbiddenError, NotFoundError } from "./errors.js";
import type { PlatformConfig } from "./platformConfig.js";

export class TournamentValidationError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = "TournamentValidationError";
  }
}

export interface CreateTournamentInput {
  organizerId: string;
  organizerPubkey: string;
  title: string;
  game: string;
  maxParticipants: number;
  prizeModel: PrizeModel;
  entryFeeAmount?: string;
  asset: string;
  prizeSplits: number[];
  startTime: string;
  disputeWindowSecs?: number;
  committedAmount: string;
}

export interface CreateTournamentDeps {
  prisma: PrismaClient;
  server: rpc.Server;
  stellarConfig: StellarConfig;
  platformConfig: PlatformConfig;
  adminKeypair: Keypair;
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n >= 2 && (n & (n - 1)) === 0;
}

/**
 * Validates the request in full before any on-chain action — a deploy +
 * init pair costs real Testnet fees, so every check that can fail fast
 * server-side happens before either transaction is built.
 */
function validate(input: CreateTournamentInput): { assetCode: SupportedAssetCode } {
  if (!isPowerOfTwo(input.maxParticipants) || input.maxParticipants > 128) {
    throw new TournamentValidationError(
      "maxParticipants must be a power of two (single-elim bracket), 2-128",
      "INVALID_MAX_PARTICIPANTS",
    );
  }

  const splitSum = input.prizeSplits.reduce((sum, s) => sum + s, 0);
  if (input.prizeSplits.length === 0 || input.prizeSplits.some((s) => s <= 0) || splitSum !== 100) {
    throw new TournamentValidationError("prizeSplits must be positive integers summing to 100", "INVALID_PRIZE_SPLITS");
  }
  // MVP limitation (post-VK-18, see PRD 3.6): a single-elim bracket without a
  // 3rd-place playoff only ever produces a determinate rank 1 (final winner)
  // and rank 2 (final loser) — anything beyond that would require inventing
  // an undocumented tie-break rule to decide who gets paid, which is a
  // fund-safety question, not a UX one. Rejected here rather than left to
  // fail later at distribution time.
  if (input.prizeSplits.length > 2) {
    throw new TournamentValidationError(
      "prizeSplits supports at most 2 ranks for MVP (1st/2nd) — a single-elim bracket has no determinate rank beyond the final's winner and loser",
      "TOO_MANY_PRIZE_RANKS",
    );
  }

  if (!isSupportedAssetCode(input.asset)) {
    throw new TournamentValidationError(`unsupported asset: ${input.asset}`, "UNSUPPORTED_ASSET");
  }

  const committedAmount = parseDecimalToStroops(input.committedAmount);
  if (committedAmount <= 0n) {
    throw new TournamentValidationError("committedAmount must be positive", "INVALID_COMMITTED_AMOUNT");
  }

  if (input.prizeModel === "entry_fee") {
    if (!input.entryFeeAmount) {
      throw new TournamentValidationError(
        "entryFeeAmount is required when prizeModel is entry_fee",
        "MISSING_ENTRY_FEE_AMOUNT",
      );
    }
    const entryFee = parseDecimalToStroops(input.entryFeeAmount);
    const expectedTotal = entryFee * BigInt(input.maxParticipants);
    if (expectedTotal !== committedAmount) {
      throw new TournamentValidationError(
        `committedAmount (${input.committedAmount}) must equal entryFeeAmount * maxParticipants ` +
          `(${input.entryFeeAmount} * ${input.maxParticipants} = ${stroopsToDecimalString(expectedTotal)})`,
        "COMMITTED_AMOUNT_MISMATCH",
      );
    }
  }

  const startTime = new Date(input.startTime);
  if (Number.isNaN(startTime.getTime()) || startTime.getTime() <= Date.now()) {
    throw new TournamentValidationError("startTime must be a valid ISO date in the future", "INVALID_START_TIME");
  }

  return { assetCode: input.asset };
}

export interface SerializedTournament {
  id: string;
  title: string;
  game: string;
  maxParticipants: number;
  prizeModel: PrizeModel;
  entryFeeAmount: string | null;
  committedAmount: string;
  assetCode: string;
  prizeSplits: number[];
  escrowContractId: string | null;
  status: string;
  startTime: string | null;
  disputeWindowSecs: number;
}

/** Prisma's Decimal/Date/Json field types aren't directly JSON-response-shaped — normalizes them once, reused by create/list/detail. */
export function serializeTournament(tournament: {
  id: string;
  title: string;
  game: string;
  maxParticipants: number;
  prizeModel: PrizeModel;
  entryFeeAmount: { toString(): string } | null;
  committedAmount: { toString(): string };
  assetCode: string;
  prizeSplits: unknown;
  escrowContractId: string | null;
  status: string;
  startTime: Date | null;
  disputeWindowSecs: number;
}): SerializedTournament {
  return {
    id: tournament.id,
    title: tournament.title,
    game: tournament.game,
    maxParticipants: tournament.maxParticipants,
    prizeModel: tournament.prizeModel,
    entryFeeAmount: tournament.entryFeeAmount?.toString() ?? null,
    committedAmount: tournament.committedAmount.toString(),
    assetCode: tournament.assetCode,
    prizeSplits: tournament.prizeSplits as number[],
    escrowContractId: tournament.escrowContractId,
    status: tournament.status,
    startTime: tournament.startTime?.toISOString() ?? null,
    disputeWindowSecs: tournament.disputeWindowSecs,
  };
}

export interface CreateTournamentResult {
  tournament: SerializedTournament;
  funding: { unsignedXDR: string; network: string; summary: { operation: string; amount: string; contract: string } } | null;
}

/**
 * PRD 3.2: creates the tournament row, deploys a fresh escrow instance
 * (VK-10's per-tournament-instance pattern), and calls init() — all
 * backend-signed (deployer/admin actions per PRD 8.2, never the
 * organizer's signature). For ORGANIZER_FUNDED tournaments, also returns an
 * unsigned fund() transaction for the organizer to sign via
 * /fund/confirm; ENTRY_FEE tournaments fund incrementally through VK-13's
 * join flow instead, so nothing is returned to sign here.
 *
 * platform_fee_bps / fee_recipient come only from server-side
 * PlatformConfig (VK-7's fund-safety fix) — never from `input`, which has
 * no such fields at all.
 */
export async function createTournament(
  deps: CreateTournamentDeps,
  input: CreateTournamentInput,
): Promise<CreateTournamentResult> {
  const { assetCode } = validate(input);
  const { prisma, server, stellarConfig, platformConfig, adminKeypair } = deps;

  const assetContractId = resolveAssetContractId(assetCode, stellarConfig.networkPassphrase);
  const committedAmountStroops = parseDecimalToStroops(input.committedAmount);

  const createXdr = await buildCreateContractTx(stellarConfig, server, {
    deployerPublicKey: adminKeypair.publicKey(),
    wasmHash: platformConfig.escrowWasmHash,
  });
  const createResult = await signAndSubmit(server, createXdr, stellarConfig.networkPassphrase, adminKeypair);
  const escrowContractId = contractIdFromCreateResult(createResult.returnValue);

  const initXdr = await buildInitTx(stellarConfig, server, {
    contractId: escrowContractId,
    adminPublicKey: adminKeypair.publicKey(),
    organizerPublicKey: input.organizerPubkey,
    assetContractId,
    prizeSplits: input.prizeSplits,
    committedAmount: committedAmountStroops,
    platformFeeBps: platformConfig.platformFeeBps,
    feeRecipientPublicKey: platformConfig.feeRecipientPublicKey,
  });
  await signAndSubmit(server, initXdr, stellarConfig.networkPassphrase, adminKeypair);

  const tournament = await prisma.tournament.create({
    data: {
      organizerId: input.organizerId,
      title: input.title,
      game: input.game,
      maxParticipants: input.maxParticipants,
      prizeModel: input.prizeModel,
      entryFeeAmount: input.entryFeeAmount ?? null,
      committedAmount: input.committedAmount,
      assetCode,
      prizeSplits: input.prizeSplits,
      escrowContractId,
      status: "open",
      startTime: new Date(input.startTime),
      disputeWindowSecs: input.disputeWindowSecs ?? 1800,
    },
  });

  let funding: CreateTournamentResult["funding"] = null;
  if (input.prizeModel === "organizer_funded") {
    const fundXdr = await buildFundTx(stellarConfig, server, {
      contractId: escrowContractId,
      fromPublicKey: input.organizerPubkey,
      amount: committedAmountStroops,
    });
    funding = {
      unsignedXDR: fundXdr,
      network: "testnet",
      summary: {
        operation: "fund",
        amount: input.committedAmount,
        contract: escrowContractId,
      },
    };
  }

  return {
    tournament: serializeTournament(tournament),
    funding,
  };
}

export interface ListTournamentsParams {
  status?: string;
  game?: string;
  page: number;
  pageSize: number;
}

export async function listTournaments(prisma: PrismaClient, params: ListTournamentsParams) {
  const where = {
    ...(params.status ? { status: params.status as never } : {}),
    ...(params.game ? { game: params.game } : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.tournament.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
    }),
    prisma.tournament.count({ where }),
  ]);

  return {
    rows,
    meta: {
      page: params.page,
      pageSize: params.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
    },
  };
}

export async function getTournamentById(prisma: PrismaClient, id: string) {
  return prisma.tournament.findUnique({ where: { id } });
}

export interface ConfirmFundingDeps {
  prisma: PrismaClient;
  server: rpc.Server;
  stellarConfig: StellarConfig;
}

export interface ConfirmFundingResult {
  txHash: string;
  status: "SUCCESS";
  ledger: number;
}

/**
 * PRD 7.2: POST /tournaments/:id/fund/confirm — re-validates the
 * organizer's signed fund() transaction against exactly what was quoted at
 * create time (contract, method, organizer's own address, and the
 * tournament's stored committedAmount — never a value re-derived from the
 * request) before ever submitting it.
 */
export async function confirmFunding(
  deps: ConfirmFundingDeps,
  params: { tournamentId: string; callerId: string; callerPubkey: string; signedXDR: string },
): Promise<ConfirmFundingResult> {
  const { prisma, server, stellarConfig } = deps;

  const tournament = await prisma.tournament.findUnique({ where: { id: params.tournamentId } });
  if (!tournament) {
    throw new NotFoundError(`tournament not found: ${params.tournamentId}`);
  }
  if (tournament.organizerId !== params.callerId) {
    throw new ForbiddenError("only the tournament's organizer may confirm its funding transaction");
  }
  if (tournament.prizeModel !== "organizer_funded") {
    throw new ConflictError("this tournament is not organizer-funded — there is nothing to confirm");
  }
  if (!tournament.escrowContractId) {
    throw new ConflictError("tournament has no escrow contract yet");
  }

  const committedAmountStroops = parseDecimalToStroops(tournament.committedAmount.toString());

  const tx = validateSignedTx(params.signedXDR, {
    sourcePublicKey: params.callerPubkey,
    contractId: tournament.escrowContractId,
    method: "fund",
    args: [scAddress(params.callerPubkey), scI128(committedAmountStroops)],
    networkPassphrase: stellarConfig.networkPassphrase,
  });

  const result = await submitAndConfirm(server, tx);
  return { txHash: result.txHash, status: result.status, ledger: result.ledger };
}

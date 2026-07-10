import { beforeEach, describe, expect, it, vi } from "vitest";

const readEscrowState = vi.fn(
  async () => "Locked" as "Funding" | "Locked" | "DisputeHold" | "Distributable" | "Settled" | "Refunded",
);
const readPot = vi.fn(async () => 1010000000n); // decimal "101"
const buildSetWinnersTx = vi.fn(async () => "unsigned-set-winners-xdr");
const buildMarkDistributableTx = vi.fn(async () => "unsigned-mark-distributable-xdr");
const buildDistributeTx = vi.fn(async () => "unsigned-distribute-xdr");
vi.mock("../stellar/escrowContract.js", () => ({
  readEscrowState,
  readPot,
  buildSetWinnersTx,
  buildMarkDistributableTx,
  buildDistributeTx,
}));

const signAndSubmit = vi.fn(async () => ({ txHash: "a".repeat(64), status: "SUCCESS", ledger: 1 }));
const submitAndConfirm = vi.fn(async () => ({ txHash: "b".repeat(64), status: "SUCCESS", ledger: 2 }));
vi.mock("../stellar/txService.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../stellar/txService.js")>();
  return { ...actual, signAndSubmit, submitAndConfirm };
});

const { buildDistribution, confirmDistribution } = await import("./distribution.js");
const { stroopsToDecimalString } = await import("./decimal.js");
const { ConflictError, ForbiddenError } = await import("./errors.js");

function mkFinalMatch(overrides: Record<string, unknown> = {}) {
  return {
    id: "final-match",
    tournamentId: "tourn-1",
    nextMatchId: null,
    participantAId: "participant-a",
    participantBId: "participant-b",
    confirmedWinnerId: "participant-a",
    participantA: { id: "participant-a", user: { stellarPublicKey: "GWINNER0000000000000000000000000000000000000000000000" } },
    participantB: { id: "participant-b", user: { stellarPublicKey: "GRUNNERUP000000000000000000000000000000000000000000000" } },
    ...overrides,
  };
}

function mkTournament(overrides: Record<string, unknown> = {}) {
  return {
    id: "tourn-1",
    organizerId: "organizer-1",
    status: "completed",
    escrowContractId: "CESCROW000000000000000000000000000000000000000000000000",
    prizeSplits: [33, 67],
    ...overrides,
  };
}

function mkPrisma(
  params: {
    tournament?: unknown;
    finalMatch?: unknown;
    disputedMatch?: unknown;
    platformSettings?: unknown;
  } = {},
) {
  return {
    tournament: {
      findUnique: vi.fn(async () => ("tournament" in params ? params.tournament : mkTournament())),
    },
    match: {
      findFirst: vi.fn(async (args: { where: Record<string, unknown> }) => {
        if ("status" in args.where) {
          return "disputedMatch" in params ? params.disputedMatch : null;
        }
        return "finalMatch" in params ? params.finalMatch : mkFinalMatch();
      }),
    },
    platformSettings: {
      findUnique: vi.fn(async () =>
        "platformSettings" in params ? params.platformSettings : { distributionsPaused: false },
      ),
    },
  };
}

const deps = (prisma: unknown) => ({
  prisma: prisma as never,
  server: {} as never,
  stellarConfig: { networkPassphrase: "x" } as never,
  platformConfig: { platformFeeBps: 0, feeRecipientPublicKey: "GFEE0000000000000000000000000000000000000000000000000", escrowWasmHash: Buffer.alloc(32) },
  adminKeypair: { publicKey: () => "GADMIN00000000000000000000000000000000000000000000000" } as never,
});

describe("buildDistribution", () => {
  beforeEach(() => {
    readEscrowState.mockClear();
    readPot.mockClear();
    buildSetWinnersTx.mockClear();
    buildMarkDistributableTx.mockClear();
    buildDistributeTx.mockClear();
    signAndSubmit.mockClear();
    readEscrowState.mockResolvedValue("Locked");
    readPot.mockResolvedValue(1010000000n);
  });

  it("rejects distribution while the admin pause switch is on (VK-33)", async () => {
    const prisma = mkPrisma({ platformSettings: { distributionsPaused: true } });
    await expect(
      buildDistribution(deps(prisma), {
        tournamentId: "tourn-1",
        callerId: "organizer-1",
        callerPubkey: "GORG0000000000000000000000000000000000000000000000000",
      }),
    ).rejects.toThrow(ConflictError);
    expect(prisma.tournament.findUnique).not.toHaveBeenCalled();
  });

  it("proceeds normally when the pause row doesn't exist yet (upsert default is unpaused)", async () => {
    const prisma = mkPrisma({ platformSettings: null });
    await expect(
      buildDistribution(deps(prisma), {
        tournamentId: "tourn-1",
        callerId: "organizer-1",
        callerPubkey: "GORG0000000000000000000000000000000000000000000000000",
      }),
    ).resolves.toBeDefined();
  });

  it("rejects a caller who isn't the tournament's organizer", async () => {
    const prisma = mkPrisma();
    await expect(
      buildDistribution(deps(prisma), {
        tournamentId: "tourn-1",
        callerId: "some-stranger",
        callerPubkey: "GSTRANGER00000000000000000000000000000000000000000000",
      }),
    ).rejects.toThrow(ForbiddenError);
  });

  it("rejects a tournament that isn't completed yet", async () => {
    const prisma = mkPrisma({ tournament: mkTournament({ status: "in_progress" }) });
    await expect(
      buildDistribution(deps(prisma), {
        tournamentId: "tourn-1",
        callerId: "organizer-1",
        callerPubkey: "GORG0000000000000000000000000000000000000000000000000",
      }),
    ).rejects.toThrow(ConflictError);
  });

  it("rejects distribution while any match in the tournament is still disputed", async () => {
    const prisma = mkPrisma({ disputedMatch: { id: "other-match", status: "disputed" } });
    await expect(
      buildDistribution(deps(prisma), {
        tournamentId: "tourn-1",
        callerId: "organizer-1",
        callerPubkey: "GORG0000000000000000000000000000000000000000000000000",
      }),
    ).rejects.toThrow(ConflictError);
    expect(readEscrowState).not.toHaveBeenCalled();
  });

  it("rejects when the on-chain escrow is still in DisputeHold (defensive parity with the contract guard)", async () => {
    readEscrowState.mockResolvedValue("DisputeHold");
    const prisma = mkPrisma();
    await expect(
      buildDistribution(deps(prisma), {
        tournamentId: "tourn-1",
        callerId: "organizer-1",
        callerPubkey: "GORG0000000000000000000000000000000000000000000000000",
      }),
    ).rejects.toThrow(ConflictError);
  });

  it("rejects a tournament that has already been distributed (Settled)", async () => {
    readEscrowState.mockResolvedValue("Settled");
    const prisma = mkPrisma();
    await expect(
      buildDistribution(deps(prisma), {
        tournamentId: "tourn-1",
        callerId: "organizer-1",
        callerPubkey: "GORG0000000000000000000000000000000000000000000000000",
      }),
    ).rejects.toThrow(ConflictError);
  });

  it("runs set_winners + mark_distributable when the escrow is still Locked, then builds distribute()", async () => {
    const prisma = mkPrisma();
    const result = await buildDistribution(deps(prisma), {
      tournamentId: "tourn-1",
      callerId: "organizer-1",
      callerPubkey: "GORG0000000000000000000000000000000000000000000000000",
    });
    expect(buildSetWinnersTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        winnerPublicKeys: [
          "GWINNER0000000000000000000000000000000000000000000000",
          "GRUNNERUP000000000000000000000000000000000000000000000",
        ],
      }),
    );
    expect(buildMarkDistributableTx).toHaveBeenCalledTimes(1);
    expect(signAndSubmit).toHaveBeenCalledTimes(2);
    expect(buildDistributeTx).toHaveBeenCalledTimes(1);
    expect(result.unsignedXDR).toBe("unsigned-distribute-xdr");
  });

  it("skips set_winners/mark_distributable when the escrow is already Distributable", async () => {
    readEscrowState.mockResolvedValue("Distributable");
    const prisma = mkPrisma();
    await buildDistribution(deps(prisma), {
      tournamentId: "tourn-1",
      callerId: "organizer-1",
      callerPubkey: "GORG0000000000000000000000000000000000000000000000000",
    });
    expect(buildSetWinnersTx).not.toHaveBeenCalled();
    expect(buildMarkDistributableTx).not.toHaveBeenCalled();
    expect(signAndSubmit).not.toHaveBeenCalled();
    expect(buildDistributeTx).toHaveBeenCalledTimes(1);
  });

  it("only includes rank 2 (runner-up) when prizeSplits has a second entry", async () => {
    const prisma = mkPrisma({ tournament: mkTournament({ prizeSplits: [100] }) });
    const result = await buildDistribution(deps(prisma), {
      tournamentId: "tourn-1",
      callerId: "organizer-1",
      callerPubkey: "GORG0000000000000000000000000000000000000000000000000",
    });
    expect(result.summary.preview.lines).toHaveLength(1);
    expect(result.summary.preview.lines[0]!.winnerPublicKey).toBe(
      "GWINNER0000000000000000000000000000000000000000000000",
    );
  });

  it("computes the payout preview with the exact same math as the contract's distribute(), including dust-to-rank-1", async () => {
    // pot = 101 stroops, fee = 0 (platformFeeBps: 0 in deps()), splits [33, 67]:
    // payout0 = 101*33/100 = 33 (truncated), payout1 = 101*67/100 = 67 (truncated)
    // paidOut = 100, dust = 1, rank1 gets 33+1 = 34
    readPot.mockResolvedValue(101n);
    const prisma = mkPrisma();
    const result = await buildDistribution(deps(prisma), {
      tournamentId: "tourn-1",
      callerId: "organizer-1",
      callerPubkey: "GORG0000000000000000000000000000000000000000000000000",
    });
    expect(result.summary.preview.lines[0]).toMatchObject({
      rank: 1,
      splitPct: 33,
      gross: stroopsToDecimalString(34n),
    });
    expect(result.summary.preview.lines[1]).toMatchObject({
      rank: 2,
      splitPct: 67,
      gross: stroopsToDecimalString(67n),
    });
    expect(result.summary.preview.platformFee).toBe(stroopsToDecimalString(0n));
  });

  it("rejects when the final match has no confirmed winner yet", async () => {
    const prisma = mkPrisma({ finalMatch: mkFinalMatch({ confirmedWinnerId: null }) });
    await expect(
      buildDistribution(deps(prisma), {
        tournamentId: "tourn-1",
        callerId: "organizer-1",
        callerPubkey: "GORG0000000000000000000000000000000000000000000000000",
      }),
    ).rejects.toThrow(ConflictError);
  });
});

describe("confirmDistribution", () => {
  beforeEach(() => {
    submitAndConfirm.mockClear();
  });

  it("rejects a caller who isn't the tournament's organizer", async () => {
    const prisma = mkPrisma();
    await expect(
      confirmDistribution(
        { prisma: prisma as never, server: {} as never, stellarConfig: { networkPassphrase: "x" } as never },
        {
          tournamentId: "tourn-1",
          callerId: "some-stranger",
          callerPubkey: "GSTRANGER00000000000000000000000000000000000000000000",
          signedXDR: "irrelevant",
        },
      ),
    ).rejects.toThrow(ForbiddenError);
  });
});

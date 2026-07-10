import { beforeEach, describe, expect, it, vi } from "vitest";

const buildCreateContractTx = vi.fn(async () => "unsigned-create-xdr");
const buildInitTx = vi.fn(async () => "unsigned-init-xdr");
const buildFundTx = vi.fn(async () => "unsigned-fund-xdr");
const contractIdFromCreateResult = vi.fn(() => "CNEWCONTRACTID000000000000000000000000000000000000000000");
const signAndSubmit = vi.fn(async () => ({
  txHash: "a".repeat(64),
  status: "SUCCESS" as const,
  ledger: 1,
  returnValue: "CNEWCONTRACTID000000000000000000000000000000000000000000",
}));

vi.mock("../stellar/escrowContract.js", () => ({
  buildCreateContractTx,
  buildInitTx,
  buildFundTx,
  contractIdFromCreateResult,
}));
vi.mock("../stellar/txService.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../stellar/txService.js")>();
  return { ...actual, signAndSubmit };
});

const { createTournament, TournamentValidationError } = await import("./service.js");

const platformConfig = {
  platformFeeBps: 150,
  feeRecipientPublicKey: "GAREALFEERECIPIENT0000000000000000000000000000000000000",
  escrowWasmHash: Buffer.alloc(32),
};

function mkDeps() {
  const prisma = {
    tournament: {
      create: vi.fn(async (args: { data: Record<string, unknown> }) => ({
        id: "tournament-1",
        ...args.data,
        entryFeeAmount: args.data.entryFeeAmount ? { toString: () => String(args.data.entryFeeAmount) } : null,
        committedAmount: { toString: () => String(args.data.committedAmount) },
        startTime: args.data.startTime,
      })),
    },
  };
  return {
    prisma: prisma as never,
    server: {} as never,
    stellarConfig: { networkPassphrase: "Test SDF Network ; September 2015" } as never,
    platformConfig,
    adminKeypair: { publicKey: () => "GADMIN00000000000000000000000000000000000000000000000" } as never,
  };
}

const baseInput = {
  organizerId: "user-1",
  organizerPubkey: "GORGANIZER0000000000000000000000000000000000000000000",
  title: "Test Cup",
  game: "chess",
  maxParticipants: 8,
  prizeModel: "organizer_funded" as const,
  asset: "XLM",
  prizeSplits: [70, 30],
  startTime: new Date(Date.now() + 3600_000).toISOString(),
  committedAmount: "100",
};

describe("createTournament — validation", () => {
  beforeEach(() => {
    buildInitTx.mockClear();
  });

  it("rejects a non-power-of-two maxParticipants", async () => {
    await expect(createTournament(mkDeps(), { ...baseInput, maxParticipants: 7 })).rejects.toThrow(
      TournamentValidationError,
    );
  });

  it("rejects prizeSplits that don't sum to 100", async () => {
    await expect(
      createTournament(mkDeps(), { ...baseInput, prizeSplits: [70, 20] }),
    ).rejects.toThrow(TournamentValidationError);
  });

  it("rejects prizeSplits with more than 2 ranks (MVP limitation: no 3rd-place playoff, see PRD 3.6)", async () => {
    await expect(
      createTournament(mkDeps(), { ...baseInput, prizeSplits: [70, 20, 10] }),
    ).rejects.toThrow(TournamentValidationError);
  });

  it("rejects an unsupported asset code", async () => {
    await expect(createTournament(mkDeps(), { ...baseInput, asset: "USDC" })).rejects.toThrow(
      TournamentValidationError,
    );
  });

  it("rejects entry_fee tournaments whose committedAmount doesn't match entryFeeAmount * maxParticipants", async () => {
    await expect(
      createTournament(mkDeps(), {
        ...baseInput,
        prizeModel: "entry_fee",
        entryFeeAmount: "10",
        committedAmount: "70", // should be 10 * 8 = 80
      }),
    ).rejects.toThrow(TournamentValidationError);
  });

  it("accepts entry_fee tournaments whose committedAmount exactly matches entryFeeAmount * maxParticipants", async () => {
    const result = await createTournament(mkDeps(), {
      ...baseInput,
      prizeModel: "entry_fee",
      entryFeeAmount: "10",
      committedAmount: "80",
    });
    expect(result.funding).toBeNull(); // entry_fee tournaments have nothing to fund at create time
  });

  it("rejects a startTime in the past", async () => {
    await expect(
      createTournament(mkDeps(), { ...baseInput, startTime: new Date(Date.now() - 1000).toISOString() }),
    ).rejects.toThrow(TournamentValidationError);
  });
});

describe("createTournament — platform fee config cannot be overridden by the caller", () => {
  beforeEach(() => {
    buildInitTx.mockClear();
  });

  it("always builds init() with the server's own platformConfig values, even if the input object carries attacker-supplied fee fields", async () => {
    // CreateTournamentInput has no platformFeeBps/feeRecipient fields at all —
    // this simulates a bypass of that type safety (e.g. an unvalidated
    // JSON.parse merge upstream) to prove the *service layer itself* is safe
    // independent of the HTTP schema's additionalProperties:false, not just
    // relying on that one layer.
    const maliciousInput = {
      ...baseInput,
      platformFeeBps: 0, // attacker tries to zero the fee
      feeRecipient: "GATTACKER00000000000000000000000000000000000000000000000", // attacker tries to redirect it
    };

    await createTournament(mkDeps(), maliciousInput as never);

    expect(buildInitTx).toHaveBeenCalledTimes(1);
    const call = buildInitTx.mock.calls[0] as unknown as unknown[];
    const params = call[2] as { platformFeeBps: number; feeRecipientPublicKey: string };
    expect(params.platformFeeBps).toBe(platformConfig.platformFeeBps);
    expect(params.feeRecipientPublicKey).toBe(platformConfig.feeRecipientPublicKey);
  });
});

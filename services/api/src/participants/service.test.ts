import { beforeEach, describe, expect, it, vi } from "vitest";

const buildDepositEntryTx = vi.fn(async () => "unsigned-deposit-xdr");
vi.mock("../stellar/escrowContract.js", () => ({ buildDepositEntryTx }));

const { joinTournament, confirmJoin } = await import("./service.js");
const { ConflictError, NotFoundError } = await import("../tournaments/errors.js");

function mkTournament(overrides: Record<string, unknown> = {}) {
  return {
    id: "tournament-1",
    status: "open",
    maxParticipants: 4,
    prizeModel: "organizer_funded",
    entryFeeAmount: null as { toString(): string } | null,
    escrowContractId: "CESCROW000000000000000000000000000000000000000000000000",
    ...overrides,
  };
}

function mkPrisma(overrides: {
  tournament?: Record<string, unknown> | null;
  existingParticipant?: unknown;
  participantCount?: number;
} = {}) {
  return {
    tournament: {
      findUnique: vi.fn(async () => ("tournament" in overrides ? overrides.tournament : mkTournament())),
    },
    participant: {
      findUnique: vi.fn(async () => overrides.existingParticipant ?? null),
      count: vi.fn(async () => overrides.participantCount ?? 0),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => ({
        id: "participant-1",
        ...args.data,
      })),
    },
  };
}

const deps = (prisma: unknown) => ({ prisma: prisma as never, server: {} as never, stellarConfig: { networkPassphrase: "x" } as never });

describe("joinTournament", () => {
  beforeEach(() => buildDepositEntryTx.mockClear());

  it("registers directly for organizer_funded tournaments (no on-chain step)", async () => {
    const prisma = mkPrisma();
    const result = await joinTournament(deps(prisma), {
      tournamentId: "tournament-1",
      userId: "user-1",
      userPubkey: "GUSER0000000000000000000000000000000000000000000000000",
    });
    expect(result.participant).not.toBeNull();
    expect(result.funding).toBeNull();
    expect(buildDepositEntryTx).not.toHaveBeenCalled();
  });

  it("returns an unsigned deposit_entry tx for entry_fee tournaments, without creating a row yet", async () => {
    const prisma = mkPrisma({
      tournament: mkTournament({ prizeModel: "entry_fee", entryFeeAmount: { toString: () => "10" } }),
    });
    const result = await joinTournament(deps(prisma), {
      tournamentId: "tournament-1",
      userId: "user-1",
      userPubkey: "GUSER0000000000000000000000000000000000000000000000000",
    });
    expect(result.participant).toBeNull();
    expect(result.funding?.unsignedXDR).toBe("unsigned-deposit-xdr");
    expect(prisma.participant.create).not.toHaveBeenCalled();
  });

  it("rejects joining a tournament that isn't open", async () => {
    const prisma = mkPrisma({ tournament: mkTournament({ status: "draft" }) });
    await expect(
      joinTournament(deps(prisma), { tournamentId: "t", userId: "u", userPubkey: "G" }),
    ).rejects.toThrow(ConflictError);
  });

  it("rejects a second join from the same user", async () => {
    const prisma = mkPrisma({ existingParticipant: { id: "existing" } });
    await expect(
      joinTournament(deps(prisma), { tournamentId: "t", userId: "u", userPubkey: "G" }),
    ).rejects.toThrow(ConflictError);
  });

  it("rejects joining once maxParticipants is reached", async () => {
    const prisma = mkPrisma({ participantCount: 4 });
    await expect(
      joinTournament(deps(prisma), { tournamentId: "t", userId: "u", userPubkey: "G" }),
    ).rejects.toThrow(ConflictError);
  });

  it("throws NotFoundError for a missing tournament", async () => {
    const prisma = mkPrisma({ tournament: null });
    await expect(
      joinTournament(deps(prisma), { tournamentId: "missing", userId: "u", userPubkey: "G" }),
    ).rejects.toThrow(NotFoundError);
  });
});

describe("confirmJoin", () => {
  it("rejects confirming on an organizer_funded tournament (nothing to confirm)", async () => {
    const prisma = mkPrisma();
    await expect(
      confirmJoin(deps(prisma), { tournamentId: "t", userId: "u", userPubkey: "G", signedXDR: "x" }),
    ).rejects.toThrow(ConflictError);
  });

  it("rejects confirming twice for the same user", async () => {
    const prisma = mkPrisma({
      tournament: mkTournament({ prizeModel: "entry_fee", entryFeeAmount: { toString: () => "10" } }),
      existingParticipant: { id: "existing" },
    });
    await expect(
      confirmJoin(deps(prisma), { tournamentId: "t", userId: "u", userPubkey: "G", signedXDR: "x" }),
    ).rejects.toThrow(ConflictError);
  });
});

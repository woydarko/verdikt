import { beforeEach, describe, expect, it, vi } from "vitest";

const readEscrowState = vi.fn(async () => "Locked");
const buildSetDisputeHoldTx = vi.fn(async () => "unsigned-hold-xdr");
vi.mock("../stellar/escrowContract.js", () => ({ readEscrowState, buildSetDisputeHoldTx }));

const signAndSubmit = vi.fn(async () => ({ txHash: "a".repeat(64), status: "SUCCESS", ledger: 1 }));
vi.mock("../stellar/txService.js", () => ({ signAndSubmit }));

const { fileDispute, DisputeValidationError } = await import("./service.js");
const { ConflictError, ForbiddenError } = await import("../tournaments/errors.js");

function mkMatch(overrides: Record<string, unknown> = {}) {
  return {
    id: "match-1",
    status: "reported",
    participantAId: "participant-a",
    participantBId: "participant-b",
    reportedAt: new Date(),
    tournament: {
      disputeWindowSecs: 1800,
      escrowContractId: "CESCROW000000000000000000000000000000000000000000000000",
    },
    ...overrides,
  };
}

function mkPrisma(params: {
  match?: unknown;
  participantA?: unknown;
  participantB?: unknown;
} = {}) {
  const base = {
    match: {
      findUnique: vi.fn(async () => ("match" in params ? params.match : mkMatch())),
      update: vi.fn(async () => ({})),
    },
    participant: {
      findUnique: vi.fn(async (args: { where: { id: string } }) => {
        if (args.where.id === "participant-a") return "participantA" in params ? params.participantA : { userId: "user-a" };
        if (args.where.id === "participant-b") return "participantB" in params ? params.participantB : { userId: "user-b" };
        return null;
      }),
    },
    dispute: {
      create: vi.fn(async (args: { data: Record<string, unknown> }) => ({ id: "dispute-1", ...args.data })),
    },
  };
  return { ...base, $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(base)) };
}

const deps = (prisma: unknown) => ({
  prisma: prisma as never,
  server: {} as never,
  stellarConfig: { networkPassphrase: "x" } as never,
  adminKeypair: { publicKey: () => "GADMIN00000000000000000000000000000000000000000000000" } as never,
});

describe("fileDispute", () => {
  beforeEach(() => {
    readEscrowState.mockClear();
    buildSetDisputeHoldTx.mockClear();
    signAndSubmit.mockClear();
    readEscrowState.mockResolvedValue("Locked");
  });

  it("rejects a caller who isn't one of the match's two participants", async () => {
    const prisma = mkPrisma();
    await expect(
      fileDispute(deps(prisma), {
        matchId: "match-1",
        callerId: "some-stranger",
        reason: "cheating",
        evidenceUrls: ["https://example.com/proof.png"],
      }),
    ).rejects.toThrow(ForbiddenError);
  });

  it("rejects disputing a match that isn't in reported status", async () => {
    const prisma = mkPrisma({ match: mkMatch({ status: "pending" }) });
    await expect(
      fileDispute(deps(prisma), {
        matchId: "match-1",
        callerId: "user-a",
        reason: "cheating",
        evidenceUrls: ["https://example.com/proof.png"],
      }),
    ).rejects.toThrow(ConflictError);
  });

  it("rejects disputing after the dispute window has closed", async () => {
    const prisma = mkPrisma({
      match: mkMatch({
        reportedAt: new Date(Date.now() - 3600_000),
        tournament: { disputeWindowSecs: 60, escrowContractId: "C000000000000000000000000000000000000000000000000000000" },
      }),
    });
    await expect(
      fileDispute(deps(prisma), {
        matchId: "match-1",
        callerId: "user-a",
        reason: "cheating",
        evidenceUrls: ["https://example.com/proof.png"],
      }),
    ).rejects.toThrow(ConflictError);
  });

  it("rejects an empty reason or missing evidence", async () => {
    const prisma = mkPrisma();
    await expect(
      fileDispute(deps(prisma), { matchId: "match-1", callerId: "user-a", reason: "  ", evidenceUrls: ["x"] }),
    ).rejects.toThrow(DisputeValidationError);

    await expect(
      fileDispute(deps(prisma), { matchId: "match-1", callerId: "user-a", reason: "cheating", evidenceUrls: [] }),
    ).rejects.toThrow(DisputeValidationError);
  });

  it("calls set_dispute_hold(true) when the escrow is Locked, and files the dispute", async () => {
    const prisma = mkPrisma();
    const dispute = await fileDispute(deps(prisma), {
      matchId: "match-1",
      callerId: "user-b",
      reason: "cheating",
      evidenceUrls: ["https://example.com/proof.png"],
    });
    expect(buildSetDisputeHoldTx).toHaveBeenCalledTimes(1);
    expect(signAndSubmit).toHaveBeenCalledTimes(1);
    expect(dispute).toMatchObject({ matchId: "match-1", filedBy: "user-b" });
  });

  it("skips the on-chain call when the escrow is already in DisputeHold (a second match already disputed)", async () => {
    readEscrowState.mockResolvedValue("DisputeHold");
    const prisma = mkPrisma();
    await fileDispute(deps(prisma), {
      matchId: "match-1",
      callerId: "user-a",
      reason: "cheating",
      evidenceUrls: ["https://example.com/proof.png"],
    });
    expect(buildSetDisputeHoldTx).not.toHaveBeenCalled();
    expect(signAndSubmit).not.toHaveBeenCalled();
  });

  it("rejects if the escrow is in an unexpected state (neither Locked nor DisputeHold)", async () => {
    readEscrowState.mockResolvedValue("Funding");
    const prisma = mkPrisma();
    await expect(
      fileDispute(deps(prisma), {
        matchId: "match-1",
        callerId: "user-a",
        reason: "cheating",
        evidenceUrls: ["https://example.com/proof.png"],
      }),
    ).rejects.toThrow(ConflictError);
  });
});

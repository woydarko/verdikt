import { Keypair } from "@stellar/stellar-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

const testPubkey = Keypair.random().publicKey();

const readEscrowState = vi.fn(
  async () => "Locked" as "Funding" | "Locked" | "DisputeHold" | "Distributable" | "Settled" | "Refunded",
);
const buildRefundTx = vi.fn(async () => "unsigned-refund-xdr");
const buildClaimRefundTx = vi.fn(async () => "unsigned-claim-refund-xdr");
vi.mock("../stellar/escrowContract.js", () => ({ readEscrowState, buildRefundTx, buildClaimRefundTx }));

const signAndSubmit = vi.fn(async () => ({ txHash: "a".repeat(64), status: "SUCCESS", ledger: 1 }));
const submitAndConfirm = vi.fn(async () => ({ txHash: "b".repeat(64), status: "SUCCESS", ledger: 2 }));
const validateSignedTx = vi.fn(() => "fake-validated-tx");
vi.mock("../stellar/txService.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../stellar/txService.js")>();
  return { ...actual, signAndSubmit, submitAndConfirm, validateSignedTx };
});

const { cancelTournament, buildClaimRefund, confirmClaimRefund } = await import("./refund.js");
const { ConflictError, ForbiddenError } = await import("./errors.js");

function mkTournament(overrides: Record<string, unknown> = {}) {
  return {
    id: "tourn-1",
    title: "Test Cup",
    game: "chess",
    maxParticipants: 2,
    organizerId: "organizer-1",
    status: "open",
    prizeModel: "organizer_funded",
    entryFeeAmount: null,
    committedAmount: { toString: () => "20" },
    assetCode: "XLM",
    prizeSplits: [100],
    escrowContractId: "CESCROW000000000000000000000000000000000000000000000000",
    startTime: null,
    disputeWindowSecs: 1800,
    ...overrides,
  };
}

function mkPrisma(params: { tournament?: unknown; refundClaim?: unknown } = {}) {
  return {
    tournament: {
      findUnique: vi.fn(async () => ("tournament" in params ? params.tournament : mkTournament())),
      update: vi.fn(async (args: { data: Record<string, unknown> }) => ({ ...mkTournament(), ...args.data })),
    },
    refundClaim: {
      findUnique: vi.fn(async () => ("refundClaim" in params ? params.refundClaim : null)),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => ({ id: "claim-1", ...args.data })),
    },
  };
}

const deps = (prisma: unknown) => ({
  prisma: prisma as never,
  server: {} as never,
  stellarConfig: { networkPassphrase: "x" } as never,
  adminKeypair: { publicKey: () => "GADMIN00000000000000000000000000000000000000000000000" } as never,
});

describe("cancelTournament", () => {
  beforeEach(() => {
    readEscrowState.mockClear();
    buildRefundTx.mockClear();
    signAndSubmit.mockClear();
    readEscrowState.mockResolvedValue("Funding");
  });

  it("rejects cancelling a completed tournament", async () => {
    const prisma = mkPrisma({ tournament: mkTournament({ status: "completed" }) });
    await expect(
      cancelTournament(deps(prisma), { tournamentId: "tourn-1", callerId: "organizer-1", callerRole: "user" }),
    ).rejects.toThrow(ConflictError);
  });

  it("rejects cancelling an already-cancelled tournament", async () => {
    const prisma = mkPrisma({ tournament: mkTournament({ status: "cancelled" }) });
    await expect(
      cancelTournament(deps(prisma), { tournamentId: "tourn-1", callerId: "organizer-1", callerRole: "user" }),
    ).rejects.toThrow(ConflictError);
  });

  it("allows the organizer to cancel pre-start (draft/open)", async () => {
    const prisma = mkPrisma({ tournament: mkTournament({ status: "open" }) });
    const result = await cancelTournament(deps(prisma), {
      tournamentId: "tourn-1",
      callerId: "organizer-1",
      callerRole: "user",
    });
    expect(buildRefundTx).toHaveBeenCalledTimes(1);
    expect(signAndSubmit).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("cancelled");
  });

  it("rejects a non-organizer, non-admin caller pre-start", async () => {
    const prisma = mkPrisma({ tournament: mkTournament({ status: "open" }) });
    await expect(
      cancelTournament(deps(prisma), { tournamentId: "tourn-1", callerId: "some-stranger", callerRole: "user" }),
    ).rejects.toThrow(ForbiddenError);
  });

  it("rejects the organizer cancelling once the tournament is in_progress (post-start policy: admin-only)", async () => {
    const prisma = mkPrisma({ tournament: mkTournament({ status: "in_progress" }) });
    readEscrowState.mockResolvedValue("Locked");
    await expect(
      cancelTournament(deps(prisma), { tournamentId: "tourn-1", callerId: "organizer-1", callerRole: "user" }),
    ).rejects.toThrow(ForbiddenError);
  });

  it("allows an admin to cancel an in_progress tournament", async () => {
    const prisma = mkPrisma({ tournament: mkTournament({ status: "in_progress" }) });
    readEscrowState.mockResolvedValue("Locked");
    const result = await cancelTournament(deps(prisma), {
      tournamentId: "tourn-1",
      callerId: "some-admin",
      callerRole: "admin",
    });
    expect(result.status).toBe("cancelled");
  });

  it("rejects cancellation when the escrow is in an unsupported state (e.g. DisputeHold)", async () => {
    readEscrowState.mockResolvedValue("DisputeHold");
    const prisma = mkPrisma({ tournament: mkTournament({ status: "in_progress" }) });
    await expect(
      cancelTournament(deps(prisma), { tournamentId: "tourn-1", callerId: "some-admin", callerRole: "admin" }),
    ).rejects.toThrow(ConflictError);
  });
});

describe("buildClaimRefund", () => {
  beforeEach(() => {
    readEscrowState.mockClear();
    buildClaimRefundTx.mockClear();
    readEscrowState.mockResolvedValue("Refunded");
  });

  it("rejects when the caller has already claimed their refund", async () => {
    const prisma = mkPrisma({ refundClaim: { id: "existing-claim" } });
    await expect(
      buildClaimRefund(
        { prisma: prisma as never, server: {} as never, stellarConfig: { networkPassphrase: "x" } as never },
        { tournamentId: "tourn-1", callerId: "user-1", callerPubkey: testPubkey },
      ),
    ).rejects.toThrow(ConflictError);
    expect(buildClaimRefundTx).not.toHaveBeenCalled();
  });

  it("rejects when the escrow hasn't been opened for refund yet", async () => {
    readEscrowState.mockResolvedValue("Locked");
    const prisma = mkPrisma();
    await expect(
      buildClaimRefund(
        { prisma: prisma as never, server: {} as never, stellarConfig: { networkPassphrase: "x" } as never },
        { tournamentId: "tourn-1", callerId: "user-1", callerPubkey: testPubkey },
      ),
    ).rejects.toThrow(ConflictError);
  });

  it("builds the caller's own unsigned claim_refund() tx when eligible", async () => {
    const prisma = mkPrisma();
    const result = await buildClaimRefund(
      { prisma: prisma as never, server: {} as never, stellarConfig: { networkPassphrase: "x" } as never },
      { tournamentId: "tourn-1", callerId: "user-1", callerPubkey: testPubkey },
    );
    expect(buildClaimRefundTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ callerPublicKey: testPubkey }),
    );
    expect(result.unsignedXDR).toBe("unsigned-claim-refund-xdr");
  });
});

describe("confirmClaimRefund", () => {
  beforeEach(() => {
    submitAndConfirm.mockClear();
    validateSignedTx.mockClear();
  });

  it("re-validates the signed tx against the expected contract/method/source, submits it, and records a RefundClaim row", async () => {
    const prisma = mkPrisma();
    const result = await confirmClaimRefund(
      { prisma: prisma as never, server: {} as never, stellarConfig: { networkPassphrase: "x" } as never },
      {
        tournamentId: "tourn-1",
        callerId: "user-1",
        callerPubkey: testPubkey,
        signedXDR: "signed-xdr",
      },
    );
    expect(validateSignedTx).toHaveBeenCalledWith(
      "signed-xdr",
      expect.objectContaining({
        sourcePublicKey: testPubkey,
        method: "claim_refund",
      }),
    );
    expect(submitAndConfirm).toHaveBeenCalledTimes(1);
    expect(prisma.refundClaim.create).toHaveBeenCalledWith({
      data: { tournamentId: "tourn-1", userId: "user-1", txHash: "b".repeat(64) },
    });
    expect(result.status).toBe("SUCCESS");
  });
});

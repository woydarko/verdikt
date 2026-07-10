import { beforeEach, describe, expect, it, vi } from "vitest";

const readEscrowState = vi.fn(async () => "Locked");
const buildSetDisputeHoldTx = vi.fn(async () => "unsigned-hold-xdr");
vi.mock("../stellar/escrowContract.js", () => ({ readEscrowState, buildSetDisputeHoldTx }));

const signAndSubmit = vi.fn(async () => ({ txHash: "a".repeat(64), status: "SUCCESS", ledger: 1 }));
vi.mock("../stellar/txService.js", () => ({ signAndSubmit }));

const { fileDispute, resolveDispute, classifyVerdict, DisputeValidationError } = await import("./service.js");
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

describe("classifyVerdict", () => {
  const threshold = 0.85;

  it("auto-applies when confidence is above the threshold and no human review is needed", () => {
    expect(classifyVerdict({ confidence: 0.9, needsHumanReview: false }, threshold)).toBe("auto_apply");
  });

  it("auto-applies when confidence is exactly at the threshold (inclusive boundary)", () => {
    expect(classifyVerdict({ confidence: 0.85, needsHumanReview: false }, threshold)).toBe("auto_apply");
  });

  it("escalates when confidence is just below the threshold, even if needsHumanReview is false", () => {
    expect(classifyVerdict({ confidence: 0.84, needsHumanReview: false }, threshold)).toBe("escalate");
  });

  it("escalates when needsHumanReview is true, even at high confidence above the threshold", () => {
    expect(classifyVerdict({ confidence: 0.99, needsHumanReview: true }, threshold)).toBe("escalate");
  });

  it("escalates when both confidence is below threshold and needsHumanReview is true", () => {
    expect(classifyVerdict({ confidence: 0.5, needsHumanReview: true }, threshold)).toBe("escalate");
  });
});

describe("resolveDispute", () => {
  function mkDispute(overrides: Record<string, unknown> = {}) {
    return {
      id: "dispute-1",
      status: "ai_reviewed",
      aiRecommendedWinnerId: "participant-a",
      match: {
        id: "match-1",
        slot: 0,
        participantAId: "participant-a",
        participantBId: "participant-b",
        nextMatchId: null,
        tournamentId: "tourn-1",
        tournament: {
          escrowContractId: "CESCROW000000000000000000000000000000000000000000000000",
        },
      },
      ...overrides,
    };
  }

  function mkResolvePrisma(params: {
    dispute?: unknown;
    nextMatch?: unknown;
    stillDisputedMatch?: unknown;
  } = {}) {
    const base = {
      dispute: {
        findUnique: vi.fn(async () => ("dispute" in params ? params.dispute : mkDispute())),
        update: vi.fn(async (args: { data: Record<string, unknown> }) => ({ id: "dispute-1", ...args.data })),
        findUniqueOrThrow: vi.fn(async () => ({ id: "dispute-1", status: "resolved" })),
      },
      match: {
        update: vi.fn(async () => ({})),
        findUniqueOrThrow: vi.fn(async () => params.nextMatch ?? { id: "next-match", slot: 1 }),
        findFirst: vi.fn(async () => ("stillDisputedMatch" in params ? params.stillDisputedMatch : null)),
      },
      participant: {
        update: vi.fn(async () => ({})),
      },
      tournament: {
        update: vi.fn(async () => ({})),
      },
    };
    return { ...base, $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(base)) };
  }

  beforeEach(() => {
    readEscrowState.mockClear();
    buildSetDisputeHoldTx.mockClear();
    signAndSubmit.mockClear();
    readEscrowState.mockResolvedValue("DisputeHold");
  });

  it("rejects resolving a dispute that hasn't been AI-reviewed yet (still open)", async () => {
    const prisma = mkResolvePrisma({ dispute: mkDispute({ status: "open" }) });
    await expect(
      resolveDispute(deps(prisma), { disputeId: "dispute-1", callerId: "admin-1" }),
    ).rejects.toThrow(ConflictError);
  });

  it("rejects resolving a dispute that has already been resolved", async () => {
    const prisma = mkResolvePrisma({ dispute: mkDispute({ status: "resolved" }) });
    await expect(
      resolveDispute(deps(prisma), { disputeId: "dispute-1", callerId: "admin-1" }),
    ).rejects.toThrow(ConflictError);
  });

  it("requires an explicit winnerId for an escalated dispute — will not fall back to the AI recommendation", async () => {
    const prisma = mkResolvePrisma({ dispute: mkDispute({ status: "escalated" }) });
    await expect(
      resolveDispute(deps(prisma), { disputeId: "dispute-1", callerId: "admin-1" }),
    ).rejects.toThrow(DisputeValidationError);
  });

  it("resolves an escalated dispute when the admin provides an explicit winnerId", async () => {
    const prisma = mkResolvePrisma({ dispute: mkDispute({ status: "escalated" }) });
    const result = await resolveDispute(deps(prisma), {
      disputeId: "dispute-1",
      callerId: "admin-1",
      winnerId: "participant-b",
    });
    expect(prisma.match.update).toHaveBeenCalledWith({
      where: { id: "match-1" },
      data: { status: "resolved", confirmedWinnerId: "participant-b" },
    });
    expect(result).toBeDefined();
  });

  it("resolves an ai_reviewed dispute using the AI's recommendation when no override is given", async () => {
    const prisma = mkResolvePrisma({ dispute: mkDispute({ status: "ai_reviewed" }) });
    await resolveDispute(deps(prisma), { disputeId: "dispute-1", callerId: "admin-1" });
    expect(prisma.match.update).toHaveBeenCalledWith({
      where: { id: "match-1" },
      data: { status: "resolved", confirmedWinnerId: "participant-a" },
    });
  });

  it("lets an admin override the AI's recommendation on an ai_reviewed dispute", async () => {
    const prisma = mkResolvePrisma({ dispute: mkDispute({ status: "ai_reviewed" }) });
    await resolveDispute(deps(prisma), {
      disputeId: "dispute-1",
      callerId: "admin-1",
      winnerId: "participant-b",
    });
    expect(prisma.match.update).toHaveBeenCalledWith({
      where: { id: "match-1" },
      data: { status: "resolved", confirmedWinnerId: "participant-b" },
    });
  });

  it("rejects a winnerId that isn't one of the match's two participants", async () => {
    const prisma = mkResolvePrisma({ dispute: mkDispute({ status: "ai_reviewed" }) });
    await expect(
      resolveDispute(deps(prisma), {
        disputeId: "dispute-1",
        callerId: "admin-1",
        winnerId: "some-stranger",
      }),
    ).rejects.toThrow(DisputeValidationError);
  });

  it("clears the on-chain dispute guard when no other match in the tournament is still disputed", async () => {
    const prisma = mkResolvePrisma({ dispute: mkDispute({ status: "ai_reviewed" }) });
    await resolveDispute(deps(prisma), { disputeId: "dispute-1", callerId: "admin-1" });
    expect(buildSetDisputeHoldTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ flag: false }),
    );
    expect(signAndSubmit).toHaveBeenCalledTimes(1);
  });

  it("does NOT clear the on-chain dispute guard when another match in the tournament is still disputed", async () => {
    const prisma = mkResolvePrisma({
      dispute: mkDispute({ status: "ai_reviewed" }),
      stillDisputedMatch: { id: "other-match", status: "disputed" },
    });
    await resolveDispute(deps(prisma), { disputeId: "dispute-1", callerId: "admin-1" });
    expect(buildSetDisputeHoldTx).not.toHaveBeenCalled();
    expect(signAndSubmit).not.toHaveBeenCalled();
  });

  it("advances the winner into the next round's open slot instead of completing the tournament, when nextMatchId is set", async () => {
    const prisma = mkResolvePrisma({
      dispute: mkDispute({
        status: "ai_reviewed",
        match: {
          id: "match-1",
          slot: 0,
          participantAId: "participant-a",
          participantBId: "participant-b",
          nextMatchId: "match-2",
          tournamentId: "tourn-1",
          tournament: { escrowContractId: "CESCROW000000000000000000000000000000000000000000000000" },
        },
      }),
      nextMatch: { id: "match-2", slot: 1 },
    });
    await resolveDispute(deps(prisma), { disputeId: "dispute-1", callerId: "admin-1" });
    expect(prisma.match.update).toHaveBeenCalledWith({
      where: { id: "match-2" },
      data: { participantAId: "participant-a" },
    });
    expect(prisma.tournament.update).not.toHaveBeenCalled();
  });

  it("completes the tournament and marks the winner participant when this was the final (no nextMatchId)", async () => {
    const prisma = mkResolvePrisma({ dispute: mkDispute({ status: "ai_reviewed" }) });
    await resolveDispute(deps(prisma), { disputeId: "dispute-1", callerId: "admin-1" });
    expect(prisma.participant.update).toHaveBeenCalledWith({
      where: { id: "participant-a" },
      data: { status: "winner" },
    });
    expect(prisma.tournament.update).toHaveBeenCalledWith({
      where: { id: "tourn-1" },
      data: { status: "completed" },
    });
  });
});

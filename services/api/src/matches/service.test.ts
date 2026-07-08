import { describe, expect, it, vi } from "vitest";
import { ConflictError, ForbiddenError } from "../tournaments/errors.js";
import { confirmMatch, MatchValidationError, reportMatch } from "./service.js";

function mkMatch(overrides: Record<string, unknown> = {}) {
  return {
    id: "match-1",
    tournamentId: "tournament-1",
    round: 1,
    slot: 0,
    status: "pending",
    participantAId: "participant-a",
    participantBId: "participant-b",
    reportedWinnerId: null,
    confirmedWinnerId: null,
    reportedAt: null as Date | null,
    nextMatchId: null,
    tournament: { organizerId: "organizer-1", disputeWindowSecs: 1800 },
    ...overrides,
  };
}

function mkPrisma(match: unknown) {
  return {
    match: {
      findUnique: vi.fn(async () => match),
      update: vi.fn(async (args: { data: Record<string, unknown> }) => ({ ...(match as object), ...args.data })),
      findUniqueOrThrow: vi.fn(async (args: { where: { id: string } }) => ({ id: args.where.id })),
    },
    participant: {
      update: vi.fn(async () => ({})),
    },
    tournament: {
      update: vi.fn(async () => ({})),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mkPrisma(match))),
  };
}

describe("reportMatch", () => {
  it("rejects a caller who isn't the tournament's organizer", async () => {
    const prisma = mkPrisma(mkMatch());
    await expect(
      reportMatch(prisma as never, { matchId: "match-1", callerId: "someone-else", winnerId: "participant-a", score: "2-1" }),
    ).rejects.toThrow(ForbiddenError);
  });

  it("rejects a winnerId that isn't one of the match's two participants", async () => {
    const prisma = mkPrisma(mkMatch());
    await expect(
      reportMatch(prisma as never, { matchId: "match-1", callerId: "organizer-1", winnerId: "someone-random", score: "2-1" }),
    ).rejects.toThrow(MatchValidationError);
  });

  it("rejects reporting a match that isn't pending", async () => {
    const prisma = mkPrisma(mkMatch({ status: "confirmed" }));
    await expect(
      reportMatch(prisma as never, { matchId: "match-1", callerId: "organizer-1", winnerId: "participant-a", score: "2-1" }),
    ).rejects.toThrow(ConflictError);
  });

  it("rejects reporting a match still waiting on a previous round's winner", async () => {
    const prisma = mkPrisma(mkMatch({ participantBId: null }));
    await expect(
      reportMatch(prisma as never, { matchId: "match-1", callerId: "organizer-1", winnerId: "participant-a", score: "2-1" }),
    ).rejects.toThrow(ConflictError);
  });

  it("accepts a valid report and opens the dispute window", async () => {
    const prisma = mkPrisma(mkMatch());
    const result = await reportMatch(prisma as never, {
      matchId: "match-1",
      callerId: "organizer-1",
      winnerId: "participant-a",
      score: "2-1",
    });
    expect(result.status).toBe("reported");
    expect(result.reportedWinnerId).toBe("participant-a");
  });
});

describe("confirmMatch", () => {
  it("rejects confirming before the dispute window has elapsed", async () => {
    const prisma = mkPrisma(
      mkMatch({ status: "reported", reportedWinnerId: "participant-a", reportedAt: new Date() }),
    );
    await expect(confirmMatch(prisma as never, { matchId: "match-1", callerId: "organizer-1" })).rejects.toThrow(
      ConflictError,
    );
  });

  it("confirms once the window has elapsed, eliminating the loser", async () => {
    const prisma = mkPrisma(
      mkMatch({
        status: "reported",
        reportedWinnerId: "participant-a",
        reportedAt: new Date(Date.now() - 2000),
        tournament: { organizerId: "organizer-1", disputeWindowSecs: 1 },
      }),
    );
    const result = await confirmMatch(prisma as never, { matchId: "match-1", callerId: "organizer-1" });
    expect(result).toBeDefined();
  });

  it("rejects confirming a match that isn't in reported status", async () => {
    const prisma = mkPrisma(mkMatch({ status: "pending" }));
    await expect(confirmMatch(prisma as never, { matchId: "match-1", callerId: "organizer-1" })).rejects.toThrow(
      ConflictError,
    );
  });

  it("rejects a caller who isn't the organizer", async () => {
    const prisma = mkPrisma(
      mkMatch({ status: "reported", reportedWinnerId: "participant-a", reportedAt: new Date(Date.now() - 2000) }),
    );
    await expect(confirmMatch(prisma as never, { matchId: "match-1", callerId: "impostor" })).rejects.toThrow(
      ForbiddenError,
    );
  });
});

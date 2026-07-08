import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import type { AuthConfig } from "../auth/config.js";
import { requireAuth } from "../auth/middleware.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../tournaments/errors.js";
import { confirmMatch, getMatchById, MatchValidationError, reportMatch } from "./service.js";

export interface MatchesRouteDeps {
  prisma: PrismaClient;
  authConfig: AuthConfig;
}

function sendKnownError(reply: { code: (n: number) => { send: (b: unknown) => void } }, err: unknown): boolean {
  if (err instanceof MatchValidationError) {
    reply.code(400).send({ error: { code: err.code, message: err.message } });
    return true;
  }
  if (err instanceof NotFoundError) {
    reply.code(404).send({ error: { code: "NOT_FOUND", message: err.message } });
    return true;
  }
  if (err instanceof ForbiddenError) {
    reply.code(403).send({ error: { code: "FORBIDDEN", message: err.message } });
    return true;
  }
  if (err instanceof ConflictError) {
    reply.code(409).send({ error: { code: "CONFLICT", message: err.message } });
    return true;
  }
  return false;
}

const reportBodySchema = {
  type: "object",
  required: ["winnerId", "score"],
  additionalProperties: false,
  properties: {
    winnerId: { type: "string", minLength: 1 },
    score: { type: "string", minLength: 1, maxLength: 20 },
    evidenceUrl: { type: "string" },
  },
};

function serializeMatch(m: {
  id: string;
  tournamentId: string;
  round: number;
  slot: number;
  status: string;
  participantAId: string | null;
  participantBId: string | null;
  reportedWinnerId: string | null;
  confirmedWinnerId: string | null;
  score: string | null;
  evidenceUrl: string | null;
  reportedAt: Date | null;
  nextMatchId: string | null;
}) {
  return {
    id: m.id,
    tournamentId: m.tournamentId,
    round: m.round,
    slot: m.slot,
    status: m.status,
    participantAId: m.participantAId,
    participantBId: m.participantBId,
    reportedWinnerId: m.reportedWinnerId,
    confirmedWinnerId: m.confirmedWinnerId,
    score: m.score,
    evidenceUrl: m.evidenceUrl,
    reportedAt: m.reportedAt?.toISOString() ?? null,
    nextMatchId: m.nextMatchId,
  };
}

export function registerMatchesRoutes(app: FastifyInstance, deps: MatchesRouteDeps): void {
  const { prisma, authConfig } = deps;
  const auth = requireAuth(authConfig);

  app.post<{ Params: { id: string }; Body: { winnerId: string; score: string; evidenceUrl?: string } }>(
    "/matches/:id/report",
    { schema: { body: reportBodySchema }, preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      try {
        const match = await reportMatch(prisma, {
          matchId: req.params.id,
          callerId: req.user.sub,
          winnerId: req.body.winnerId,
          score: req.body.score,
          ...(req.body.evidenceUrl !== undefined ? { evidenceUrl: req.body.evidenceUrl } : {}),
        });
        return { data: serializeMatch(match) };
      } catch (err) {
        if (sendKnownError(reply, err)) return;
        throw err;
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    "/matches/:id/confirm",
    { preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      try {
        const match = await confirmMatch(prisma, { matchId: req.params.id, callerId: req.user.sub });
        return { data: serializeMatch(match) };
      } catch (err) {
        if (sendKnownError(reply, err)) return;
        throw err;
      }
    },
  );

  app.get<{ Params: { id: string } }>("/matches/:id", async (req, reply) => {
    const match = await getMatchById(prisma, req.params.id);
    if (!match) {
      reply.code(404).send({ error: { code: "NOT_FOUND", message: `match not found: ${req.params.id}` } });
      return;
    }
    return {
      data: {
        ...serializeMatch(match),
        participantA: match.participantA
          ? { id: match.participantA.id, pubkey: match.participantA.user.stellarPublicKey, displayName: match.participantA.user.displayName }
          : null,
        participantB: match.participantB
          ? { id: match.participantB.id, pubkey: match.participantB.user.stellarPublicKey, displayName: match.participantB.user.displayName }
          : null,
      },
    };
  });
}

import type { PrismaClient } from "@prisma/client";
import type { rpc } from "@stellar/stellar-sdk";
import { Keypair } from "@stellar/stellar-sdk";
import type { FastifyInstance } from "fastify";
import type { AuthConfig } from "../auth/config.js";
import { requireAuth } from "../auth/middleware.js";
import type { StellarConfig } from "../stellar/config.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../tournaments/errors.js";
import { closeRegistrationAndGenerateBracket } from "./service.js";

export interface BracketsRouteDeps {
  prisma: PrismaClient;
  server: rpc.Server;
  stellarConfig: StellarConfig;
  authConfig: AuthConfig;
}

function sendKnownError(reply: { code: (n: number) => { send: (b: unknown) => void } }, err: unknown): boolean {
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

export function registerBracketsRoutes(app: FastifyInstance, deps: BracketsRouteDeps): void {
  const { prisma, server, stellarConfig, authConfig } = deps;
  const adminKeypair = Keypair.fromSecret(process.env.STELLAR_BACKEND_SECRET!);
  const auth = requireAuth(authConfig);

  app.post<{ Params: { id: string } }>(
    "/tournaments/:id/close-registration",
    { preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      try {
        const result = await closeRegistrationAndGenerateBracket(
          { prisma, server, stellarConfig, adminKeypair },
          { tournamentId: req.params.id, callerId: req.user.sub },
        );
        return { data: result };
      } catch (err) {
        if (sendKnownError(reply, err)) return;
        throw err;
      }
    },
  );

  app.get<{ Params: { id: string } }>("/tournaments/:id/bracket", async (req, reply) => {
    const tournament = await prisma.tournament.findUnique({ where: { id: req.params.id } });
    if (!tournament) {
      reply.code(404).send({ error: { code: "NOT_FOUND", message: `tournament not found: ${req.params.id}` } });
      return;
    }
    const matches = await prisma.match.findMany({
      where: { tournamentId: req.params.id },
      include: {
        participantA: { include: { user: { select: { stellarPublicKey: true, displayName: true } } } },
        participantB: { include: { user: { select: { stellarPublicKey: true, displayName: true } } } },
        reportedWinner: { select: { id: true } },
        confirmedWinner: { select: { id: true } },
      },
      orderBy: [{ round: "asc" }, { slot: "asc" }],
    });

    return {
      data: matches.map((m) => ({
        id: m.id,
        round: m.round,
        slot: m.slot,
        status: m.status,
        nextMatchId: m.nextMatchId,
        participantA: m.participantA
          ? { id: m.participantA.id, pubkey: m.participantA.user.stellarPublicKey, displayName: m.participantA.user.displayName }
          : null,
        participantB: m.participantB
          ? { id: m.participantB.id, pubkey: m.participantB.user.stellarPublicKey, displayName: m.participantB.user.displayName }
          : null,
        reportedWinnerId: m.reportedWinner?.id ?? null,
        confirmedWinnerId: m.confirmedWinner?.id ?? null,
      })),
    };
  });
}

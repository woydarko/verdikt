import type { PrismaClient } from "@prisma/client";
import type { rpc } from "@stellar/stellar-sdk";
import type { FastifyInstance } from "fastify";
import type Redis from "ioredis";
import type { AuthConfig } from "../auth/config.js";
import { requireAuth } from "../auth/middleware.js";
import type { StellarConfig } from "../stellar/config.js";
import { TxValidationError } from "../stellar/txService.js";
import { withIdempotency } from "../tournaments/idempotency.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../tournaments/errors.js";
import { serializeTournament } from "../tournaments/service.js";
import {
  confirmJoin,
  joinTournament,
  listMyTournaments,
  listParticipants,
  ParticipationValidationError,
} from "./service.js";

export interface ParticipantsRouteDeps {
  prisma: PrismaClient;
  server: rpc.Server;
  stellarConfig: StellarConfig;
  authConfig: AuthConfig;
  redis: Redis;
}

function sendKnownError(reply: { code: (n: number) => { send: (b: unknown) => void } }, err: unknown): boolean {
  if (err instanceof ParticipationValidationError) {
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
  if (err instanceof TxValidationError) {
    reply.code(400).send({ error: { code: "TX_VALIDATION_FAILED", message: err.message } });
    return true;
  }
  return false;
}

const joinConfirmBodySchema = {
  type: "object",
  required: ["signedXDR", "idempotencyKey"],
  additionalProperties: false,
  properties: {
    signedXDR: { type: "string", minLength: 1 },
    idempotencyKey: { type: "string", minLength: 1 },
  },
};

export function registerParticipantsRoutes(app: FastifyInstance, deps: ParticipantsRouteDeps): void {
  const { prisma, server, stellarConfig, authConfig, redis } = deps;
  const auth = requireAuth(authConfig);

  app.post<{ Params: { id: string } }>(
    "/tournaments/:id/join",
    { preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      try {
        const result = await joinTournament(
          { prisma, server, stellarConfig },
          { tournamentId: req.params.id, userId: req.user.sub, userPubkey: req.user.pubkey },
        );
        reply.code(result.participant ? 201 : 200);
        return { data: result };
      } catch (err) {
        if (sendKnownError(reply, err)) return;
        throw err;
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { signedXDR: string; idempotencyKey: string } }>(
    "/tournaments/:id/join/confirm",
    { schema: { body: joinConfirmBodySchema }, preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      try {
        const result = await withIdempotency(
          redis,
          `join-confirm:${req.params.id}:${req.user.sub}`,
          req.body.idempotencyKey,
          () =>
            confirmJoin(
              { prisma, server, stellarConfig },
              {
                tournamentId: req.params.id,
                userId: req.user!.sub,
                userPubkey: req.user!.pubkey,
                signedXDR: req.body.signedXDR,
              },
            ),
        );
        return { data: result };
      } catch (err) {
        if (sendKnownError(reply, err)) return;
        throw err;
      }
    },
  );

  app.get<{ Params: { id: string } }>("/tournaments/:id/participants", async (req) => {
    const rows = await listParticipants(prisma, req.params.id);
    return {
      data: rows.map((p) => ({
        id: p.id,
        tournamentId: p.tournamentId,
        userId: p.userId,
        pubkey: p.user.stellarPublicKey,
        displayName: p.user.displayName,
        seed: p.seed,
        status: p.status,
      })),
    };
  });

  app.get<{ Querystring: { role?: string } }>(
    "/me/tournaments",
    { preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      const role = req.query.role === "organizer" ? "organizer" : "participant";
      const rows = await listMyTournaments(prisma, { userId: req.user.sub, role });
      return { data: rows.map(serializeTournament) };
    },
  );
}

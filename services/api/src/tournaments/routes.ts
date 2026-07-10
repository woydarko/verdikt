import type { PrismaClient } from "@prisma/client";
import type { rpc } from "@stellar/stellar-sdk";
import { Keypair } from "@stellar/stellar-sdk";
import type { FastifyInstance } from "fastify";
import type Redis from "ioredis";
import type { AuthConfig } from "../auth/config.js";
import { requireAuth } from "../auth/middleware.js";
import type { StellarConfig } from "../stellar/config.js";
import { TxValidationError } from "../stellar/txService.js";
import {
  confirmFunding,
  createTournament,
  getTournamentById,
  listTournaments,
  serializeTournament,
  TournamentValidationError,
} from "./service.js";
import { buildDistribution, confirmDistribution } from "./distribution.js";
import { buildClaimRefund, cancelTournament, confirmClaimRefund } from "./refund.js";
import { ConflictError, ForbiddenError, NotFoundError } from "./errors.js";
import { withIdempotency } from "./idempotency.js";
import type { PlatformConfig } from "./platformConfig.js";

export interface TournamentsRouteDeps {
  prisma: PrismaClient;
  server: rpc.Server;
  stellarConfig: StellarConfig;
  platformConfig: PlatformConfig;
  authConfig: AuthConfig;
  redis: Redis;
}

const createBodySchema = {
  type: "object",
  required: [
    "title",
    "game",
    "maxParticipants",
    "prizeModel",
    "asset",
    "prizeSplits",
    "startTime",
    "committedAmount",
  ],
  additionalProperties: false,
  properties: {
    title: { type: "string", minLength: 1, maxLength: 120 },
    game: { type: "string", minLength: 1, maxLength: 60 },
    maxParticipants: { type: "integer" },
    prizeModel: { type: "string", enum: ["organizer_funded", "entry_fee"] },
    entryFeeAmount: { type: "string" },
    asset: { type: "string" },
    prizeSplits: { type: "array", items: { type: "integer" }, minItems: 1 },
    startTime: { type: "string", format: "date-time" },
    disputeWindowSecs: { type: "integer", minimum: 1 },
    committedAmount: { type: "string" },
  },
};

const fundConfirmBodySchema = {
  type: "object",
  required: ["signedXDR", "idempotencyKey"],
  additionalProperties: false,
  properties: {
    signedXDR: { type: "string", minLength: 1 },
    idempotencyKey: { type: "string", minLength: 1 },
  },
};

function sendKnownError(reply: { code: (n: number) => { send: (b: unknown) => void } }, err: unknown): boolean {
  if (err instanceof TournamentValidationError) {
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

export function registerTournamentsRoutes(app: FastifyInstance, deps: TournamentsRouteDeps): void {
  const { prisma, server, stellarConfig, platformConfig, authConfig, redis } = deps;
  const adminKeypair = Keypair.fromSecret(process.env.STELLAR_BACKEND_SECRET!);
  const auth = requireAuth(authConfig);

  app.post<{
    Body: {
      title: string;
      game: string;
      maxParticipants: number;
      prizeModel: "organizer_funded" | "entry_fee";
      entryFeeAmount?: string;
      asset: string;
      prizeSplits: number[];
      startTime: string;
      disputeWindowSecs?: number;
      committedAmount: string;
    };
  }>(
    "/tournaments",
    { schema: { body: createBodySchema }, preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      try {
        const result = await createTournament(
          { prisma, server, stellarConfig, platformConfig, adminKeypair },
          {
            organizerId: req.user.sub,
            organizerPubkey: req.user.pubkey,
            title: req.body.title,
            game: req.body.game,
            maxParticipants: req.body.maxParticipants,
            prizeModel: req.body.prizeModel,
            asset: req.body.asset,
            prizeSplits: req.body.prizeSplits,
            startTime: req.body.startTime,
            committedAmount: req.body.committedAmount,
            ...(req.body.entryFeeAmount !== undefined ? { entryFeeAmount: req.body.entryFeeAmount } : {}),
            ...(req.body.disputeWindowSecs !== undefined ? { disputeWindowSecs: req.body.disputeWindowSecs } : {}),
          },
        );
        reply.code(201);
        return { data: result };
      } catch (err) {
        if (sendKnownError(reply, err)) return;
        throw err;
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { signedXDR: string; idempotencyKey: string } }>(
    "/tournaments/:id/fund/confirm",
    { schema: { body: fundConfirmBodySchema }, preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      try {
        const result = await withIdempotency(
          redis,
          `fund-confirm:${req.params.id}`,
          req.body.idempotencyKey,
          () =>
            confirmFunding(
              { prisma, server, stellarConfig },
              {
                tournamentId: req.params.id,
                callerId: req.user!.sub,
                callerPubkey: req.user!.pubkey,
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

  app.post<{ Params: { id: string } }>(
    "/tournaments/:id/distribute",
    { preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      try {
        const result = await buildDistribution(
          { prisma, server, stellarConfig, platformConfig, adminKeypair },
          { tournamentId: req.params.id, callerId: req.user.sub, callerPubkey: req.user.pubkey },
        );
        return { data: result };
      } catch (err) {
        if (sendKnownError(reply, err)) return;
        throw err;
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { signedXDR: string; idempotencyKey: string } }>(
    "/tournaments/:id/distribute/confirm",
    { schema: { body: fundConfirmBodySchema }, preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      try {
        const result = await withIdempotency(
          redis,
          `distribute-confirm:${req.params.id}`,
          req.body.idempotencyKey,
          () =>
            confirmDistribution(
              { prisma, server, stellarConfig },
              {
                tournamentId: req.params.id,
                callerId: req.user!.sub,
                callerPubkey: req.user!.pubkey,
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

  app.post<{ Params: { id: string } }>(
    "/tournaments/:id/cancel",
    { preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      try {
        const result = await cancelTournament(
          { prisma, server, stellarConfig, adminKeypair },
          { tournamentId: req.params.id, callerId: req.user.sub, callerRole: req.user.role },
        );
        return { data: result };
      } catch (err) {
        if (sendKnownError(reply, err)) return;
        throw err;
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    "/tournaments/:id/claim-refund",
    { preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      try {
        const result = await buildClaimRefund(
          { prisma, server, stellarConfig },
          { tournamentId: req.params.id, callerId: req.user.sub, callerPubkey: req.user.pubkey },
        );
        return { data: result };
      } catch (err) {
        if (sendKnownError(reply, err)) return;
        throw err;
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { signedXDR: string; idempotencyKey: string } }>(
    "/tournaments/:id/claim-refund/confirm",
    { schema: { body: fundConfirmBodySchema }, preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      try {
        const result = await withIdempotency(
          redis,
          `claim-refund-confirm:${req.params.id}:${req.user.sub}`,
          req.body.idempotencyKey,
          () =>
            confirmClaimRefund(
              { prisma, server, stellarConfig },
              {
                tournamentId: req.params.id,
                callerId: req.user!.sub,
                callerPubkey: req.user!.pubkey,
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

  app.get<{ Querystring: { status?: string; game?: string; page?: string; pageSize?: string } }>(
    "/tournaments",
    async (req) => {
      const page = Math.max(1, Number(req.query.page ?? 1));
      const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize ?? 20)));
      const { rows, meta } = await listTournaments(prisma, {
        page,
        pageSize,
        ...(req.query.status !== undefined ? { status: req.query.status } : {}),
        ...(req.query.game !== undefined ? { game: req.query.game } : {}),
      });
      return { data: rows.map(serializeTournament), meta };
    },
  );

  app.get<{ Params: { id: string } }>("/tournaments/:id", async (req, reply) => {
    const tournament = await getTournamentById(prisma, req.params.id);
    if (!tournament) {
      reply.code(404).send({ error: { code: "NOT_FOUND", message: `tournament not found: ${req.params.id}` } });
      return;
    }
    return { data: serializeTournament(tournament) };
  });
}

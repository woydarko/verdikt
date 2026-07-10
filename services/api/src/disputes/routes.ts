import type { PrismaClient } from "@prisma/client";
import type { rpc } from "@stellar/stellar-sdk";
import { Keypair } from "@stellar/stellar-sdk";
import type { FastifyInstance } from "fastify";
import type { AuthConfig } from "../auth/config.js";
import { requireAuth } from "../auth/middleware.js";
import type { StellarConfig } from "../stellar/config.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../tournaments/errors.js";
import { DisputeValidationError, fileDispute, getDisputeById } from "./service.js";

export interface DisputesRouteDeps {
  prisma: PrismaClient;
  server: rpc.Server;
  stellarConfig: StellarConfig;
  authConfig: AuthConfig;
}

function sendKnownError(reply: { code: (n: number) => { send: (b: unknown) => void } }, err: unknown): boolean {
  if (err instanceof DisputeValidationError) {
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

const disputeBodySchema = {
  type: "object",
  required: ["reason", "evidenceUrls"],
  additionalProperties: false,
  properties: {
    reason: { type: "string", minLength: 1 },
    evidenceUrls: { type: "array", items: { type: "string" }, minItems: 1 },
  },
};

function serializeDispute(d: {
  id: string;
  matchId: string;
  filedBy: string;
  reason: string;
  evidenceUrls: unknown;
  aiRecommendedWinnerId: string | null;
  aiConfidence: unknown;
  aiRationale: string | null;
  needsHumanReview: boolean;
  status: string;
  resolvedBy: string | null;
  createdAt: Date;
  resolvedAt: Date | null;
}) {
  return {
    id: d.id,
    matchId: d.matchId,
    filedBy: d.filedBy,
    reason: d.reason,
    evidenceUrls: d.evidenceUrls,
    aiRecommendedWinnerId: d.aiRecommendedWinnerId,
    aiConfidence: d.aiConfidence?.toString() ?? null,
    aiRationale: d.aiRationale,
    needsHumanReview: d.needsHumanReview,
    status: d.status,
    resolvedBy: d.resolvedBy,
    createdAt: d.createdAt.toISOString(),
    resolvedAt: d.resolvedAt?.toISOString() ?? null,
  };
}

export function registerDisputesRoutes(app: FastifyInstance, deps: DisputesRouteDeps): void {
  const { prisma, server, stellarConfig, authConfig } = deps;
  const adminKeypair = Keypair.fromSecret(process.env.STELLAR_BACKEND_SECRET!);
  const auth = requireAuth(authConfig);

  app.post<{ Params: { id: string }; Body: { reason: string; evidenceUrls: string[] } }>(
    "/matches/:id/dispute",
    { schema: { body: disputeBodySchema }, preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      try {
        const dispute = await fileDispute(
          { prisma, server, stellarConfig, adminKeypair },
          {
            matchId: req.params.id,
            callerId: req.user.sub,
            reason: req.body.reason,
            evidenceUrls: req.body.evidenceUrls,
          },
        );
        reply.code(201);
        return { data: serializeDispute(dispute) };
      } catch (err) {
        if (sendKnownError(reply, err)) return;
        throw err;
      }
    },
  );

  app.get<{ Params: { id: string } }>(
    "/disputes/:id",
    { preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      const dispute = await getDisputeById(prisma, req.params.id);
      if (!dispute) {
        reply.code(404).send({ error: { code: "NOT_FOUND", message: `dispute not found: ${req.params.id}` } });
        return;
      }
      return { data: serializeDispute(dispute) };
    },
  );
}

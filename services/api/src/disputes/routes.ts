import type { PrismaClient } from "@prisma/client";
import type { rpc } from "@stellar/stellar-sdk";
import { Keypair } from "@stellar/stellar-sdk";
import type { FastifyInstance } from "fastify";
import type { AuthConfig } from "../auth/config.js";
import { requireAuth } from "../auth/middleware.js";
import type { StellarConfig } from "../stellar/config.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../tournaments/errors.js";
import {
  DisputeValidationError,
  evaluateDispute,
  fileDispute,
  getDisputeById,
  getDisputesByTournament,
  resolveDispute,
} from "./service.js";
import type { AiConfig } from "./aiConfig.js";

export interface DisputesRouteDeps {
  prisma: PrismaClient;
  server: rpc.Server;
  stellarConfig: StellarConfig;
  authConfig: AuthConfig;
  aiConfig: AiConfig;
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

const resolveBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    winnerId: { type: "string" },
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
  const { prisma, server, stellarConfig, authConfig, aiConfig } = deps;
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

  app.post<{ Params: { id: string } }>(
    "/disputes/:id/evaluate",
    { preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      // PRD 7.5: Role system/admin — no service-account mechanism exists yet
      // (VK-38's observability/scheduling infra is unbuilt), so this is
      // gated to the admin role for now; a future scheduled caller can use
      // the same endpoint once that infra exists.
      if (req.user.role !== "admin") {
        return reply.code(403).send({ error: { code: "FORBIDDEN", message: "admin role required" } });
      }
      try {
        const dispute = await evaluateDispute(
          prisma,
          aiConfig.openRouterApiKey,
          aiConfig.model,
          aiConfig.confidenceThreshold,
          req.params.id,
        );
        return { data: serializeDispute(dispute) };
      } catch (err) {
        if (sendKnownError(reply, err)) return;
        throw err;
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { winnerId?: string } }>(
    "/disputes/:id/resolve",
    { schema: { body: resolveBodySchema }, preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      // Same fund-safety gate as /evaluate: this is the only path that turns
      // a verdict into a match/escrow state change, so it must always be an
      // explicit admin-authorized call, never something the AI's own output
      // can trigger on its own.
      if (req.user.role !== "admin") {
        return reply.code(403).send({ error: { code: "FORBIDDEN", message: "admin role required" } });
      }
      try {
        const dispute = await resolveDispute(
          { prisma, server, stellarConfig, adminKeypair },
          { disputeId: req.params.id, callerId: req.user.sub, winnerId: req.body.winnerId },
        );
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

  app.get<{ Params: { id: string } }>(
    "/tournaments/:id/disputes",
    { preHandler: auth },
    async (req, reply) => {
      if (!req.user) return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      const disputes = await getDisputesByTournament(prisma, req.params.id);
      return { data: disputes.map(serializeDispute) };
    },
  );
}

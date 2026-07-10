import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import type { AuthConfig } from "../auth/config.js";
import { requireAuth } from "../auth/middleware.js";
import { getPlatformSettings, listEscalatedDisputes, setDistributionsPaused } from "./service.js";

export interface AdminRouteDeps {
  prisma: PrismaClient;
  authConfig: AuthConfig;
}

const pauseBodySchema = {
  type: "object",
  required: ["paused"],
  additionalProperties: false,
  properties: {
    paused: { type: "boolean" },
  },
};

function serializeSettings(s: { distributionsPaused: boolean; updatedAt: Date; updatedBy: string | null }) {
  return {
    distributionsPaused: s.distributionsPaused,
    updatedAt: s.updatedAt.toISOString(),
    updatedBy: s.updatedBy,
  };
}

function serializeEscalatedDispute(d: {
  id: string;
  matchId: string;
  reason: string;
  status: string;
  aiRecommendedWinnerId: string | null;
  aiConfidence: unknown;
  aiRationale: string | null;
  createdAt: Date;
  match: {
    round: number;
    tournament: { id: string; title: string };
    participantA: { id: string; user: { stellarPublicKey: string; displayName: string | null } } | null;
    participantB: { id: string; user: { stellarPublicKey: string; displayName: string | null } } | null;
  };
}) {
  return {
    id: d.id,
    matchId: d.matchId,
    reason: d.reason,
    status: d.status,
    aiRecommendedWinnerId: d.aiRecommendedWinnerId,
    aiConfidence: d.aiConfidence?.toString() ?? null,
    aiRationale: d.aiRationale,
    createdAt: d.createdAt.toISOString(),
    tournamentId: d.match.tournament.id,
    tournamentTitle: d.match.tournament.title,
    round: d.match.round,
    participantA: d.match.participantA
      ? {
          id: d.match.participantA.id,
          pubkey: d.match.participantA.user.stellarPublicKey,
          displayName: d.match.participantA.user.displayName,
        }
      : null,
    participantB: d.match.participantB
      ? {
          id: d.match.participantB.id,
          pubkey: d.match.participantB.user.stellarPublicKey,
          displayName: d.match.participantB.user.displayName,
        }
      : null,
  };
}

/** PRD 5.12 (VK-33, reduced scope): admin-only escalation queue + platform pause switch. */
export function registerAdminRoutes(app: FastifyInstance, deps: AdminRouteDeps): void {
  const { prisma, authConfig } = deps;
  const auth = requireAuth(authConfig);

  function requireAdmin(req: { user?: { role: string } | null }, reply: { code: (n: number) => { send: (b: unknown) => void } }): boolean {
    if (!req.user) {
      reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "" } });
      return false;
    }
    if (req.user.role !== "admin") {
      reply.code(403).send({ error: { code: "FORBIDDEN", message: "admin role required" } });
      return false;
    }
    return true;
  }

  app.get("/admin/platform-settings", { preHandler: auth }, async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const settings = await getPlatformSettings(prisma);
    return { data: serializeSettings(settings) };
  });

  app.post<{ Body: { paused: boolean } }>(
    "/admin/platform-settings/pause",
    { schema: { body: pauseBodySchema }, preHandler: auth },
    async (req, reply) => {
      if (!requireAdmin(req, reply)) return;
      const settings = await setDistributionsPaused(prisma, {
        paused: req.body.paused,
        adminUserId: req.user!.sub,
      });
      return { data: serializeSettings(settings) };
    },
  );

  app.get("/admin/disputes/escalated", { preHandler: auth }, async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const disputes = await listEscalatedDisputes(prisma);
    return { data: disputes.map(serializeEscalatedDispute) };
  });
}

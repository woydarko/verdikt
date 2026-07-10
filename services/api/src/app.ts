import { PrismaClient } from "@prisma/client";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import { createSorobanServer, loadStellarConfig } from "./stellar/config.js";
import Fastify, { type FastifyInstance } from "fastify";
import Redis from "ioredis";
import { loadAuthConfig } from "./auth/config.js";
import { registerAuthRoutes } from "./auth/routes.js";
import { loadPlatformConfig } from "./tournaments/platformConfig.js";
import { registerTournamentsRoutes } from "./tournaments/routes.js";
import { registerParticipantsRoutes } from "./participants/routes.js";
import { registerBracketsRoutes } from "./brackets/routes.js";
import { registerMatchesRoutes } from "./matches/routes.js";
import { registerDisputesRoutes } from "./disputes/routes.js";
import { loadAiConfig } from "./disputes/aiConfig.js";
import { registerAdminRoutes } from "./admin/routes.js";

export interface AppDeps {
  redis?: Redis;
  prisma?: PrismaClient;
}

/** Builds the Fastify app (PRD Section 7: REST API at /api/v1). Routes beyond auth/tournaments land here as later tickets add them. */
export async function buildApp(deps: AppDeps = {}): Promise<FastifyInstance> {
  const config = loadAuthConfig();
  const stellarConfig = loadStellarConfig();
  const platformConfig = loadPlatformConfig();
  const aiConfig = loadAiConfig();
  const redis = deps.redis ?? new Redis(config.redisUrl);
  const prisma = deps.prisma ?? new PrismaClient();
  const server = createSorobanServer(stellarConfig);

  const app = Fastify({ logger: true });

  // CORS_ORIGIN was already read from .env.example but never actually wired
  // to a plugin — found live: the frontend's every request was silently
  // blocked by the browser (no Access-Control-Allow-Origin header at all),
  // curl worked fine since curl doesn't enforce CORS, which is why this had
  // gone unnoticed until an actual browser client existed (VK-25).
  await app.register(cors, {
    origin: process.env.CORS_ORIGIN ?? "http://localhost:5173",
  });

  await app.register(rateLimit, {
    global: false,
    redis,
  });

  app.register(
    async (instance) => {
      registerAuthRoutes(instance, { config, redis, prisma });
      registerTournamentsRoutes(instance, {
        prisma,
        server,
        stellarConfig,
        platformConfig,
        authConfig: config,
        redis,
      });
      registerParticipantsRoutes(instance, {
        prisma,
        server,
        stellarConfig,
        authConfig: config,
        redis,
      });
      registerBracketsRoutes(instance, { prisma, server, stellarConfig, authConfig: config });
      registerMatchesRoutes(instance, { prisma, authConfig: config });
      registerDisputesRoutes(instance, { prisma, server, stellarConfig, authConfig: config, aiConfig });
      registerAdminRoutes(instance, { prisma, authConfig: config });
    },
    { prefix: "/api/v1" },
  );

  app.addHook("onClose", async () => {
    await prisma.$disconnect();
    if (!deps.redis) redis.disconnect();
  });

  return app;
}

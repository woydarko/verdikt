import { PrismaClient } from "@prisma/client";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import Redis from "ioredis";
import { loadAuthConfig } from "./auth/config.js";
import { registerAuthRoutes } from "./auth/routes.js";

export interface AppDeps {
  redis?: Redis;
  prisma?: PrismaClient;
}

/** Builds the Fastify app (PRD Section 7: REST API at /api/v1). Routes beyond /auth land here as later tickets (VK-12+) add them. */
export async function buildApp(deps: AppDeps = {}): Promise<FastifyInstance> {
  const config = loadAuthConfig();
  const redis = deps.redis ?? new Redis(config.redisUrl);
  const prisma = deps.prisma ?? new PrismaClient();

  const app = Fastify({ logger: true });

  await app.register(rateLimit, {
    global: false,
    redis,
  });

  app.register(
    async (instance) => {
      registerAuthRoutes(instance, { config, redis, prisma });
    },
    { prefix: "/api/v1" },
  );

  app.addHook("onClose", async () => {
    await prisma.$disconnect();
    if (!deps.redis) redis.disconnect();
  });

  return app;
}

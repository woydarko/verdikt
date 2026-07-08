import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import type Redis from "ioredis";
import type { AuthConfig } from "./config.js";
import { buildAuthChallenge, verifySignedChallenge } from "./challenge.js";
import { AuthError } from "./errors.js";
import { consumeRefreshToken, issueRefreshToken, signAccessToken } from "./jwt.js";

export interface AuthRouteDeps {
  config: AuthConfig;
  redis: Redis;
  prisma: PrismaClient;
}

function sendAuthError(reply: { code: (n: number) => { send: (body: unknown) => void } }, err: unknown) {
  if (err instanceof AuthError) {
    reply.code(401).send({ error: { code: err.code, message: err.message } });
    return;
  }
  throw err;
}

/** PRD 7.1: GET /auth/challenge, POST /auth/verify, POST /auth/refresh — all public (None auth), rate-limited per Section 7.1. */
export function registerAuthRoutes(app: FastifyInstance, deps: AuthRouteDeps): void {
  const { config, redis, prisma } = deps;

  app.get<{ Querystring: { pubkey: string } }>(
    "/auth/challenge",
    {
      schema: {
        querystring: {
          type: "object",
          required: ["pubkey"],
          properties: { pubkey: { type: "string", minLength: 56, maxLength: 56 } },
          additionalProperties: false,
        },
      },
      config: {
        rateLimit: {
          max: 10,
          timeWindow: "1 minute",
          keyGenerator: (req: { query: unknown; ip: string }) =>
            (req.query as { pubkey?: string })?.pubkey ?? req.ip,
        },
      },
    },
    async (req, reply) => {
      try {
        const result = await buildAuthChallenge(config, redis, req.query.pubkey);
        return { data: result };
      } catch (err) {
        sendAuthError(reply, err);
      }
    },
  );

  app.post<{ Body: { pubkey: string; signedXDR: string } }>(
    "/auth/verify",
    {
      schema: {
        body: {
          type: "object",
          required: ["pubkey", "signedXDR"],
          properties: {
            pubkey: { type: "string", minLength: 56, maxLength: 56 },
            signedXDR: { type: "string", minLength: 1 },
          },
          additionalProperties: false,
        },
      },
      config: {
        rateLimit: {
          max: 10,
          timeWindow: "1 minute",
          keyGenerator: (req: { body: unknown; ip: string }) =>
            (req.body as { pubkey?: string })?.pubkey ?? req.ip,
        },
      },
    },
    async (req, reply) => {
      try {
        const pubkey = await verifySignedChallenge(
          config,
          redis,
          req.body.pubkey,
          req.body.signedXDR,
        );

        const user = await prisma.user.upsert({
          where: { stellarPublicKey: pubkey },
          update: {},
          create: { stellarPublicKey: pubkey },
        });

        const accessToken = signAccessToken(config, { sub: user.id, pubkey, role: user.role });
        const refreshToken = await issueRefreshToken(config, redis, user.id);

        return {
          data: {
            accessToken,
            refreshToken,
            expiresIn: config.jwtAccessTtlMin * 60,
            user: { id: user.id, pubkey: user.stellarPublicKey, role: user.role },
          },
        };
      } catch (err) {
        sendAuthError(reply, err);
      }
    },
  );

  app.post<{ Body: { refreshToken: string } }>(
    "/auth/refresh",
    {
      schema: {
        body: {
          type: "object",
          required: ["refreshToken"],
          properties: { refreshToken: { type: "string", minLength: 1 } },
          additionalProperties: false,
        },
      },
      config: {
        rateLimit: {
          max: 20,
          timeWindow: "1 minute",
          keyGenerator: (req: { body: unknown; ip: string }) =>
            (req.body as { refreshToken?: string })?.refreshToken ?? req.ip,
        },
      },
    },
    async (req, reply) => {
      try {
        const userId = await consumeRefreshToken(redis, req.body.refreshToken);
        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (!user) {
          throw new AuthError("user for this refresh token no longer exists", "USER_NOT_FOUND");
        }

        const accessToken = signAccessToken(config, {
          sub: user.id,
          pubkey: user.stellarPublicKey,
          role: user.role,
        });
        const newRefreshToken = await issueRefreshToken(config, redis, user.id);

        return {
          data: { accessToken, refreshToken: newRefreshToken, expiresIn: config.jwtAccessTtlMin * 60 },
        };
      } catch (err) {
        sendAuthError(reply, err);
      }
    },
  );
}

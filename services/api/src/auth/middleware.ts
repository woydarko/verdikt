import type { FastifyReply, FastifyRequest } from "fastify";
import type { AuthConfig } from "./config.js";
import { AuthError } from "./errors.js";
import { verifyAccessToken, type AccessTokenPayload } from "./jwt.js";

declare module "fastify" {
  interface FastifyRequest {
    user?: AccessTokenPayload;
  }
}

/** PRD 7: non-public endpoints require a valid JWT (Bearer token). Attaches req.user on success. */
export function requireAuth(config: AuthConfig) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : null;
    if (!token) {
      reply.code(401).send({ error: { code: "MISSING_TOKEN", message: "Authorization: Bearer <token> header is required" } });
      return reply;
    }
    try {
      req.user = verifyAccessToken(config, token);
    } catch (err) {
      const message = err instanceof AuthError ? err.message : "invalid or expired access token";
      reply.code(401).send({ error: { code: "INVALID_ACCESS_TOKEN", message } });
      return reply;
    }
  };
}

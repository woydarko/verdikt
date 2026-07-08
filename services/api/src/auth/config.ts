import { Keypair } from "@stellar/stellar-sdk";

export interface AuthConfig {
  jwtPrivateKey: string;
  jwtPublicKey: string;
  jwtAccessTtlMin: number;
  jwtRefreshTtlDays: number;
  redisUrl: string;
  serverKeypair: Keypair;
  homeDomain: string;
  webAuthDomain: string;
  challengeTtlSeconds: number;
  networkPassphrase: string;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  return {
    jwtPrivateKey: required(env, "JWT_PRIVATE_KEY").replace(/\\n/g, "\n"),
    jwtPublicKey: required(env, "JWT_PUBLIC_KEY").replace(/\\n/g, "\n"),
    jwtAccessTtlMin: Number(env.JWT_ACCESS_TTL_MIN ?? 15),
    jwtRefreshTtlDays: Number(env.JWT_REFRESH_TTL_DAYS ?? 30),
    redisUrl: required(env, "REDIS_URL"),
    // The backend's own signing key (PRD 4.2): only ever signs SEP-10
    // challenge transactions, which are never submitted to the network.
    // Deliberately not the escrow admin key — least privilege.
    serverKeypair: Keypair.fromSecret(required(env, "STELLAR_BACKEND_SECRET")),
    homeDomain: required(env, "AUTH_HOME_DOMAIN"),
    webAuthDomain: env.AUTH_WEB_AUTH_DOMAIN ?? required(env, "AUTH_HOME_DOMAIN"),
    challengeTtlSeconds: Number(env.AUTH_CHALLENGE_TTL_SECONDS ?? 300),
    networkPassphrase: required(env, "STELLAR_NETWORK_PASSPHRASE"),
  };
}

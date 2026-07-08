export interface IndexerConfig {
  databaseUrl: string;
  sorobanRpcUrl: string;
  pollIntervalMs: number;
}

export function loadIndexerConfig(env: NodeJS.ProcessEnv = process.env): IndexerConfig {
  const databaseUrl = env.DATABASE_URL;
  const sorobanRpcUrl = env.SOROBAN_RPC_URL;
  if (!databaseUrl || !sorobanRpcUrl) {
    throw new Error("Missing indexer config: DATABASE_URL and SOROBAN_RPC_URL must both be set");
  }
  return {
    databaseUrl,
    sorobanRpcUrl,
    pollIntervalMs: env.INDEXER_POLL_INTERVAL_MS ? Number(env.INDEXER_POLL_INTERVAL_MS) : 5000,
  };
}

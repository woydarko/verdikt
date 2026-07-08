import { rpc, Horizon } from "@stellar/stellar-sdk";

export interface StellarConfig {
  sorobanRpcUrl: string;
  horizonUrl: string;
  networkPassphrase: string;
}

export function loadStellarConfig(env: NodeJS.ProcessEnv = process.env): StellarConfig {
  const sorobanRpcUrl = env.SOROBAN_RPC_URL;
  const horizonUrl = env.HORIZON_URL;
  const networkPassphrase = env.STELLAR_NETWORK_PASSPHRASE;

  if (!sorobanRpcUrl || !horizonUrl || !networkPassphrase) {
    throw new Error(
      "Missing Stellar config: SOROBAN_RPC_URL, HORIZON_URL, and STELLAR_NETWORK_PASSPHRASE must all be set",
    );
  }

  return { sorobanRpcUrl, horizonUrl, networkPassphrase };
}

export function createSorobanServer(config: StellarConfig): rpc.Server {
  return new rpc.Server(config.sorobanRpcUrl);
}

export function createHorizonServer(config: StellarConfig): Horizon.Server {
  return new Horizon.Server(config.horizonUrl);
}

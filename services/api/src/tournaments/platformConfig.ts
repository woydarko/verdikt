/**
 * Server-side-only platform configuration: platform_fee_bps and
 * fee_recipient are immutable init() params specifically because VK-7 fixed
 * a real vulnerability where a caller-supplied fee/recipient let a
 * permissionless distribute() be redirected. Never read these from a
 * request body — only from here.
 */
export interface PlatformConfig {
  platformFeeBps: number;
  feeRecipientPublicKey: string;
  escrowWasmHash: Buffer;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

export function loadPlatformConfig(env: NodeJS.ProcessEnv = process.env): PlatformConfig {
  return {
    platformFeeBps: Number(required(env, "PLATFORM_FEE_BPS")),
    feeRecipientPublicKey: required(env, "PLATFORM_FEE_RECIPIENT"),
    escrowWasmHash: Buffer.from(required(env, "ESCROW_WASM_HASH"), "hex"),
  };
}

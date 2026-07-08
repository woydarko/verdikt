import { Asset } from "@stellar/stellar-sdk";

/**
 * PRD 7.2's POST /tournaments body has an `asset` field, but the Tournament
 * schema (VK-4) only stores a short `asset_code` (e.g. "XLM"), not a raw
 * contract address — and accepting an arbitrary client-supplied contract id
 * for `asset` would let a request point the escrow at a fake token that
 * merely mimics a real one. Treating `asset` as a server-validated code
 * resolved through this whitelist closes that off: only asset codes Verdikt
 * explicitly supports resolve to a contract id at all. MVP supports native
 * XLM only.
 */
const SUPPORTED_ASSET_CODES = ["XLM"] as const;
export type SupportedAssetCode = (typeof SUPPORTED_ASSET_CODES)[number];

export function isSupportedAssetCode(code: string): code is SupportedAssetCode {
  return (SUPPORTED_ASSET_CODES as readonly string[]).includes(code);
}

export function resolveAssetContractId(code: SupportedAssetCode, networkPassphrase: string): string {
  switch (code) {
    case "XLM":
      return Asset.native().contractId(networkPassphrase);
  }
}

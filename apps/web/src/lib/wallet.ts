import {
  StellarWalletsKit,
  WalletNetwork,
  allowAllModules,
  FREIGHTER_ID,
} from "@creit.tech/stellar-wallets-kit";

/**
 * Singleton Stellar Wallets Kit instance (Freighter/LOBSTR/Albedo/xBull —
 * PRD Section 2.1). Non-custodial: this module never touches a secret key,
 * only ever asks the browser wallet extension to sign. The connect-modal UI
 * and SEP-10 challenge flow themselves are implemented in VK-25.
 */
export const walletKit = new StellarWalletsKit({
  network: WalletNetwork.TESTNET,
  selectedWalletId: FREIGHTER_ID,
  modules: allowAllModules(),
});

export async function getConnectedAddress(): Promise<string> {
  const { address } = await walletKit.getAddress();
  return address;
}

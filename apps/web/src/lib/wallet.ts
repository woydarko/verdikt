import {
  StellarWalletsKit,
  WalletNetwork,
  FreighterModule,
  LobstrModule,
  AlbedoModule,
  xBullModule,
  FREIGHTER_ID,
  ALBEDO_ID,
  LOBSTR_ID,
  XBULL_ID,
} from "@creit.tech/stellar-wallets-kit";

/**
 * Singleton Stellar Wallets Kit instance, scoped to exactly the four
 * wallets PRD 5.2 names (Freighter/LOBSTR/Albedo/xBull) — NOT
 * allowAllModules(). Confirmed empirically (not assumed): allowAllModules()
 * pulls in HotWalletModule, whose @hot-wallet/sdk -> @near-js/crypto ->
 * randombytes dependency chain references Node's `global` (not `globalThis`,
 * not polyfilled by Vite's browser build), throwing a synchronous
 * ReferenceError at module-evaluation time that silently aborted the entire
 * React mount with an empty #root and no visible console error. Non-custodial
 * either way: this module never touches a secret key, only ever asks the
 * browser wallet extension to sign.
 */
export const walletKit = new StellarWalletsKit({
  network: WalletNetwork.TESTNET,
  selectedWalletId: FREIGHTER_ID,
  modules: [new FreighterModule(), new LobstrModule(), new AlbedoModule(), new xBullModule()],
});

export const PRD_WALLET_IDS = [FREIGHTER_ID, LOBSTR_ID, ALBEDO_ID, XBULL_ID] as const;

export async function getConnectedAddress(): Promise<string> {
  const { address } = await walletKit.getAddress();
  return address;
}

/** Signs a SEP-10 challenge transaction (PRD 3.1) — no funds move, signature only. */
export async function signChallenge(params: {
  xdr: string;
  networkPassphrase: string;
  address: string;
}): Promise<string> {
  const { signedTxXdr } = await walletKit.signTransaction(params.xdr, {
    networkPassphrase: params.networkPassphrase,
    address: params.address,
  });
  return signedTxXdr;
}

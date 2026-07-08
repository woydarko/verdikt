import { create } from "zustand";

export interface WalletState {
  publicKey: string | null;
  walletId: string | null;
  isConnecting: boolean;
  setConnecting: (isConnecting: boolean) => void;
  setConnected: (publicKey: string, walletId: string) => void;
  disconnect: () => void;
}

/**
 * Session/wallet state only. Auth (SEP-10 challenge + JWT, VK-5) and the
 * connect modal UI (VK-25) build on top of this store rather than owning
 * their own copy of wallet identity.
 */
export const useWalletStore = create<WalletState>((set) => ({
  publicKey: null,
  walletId: null,
  isConnecting: false,
  setConnecting: (isConnecting) => set({ isConnecting }),
  setConnected: (publicKey, walletId) => set({ publicKey, walletId, isConnecting: false }),
  disconnect: () => set({ publicKey: null, walletId: null, isConnecting: false }),
}));

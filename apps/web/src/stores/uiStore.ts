import { create } from "zustand";

export interface UiState {
  connectModalOpen: boolean;
  openConnectModal: () => void;
  setConnectModalOpen: (open: boolean) => void;
}

/** Lets any route prompt "connect your wallet to continue" without owning its own modal instance. */
export const useUiStore = create<UiState>((set) => ({
  connectModalOpen: false,
  openConnectModal: () => set({ connectModalOpen: true }),
  setConnectModalOpen: (open) => set({ connectModalOpen: open }),
}));

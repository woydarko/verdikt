import { create } from "zustand";
import { persist } from "zustand/middleware";

export interface AuthUser {
  id: string;
  pubkey: string;
  role: string;
}

export interface AuthState {
  accessToken: string | null;
  refreshToken: string | null;
  /** epoch ms the current accessToken expires at (server's expiresIn is seconds-from-issue). */
  accessTokenExpiresAt: number | null;
  user: AuthUser | null;
  setSession: (session: { accessToken: string; refreshToken: string; expiresIn: number; user: AuthUser }) => void;
  clearSession: () => void;
}

/**
 * PRD 3.1/7.1: JWT (15-min access) + refresh token session, tied to the
 * wallet identity in walletStore but kept separate — walletStore represents
 * "a wallet is selected," this represents "that wallet has a verified,
 * signed-challenge session." Only the refresh token + user are persisted;
 * the short-lived access token is deliberately not persisted across reloads
 * (re-derived via /auth/refresh on boot instead — see useAuth's bootstrap).
 */
export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      accessToken: null,
      refreshToken: null,
      accessTokenExpiresAt: null,
      user: null,
      setSession: ({ accessToken, refreshToken, expiresIn, user }) =>
        set({
          accessToken,
          refreshToken,
          accessTokenExpiresAt: Date.now() + expiresIn * 1000,
          user,
        }),
      clearSession: () =>
        set({ accessToken: null, refreshToken: null, accessTokenExpiresAt: null, user: null }),
    }),
    {
      name: "verdikt-auth",
      partialize: (state) => ({ refreshToken: state.refreshToken, user: state.user }),
    },
  ),
);

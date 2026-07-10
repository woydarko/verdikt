import { useCallback, useState } from "react";
import { apiFetch } from "@/lib/apiClient";
import { signChallenge, walletKit } from "@/lib/wallet";
import { useAuthStore, type AuthUser } from "@/stores/authStore";
import { useWalletStore } from "@/stores/walletStore";

export type ConnectStep = "idle" | "connecting" | "signing" | "verifying" | "error";

interface ChallengeResponse {
  transaction: string;
  networkPassphrase: string;
}

interface VerifyResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: AuthUser;
}

/**
 * PRD 3.1's full flow in one hook: select wallet → GET /auth/challenge →
 * sign in wallet (no funds move) → POST /auth/verify → session stored.
 * Kept separate from the wallet-selection UI so the modal component only
 * has to render state, not know the flow.
 */
export function useAuth() {
  const [step, setStep] = useState<ConnectStep>("idle");
  const [error, setError] = useState<string | null>(null);
  const setConnecting = useWalletStore((s) => s.setConnecting);
  const setConnected = useWalletStore((s) => s.setConnected);
  const setSession = useAuthStore((s) => s.setSession);

  const connect = useCallback(
    async (walletId: string) => {
      setError(null);
      try {
        setStep("connecting");
        setConnecting(true);
        walletKit.setWallet(walletId);
        const { address } = await walletKit.getAddress();

        const challenge = await apiFetch<ChallengeResponse>(
          `/auth/challenge?pubkey=${encodeURIComponent(address)}`,
          { auth: false },
        );

        setStep("signing");
        const signedXDR = await signChallenge({
          xdr: challenge.transaction,
          networkPassphrase: challenge.networkPassphrase,
          address,
        });

        setStep("verifying");
        const verified = await apiFetch<VerifyResponse>("/auth/verify", {
          method: "POST",
          auth: false,
          body: { pubkey: address, signedXDR },
        });

        setSession(verified);
        setConnected(address, walletId);
        setStep("idle");
        return true;
      } catch (err) {
        setConnecting(false);
        setStep("error");
        setError(err instanceof Error ? err.message : "Connection failed");
        return false;
      }
    },
    [setConnecting, setConnected, setSession],
  );

  const reset = useCallback(() => {
    setStep("idle");
    setError(null);
  }, []);

  return { step, error, connect, reset };
}

import { useEffect, useState } from "react";
import { Link, Route, Routes } from "react-router-dom";
import { Gavel } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConnectWalletModal } from "@/components/ConnectWalletModal";
import { apiFetch, ApiError } from "@/lib/apiClient";
import { walletKit } from "@/lib/wallet";
import { useAuthStore } from "@/stores/authStore";
import { useWalletStore } from "@/stores/walletStore";
import { LandingPage } from "@/routes/LandingPage";
import { CreateTournamentPage } from "@/routes/CreateTournamentPage";
import { TournamentDetailPage } from "@/routes/TournamentDetailPage";
import { MatchDetailPage } from "@/routes/MatchDetailPage";
import { ProfilePage } from "@/routes/ProfilePage";
import { AdminPage } from "@/routes/AdminPage";

interface RefreshResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

/**
 * On load, a persisted refresh token (see authStore's partialize) restores
 * the session without asking the user to re-sign — only the short-lived
 * access token was ever dropped on reload, not the refresh token.
 */
function useSessionBootstrap() {
  const refreshToken = useAuthStore((s) => s.refreshToken);
  const user = useAuthStore((s) => s.user);
  const setSession = useAuthStore((s) => s.setSession);
  const clearSession = useAuthStore((s) => s.clearSession);

  useEffect(() => {
    if (!refreshToken || !user) return;
    let cancelled = false;
    apiFetch<RefreshResponse>("/auth/refresh", {
      method: "POST",
      auth: false,
      body: { refreshToken },
    })
      .then((result) => {
        if (!cancelled) setSession({ ...result, user });
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError) clearSession();
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

function Header({ onConnectClick }: { onConnectClick: () => void }) {
  // authStore.user is the source of truth for "is there a verified session" —
  // walletStore additionally tracks the in-progress connect flow itself (see useAuth).
  const user = useAuthStore((s) => s.user);
  const clearSession = useAuthStore((s) => s.clearSession);
  const disconnectWallet = useWalletStore((s) => s.disconnect);

  async function handleClick() {
    if (user) {
      await walletKit.disconnect();
      disconnectWallet();
      clearSession();
      return;
    }
    onConnectClick();
  }

  return (
    <header className="border-b border-verdikt-navy-800">
      <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
        <Link to="/" className="flex items-center gap-2 text-verdikt-gold-400">
          <Gavel className="h-5 w-5" />
          <span className="font-semibold">Verdikt</span>
        </Link>
        <nav className="flex items-center gap-4 text-sm text-verdikt-ink-200">
          <Link to="/create">Create</Link>
          <Link to="/me">My Tournaments</Link>
          <Button size="sm" onClick={handleClick}>
            {user ? `${user.pubkey.slice(0, 4)}…${user.pubkey.slice(-4)}` : "Connect Wallet"}
          </Button>
        </nav>
      </div>
    </header>
  );
}

export function App() {
  const [connectOpen, setConnectOpen] = useState(false);
  useSessionBootstrap();

  return (
    <div className="min-h-screen">
      <Header onConnectClick={() => setConnectOpen(true)} />
      <ConnectWalletModal open={connectOpen} onOpenChange={setConnectOpen} />
      <main>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/create" element={<CreateTournamentPage />} />
          <Route path="/t/:id" element={<TournamentDetailPage />} />
          <Route path="/t/:id/m/:matchId" element={<MatchDetailPage />} />
          <Route path="/me" element={<ProfilePage />} />
          <Route path="/admin" element={<AdminPage />} />
        </Routes>
      </main>
    </div>
  );
}

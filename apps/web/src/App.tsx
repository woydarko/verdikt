import { useEffect } from "react";
import { Link, Route, Routes } from "react-router-dom";
import { Gavel } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConnectWalletModal } from "@/components/ConnectWalletModal";
import { apiFetch, ApiError } from "@/lib/apiClient";
import { walletKit } from "@/lib/wallet";
import { useAuthStore } from "@/stores/authStore";
import { useWalletStore } from "@/stores/walletStore";
import { useUiStore } from "@/stores/uiStore";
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

// Module-level, not component state: this bootstrap is conceptually
// "run once when the app boots," not tied to a component instance's
// render lifecycle. React StrictMode's dev-only mount->cleanup->mount
// double-invoke was firing two real /auth/refresh requests with the same
// (single-use, rotating) refresh token — confirmed live: the second
// call's 401 wiped out the session the first call had just successfully
// restored, even with a same-tick `cancelled` flag guard (the flag only
// stops the component from *acting* on a stale response, it doesn't
// stop the redundant network call from being sent at all). A guard that
// outlives the component's own mount/unmount churn is what's actually
// needed here.
let sessionBootstrapAttempted = false;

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
    if (sessionBootstrapAttempted) return;
    sessionBootstrapAttempted = true;

    apiFetch<RefreshResponse>("/auth/refresh", {
      method: "POST",
      auth: false,
      body: { refreshToken },
    })
      .then((result) => setSession({ ...result, user }))
      .catch((err) => {
        if (err instanceof ApiError) clearSession();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

function Header() {
  // authStore.user is the source of truth for "is there a verified session" —
  // walletStore additionally tracks the in-progress connect flow itself (see useAuth).
  const user = useAuthStore((s) => s.user);
  const clearSession = useAuthStore((s) => s.clearSession);
  const disconnectWallet = useWalletStore((s) => s.disconnect);
  const openConnectModal = useUiStore((s) => s.openConnectModal);

  async function handleClick() {
    if (user) {
      await walletKit.disconnect();
      disconnectWallet();
      clearSession();
      return;
    }
    openConnectModal();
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
  const connectModalOpen = useUiStore((s) => s.connectModalOpen);
  const setConnectModalOpen = useUiStore((s) => s.setConnectModalOpen);
  useSessionBootstrap();

  return (
    <div className="min-h-screen">
      <Header />
      <ConnectWalletModal open={connectModalOpen} onOpenChange={setConnectModalOpen} />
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

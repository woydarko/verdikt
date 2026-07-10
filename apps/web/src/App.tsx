import { Link, Route, Routes } from "react-router-dom";
import { Gavel } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConnectWalletModal } from "@/components/ConnectWalletModal";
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

// No separate "restore session on boot" effect: authStore persists the
// refresh token + user (see authStore's partialize), so on reload `user`
// is already populated but `accessToken` is null. The first auth-required
// call any page makes (e.g. GET /me/tournaments) gets a 401 for having no
// token, which apiClient's existing tryRefresh() already handles — same
// single-flight refresh-and-retry path as a normal token-expiry refresh.
// An earlier version of this file had a *second*, independent bootstrap
// effect that called /auth/refresh directly — confirmed live that it
// raced against tryRefresh()'s own refresh (both fired for the same
// initial page load, using the same single-use rotating refresh token),
// and whichever lost the race cleared the session that the winner had
// just restored. One mechanism, not two.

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

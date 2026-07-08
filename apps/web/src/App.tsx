import { Link, Route, Routes } from "react-router-dom";
import { Gavel } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useWalletStore } from "@/stores/walletStore";
import { LandingPage } from "@/routes/LandingPage";
import { CreateTournamentPage } from "@/routes/CreateTournamentPage";
import { TournamentDetailPage } from "@/routes/TournamentDetailPage";
import { MatchDetailPage } from "@/routes/MatchDetailPage";
import { ProfilePage } from "@/routes/ProfilePage";
import { AdminPage } from "@/routes/AdminPage";

function Header() {
  const publicKey = useWalletStore((s) => s.publicKey);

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
          {/* Wallet connect modal (PRD 5.2) wired up in VK-25. */}
          <Button size="sm">
            {publicKey ? `${publicKey.slice(0, 4)}…${publicKey.slice(-4)}` : "Connect Wallet"}
          </Button>
        </nav>
      </div>
    </header>
  );
}

export function App() {
  return (
    <div className="min-h-screen">
      <Header />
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

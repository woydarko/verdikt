import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { apiFetch } from "@/lib/apiClient";

interface TournamentListItem {
  id: string;
  title: string;
  game: string;
  maxParticipants: number;
  committedAmount: string;
  status: string;
}

function statusVariant(status: string): "default" | "outline" {
  return status === "completed" || status === "confirmed" ? "default" : "outline";
}

/** PRD 5.1 (minimal scope, VK-26): tournament list + navigation only — no filters/polish. */
export function LandingPage() {
  const tournamentsQuery = useQuery({
    queryKey: ["tournaments", "discover"],
    queryFn: () => apiFetch<TournamentListItem[]>("/tournaments?pageSize=50", { auth: false }),
  });
  const tournaments = tournamentsQuery.data ?? [];

  return (
    <section className="mx-auto max-w-5xl px-6 py-16">
      <h1 className="text-3xl font-semibold text-verdikt-gold-400">Fair verdicts, locked prizes.</h1>
      <p className="mt-3 max-w-2xl text-verdikt-ink-200">
        AI-moderated, escrow-secured esports tournaments on Stellar.
      </p>

      <h2 className="mt-10 mb-4 text-lg font-semibold text-verdikt-ink-50">Tournaments</h2>
      {tournamentsQuery.isLoading ? (
        <p className="text-verdikt-ink-200">Loading…</p>
      ) : tournamentsQuery.isError ? (
        <p className="text-verdikt-red-400">Failed to load tournaments.</p>
      ) : tournaments.length === 0 ? (
        <p className="text-verdikt-ink-200">No tournaments yet — be the first to create one.</p>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {tournaments.map((t) => (
            <Link
              key={t.id}
              to={`/t/${t.id}`}
              className="flex flex-col gap-2 rounded-md border border-verdikt-navy-700 p-4 hover:border-verdikt-gold-500"
            >
              <div className="flex items-center justify-between">
                <span className="font-medium text-verdikt-ink-50">{t.title}</span>
                <Badge variant={statusVariant(t.status)}>{t.status}</Badge>
              </div>
              <p className="text-sm text-verdikt-ink-200">{t.game}</p>
              <p className="text-sm text-verdikt-ink-200">
                Pot: <strong className="text-verdikt-ink-50">{t.committedAmount} XLM</strong> · Max{" "}
                {t.maxParticipants} players
              </p>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}

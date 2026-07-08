import { useParams } from "react-router-dom";

// Match Detail (PRD 5.6) — report/dispute actions, dispute window countdown. Built out in VK-29.
export function MatchDetailPage() {
  const { id, matchId } = useParams<{ id: string; matchId: string }>();
  return (
    <section className="mx-auto max-w-3xl px-6 py-16">
      <h1 className="text-2xl font-semibold text-verdikt-gold-400">
        Match {matchId} — Tournament {id}
      </h1>
    </section>
  );
}

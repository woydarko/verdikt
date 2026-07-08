import { useParams } from "react-router-dom";

// Tournament Detail (PRD 5.4) — pot, participants, bracket, tabs. Built out in VK-28/VK-29.
export function TournamentDetailPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <section className="mx-auto max-w-5xl px-6 py-16">
      <h1 className="text-2xl font-semibold text-verdikt-gold-400">Tournament {id}</h1>
    </section>
  );
}

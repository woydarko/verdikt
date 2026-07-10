import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, ApiError } from "@/lib/apiClient";
import { matchStatusClassName } from "@/lib/matchStatus";
import { useAuthStore } from "@/stores/authStore";
import { useUiStore } from "@/stores/uiStore";

interface MatchData {
  id: string;
  tournamentId: string;
  round: number;
  slot: number;
  status: string;
  reportedWinnerId: string | null;
  confirmedWinnerId: string | null;
  score: string | null;
  evidenceUrl: string | null;
  reportedAt: string | null;
  nextMatchId: string | null;
  participantA: { id: string; pubkey: string; displayName: string | null } | null;
  participantB: { id: string; pubkey: string; displayName: string | null } | null;
}
interface TournamentData {
  id: string;
  disputeWindowSecs: number;
}

function shortPubkey(pubkey: string): string {
  return `${pubkey.slice(0, 4)}…${pubkey.slice(-4)}`;
}

function participantLabel(p: { pubkey: string; displayName: string | null } | null): string {
  return p ? p.displayName ?? shortPubkey(p.pubkey) : "TBD";
}

function useCountdown(reportedAt: string | null, windowSecs: number): number | null {
  const [remaining, setRemaining] = useState<number | null>(null);
  useEffect(() => {
    if (!reportedAt) {
      setRemaining(null);
      return;
    }
    const deadline = new Date(reportedAt).getTime() + windowSecs * 1000;
    const tick = () => setRemaining(Math.max(0, Math.round((deadline - Date.now()) / 1000)));
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [reportedAt, windowSecs]);
  return remaining;
}

function isValidUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function formatCountdown(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/** PRD 5.6: view/act on a single match — report result (organizer), file dispute (participant, within window), dispute-window countdown. */
export function MatchDetailPage() {
  const { id, matchId } = useParams<{ id: string; matchId: string }>();
  const user = useAuthStore((s) => s.user);
  const openConnectModal = useUiStore((s) => s.openConnectModal);
  const queryClient = useQueryClient();

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reportWinnerId, setReportWinnerId] = useState("");
  const [reportScore, setReportScore] = useState("");
  const [reportEvidenceUrl, setReportEvidenceUrl] = useState("");
  const [disputeReason, setDisputeReason] = useState("");
  const [disputeEvidenceUrls, setDisputeEvidenceUrls] = useState("");
  const [showReportForm, setShowReportForm] = useState(false);
  const [showDisputeForm, setShowDisputeForm] = useState(false);

  const matchQuery = useQuery({
    queryKey: ["match", matchId],
    queryFn: () => apiFetch<MatchData>(`/matches/${matchId}`, { auth: false }),
    enabled: !!matchId,
  });
  const tournamentQuery = useQuery({
    queryKey: ["tournament", id],
    queryFn: () => apiFetch<TournamentData>(`/tournaments/${id}`, { auth: false }),
    enabled: !!id,
  });
  const myTournamentsQuery = useQuery({
    queryKey: ["my-tournaments", "organizer"],
    queryFn: () => apiFetch<{ id: string }[]>("/me/tournaments?role=organizer"),
    enabled: !!user,
  });

  const match = matchQuery.data;
  const disputeWindowSecs = tournamentQuery.data?.disputeWindowSecs ?? 1800;
  const remaining = useCountdown(match?.status === "reported" ? match.reportedAt : null, disputeWindowSecs);

  if (matchQuery.isLoading || tournamentQuery.isLoading) {
    return <section className="mx-auto max-w-2xl px-6 py-16 text-verdikt-ink-200">Loading…</section>;
  }
  if (matchQuery.isError || !match) {
    return (
      <section className="mx-auto max-w-2xl px-6 py-16">
        <p className="mb-4 text-verdikt-red-400">Failed to load match.</p>
        <Button onClick={() => matchQuery.refetch()}>Retry</Button>
      </section>
    );
  }

  const isOrganizer = !!myTournamentsQuery.data?.some((t) => t.id === match.tournamentId);
  const isParticipant =
    !!user && (match.participantA?.pubkey === user.pubkey || match.participantB?.pubkey === user.pubkey);
  const canReport = isOrganizer && match.status === "pending" && match.participantA && match.participantB;
  const canConfirm = isOrganizer && match.status === "reported" && remaining === 0;
  const canDispute = isParticipant && match.status === "reported" && (remaining ?? 0) > 0;

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: ["match", matchId] });
    queryClient.invalidateQueries({ queryKey: ["bracket", id] });
  }

  async function handleReport() {
    if (!user) return openConnectModal();
    setError(null);
    setBusy(true);
    try {
      await apiFetch(`/matches/${matchId}/report`, {
        method: "POST",
        body: {
          winnerId: reportWinnerId,
          score: reportScore,
          ...(reportEvidenceUrl ? { evidenceUrl: reportEvidenceUrl } : {}),
        },
      });
      setShowReportForm(false);
      invalidate();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to report result.");
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirm() {
    setError(null);
    setBusy(true);
    try {
      await apiFetch(`/matches/${matchId}/confirm`, { method: "POST" });
      invalidate();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to confirm result.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDispute() {
    if (!user) return openConnectModal();
    setError(null);
    const evidenceUrls = disputeEvidenceUrls
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const invalidUrl = evidenceUrls.find((u) => !isValidUrl(u));
    if (invalidUrl) {
      setError(`"${invalidUrl}" doesn't look like a valid link (must start with http:// or https://).`);
      return;
    }
    setBusy(true);
    try {
      await apiFetch(`/matches/${matchId}/dispute`, {
        method: "POST",
        body: { reason: disputeReason, evidenceUrls },
      });
      setShowDisputeForm(false);
      invalidate();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to file dispute.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mx-auto max-w-2xl px-6 py-12">
      <Link to={`/t/${id}`} className="mb-4 inline-block text-sm text-verdikt-gold-400 underline underline-offset-4">
        ← Back to tournament
      </Link>

      <div className="mb-6 rounded-md border border-verdikt-navy-700 bg-verdikt-navy-900 p-6">
        <div className="mb-2 flex items-center justify-between">
          <h1 className="text-lg font-semibold text-verdikt-gold-400">
            Round {match.round} — Match {match.slot + 1}
          </h1>
          <Badge variant="outline" className={matchStatusClassName(match.status)}>
            {match.status}
          </Badge>
        </div>
        <p className="text-xl">
          {participantLabel(match.participantA)} <span className="text-verdikt-ink-200">vs</span>{" "}
          {participantLabel(match.participantB)}
        </p>
        {match.score && <p className="mt-2 text-verdikt-ink-200">Score: {match.score}</p>}
        {match.evidenceUrl && (
          <a href={match.evidenceUrl} target="_blank" rel="noreferrer" className="mt-1 block text-sm text-verdikt-gold-400 underline">
            View evidence
          </a>
        )}
        {match.status === "reported" && remaining !== null && (
          <p className="mt-3 text-sm text-verdikt-amber-500">
            {remaining > 0 ? `Dispute window closes in ${formatCountdown(remaining)}` : "Dispute window closed"}
          </p>
        )}
      </div>

      {error && <p className="mb-4 text-sm text-verdikt-red-400">{error}</p>}

      <div className="flex flex-wrap gap-3">
        {canReport && !showReportForm && <Button onClick={() => setShowReportForm(true)}>Report Result</Button>}
        {canConfirm && (
          <Button onClick={handleConfirm} disabled={busy}>
            Confirm Result
          </Button>
        )}
        {canDispute && !showDisputeForm && (
          <Button variant="outline" onClick={() => setShowDisputeForm(true)}>
            File Dispute
          </Button>
        )}
      </div>

      {showReportForm && (
        <div className="mt-4 flex flex-col gap-3 rounded-md border border-verdikt-navy-700 p-4">
          <div className="grid gap-1.5">
            <Label>Winner</Label>
            <select
              value={reportWinnerId}
              onChange={(e) => setReportWinnerId(e.target.value)}
              className="h-10 rounded-md border border-verdikt-navy-700 bg-verdikt-navy-900 px-3 text-sm"
            >
              <option value="">Select winner…</option>
              {match.participantA && (
                <option value={match.participantA.id}>{participantLabel(match.participantA)}</option>
              )}
              {match.participantB && (
                <option value={match.participantB.id}>{participantLabel(match.participantB)}</option>
              )}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="score">Score</Label>
            <Input id="score" value={reportScore} onChange={(e) => setReportScore(e.target.value)} placeholder="2-0" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="evidenceUrl">Evidence URL (optional)</Label>
            <Input
              id="evidenceUrl"
              value={reportEvidenceUrl}
              onChange={(e) => setReportEvidenceUrl(e.target.value)}
              placeholder="https://..."
            />
            <p className="text-xs text-verdikt-ink-200">Paste a link to a VOD, screenshot, or scoreboard — direct upload isn't supported yet.</p>
          </div>
          <Button
            onClick={handleReport}
            disabled={busy || !reportWinnerId || !reportScore || (!!reportEvidenceUrl && !isValidUrl(reportEvidenceUrl))}
          >
            Submit Result
          </Button>
        </div>
      )}

      {showDisputeForm && (
        <div className="mt-4 flex flex-col gap-3 rounded-md border border-verdikt-navy-700 p-4">
          <div className="grid gap-1.5">
            <Label htmlFor="reason">Reason</Label>
            <Textarea id="reason" value={disputeReason} onChange={(e) => setDisputeReason(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="evidenceUrls">Evidence URLs (comma-separated)</Label>
            <Input
              id="evidenceUrls"
              value={disputeEvidenceUrls}
              onChange={(e) => setDisputeEvidenceUrls(e.target.value)}
              placeholder="https://imgur.com/... , https://drive.google.com/..."
            />
            <p className="text-xs text-verdikt-ink-200">
              Paste a link to your screenshot or video (Imgur, Google Drive, YouTube, etc.) — direct upload isn't
              supported yet.
            </p>
          </div>
          <Button onClick={handleDispute} disabled={busy || !disputeReason || !disputeEvidenceUrls}>
            Submit Dispute
          </Button>
        </div>
      )}
    </section>
  );
}

import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { TransactionBuilder, Transaction } from "@stellar/stellar-sdk";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiFetch, ApiError } from "@/lib/apiClient";
import { matchStatusClassName } from "@/lib/matchStatus";
import { walletKit } from "@/lib/wallet";
import { useAuthStore } from "@/stores/authStore";
import { useUiStore } from "@/stores/uiStore";

const NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";

interface TournamentData {
  id: string;
  title: string;
  game: string;
  maxParticipants: number;
  prizeModel: "organizer_funded" | "entry_fee";
  entryFeeAmount: string | null;
  committedAmount: string;
  assetCode: string;
  prizeSplits: number[];
  escrowContractId: string | null;
  status: string;
  startTime: string | null;
  disputeWindowSecs: number;
}
interface ParticipantData {
  id: string;
  userId: string;
  pubkey: string;
  displayName: string | null;
  seed: number | null;
  status: string;
}
interface MatchData {
  id: string;
  round: number;
  slot: number;
  status: string;
  nextMatchId: string | null;
  participantA: { id: string; pubkey: string; displayName: string | null } | null;
  participantB: { id: string; pubkey: string; displayName: string | null } | null;
  reportedWinnerId: string | null;
  confirmedWinnerId: string | null;
}
interface PayoutPreviewLine {
  rank: number;
  winnerPublicKey: string;
  splitPct: number;
  gross: string;
}
interface PayoutPreview {
  pot: string;
  platformFeeBps: number;
  platformFee: string;
  lines: PayoutPreviewLine[];
}
interface DisputeData {
  id: string;
  matchId: string;
  reason: string;
  status: string;
  aiRecommendedWinnerId: string | null;
  aiConfidence: string | null;
  aiRationale: string | null;
  needsHumanReview: boolean;
  createdAt: string;
  resolvedAt: string | null;
}

function participantLabel(p: { pubkey: string; displayName: string | null } | null | undefined): string {
  return p ? p.displayName ?? shortPubkey(p.pubkey) : "Unknown";
}

function statusVariant(status: string): "default" | "outline" {
  return status === "completed" || status === "confirmed" ? "default" : "outline";
}

function shortPubkey(pubkey: string): string {
  return `${pubkey.slice(0, 4)}…${pubkey.slice(-4)}`;
}

export function TournamentDetailPage() {
  const { id } = useParams<{ id: string }>();
  const user = useAuthStore((s) => s.user);
  const openConnectModal = useUiStore((s) => s.openConnectModal);
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionStep, setActionStep] = useState<
    | { kind: "idle" }
    | { kind: "busy"; label: string }
    | { kind: "review"; action: "join"; unsignedXDR: string; label: string }
    | { kind: "review"; action: "distribute"; unsignedXDR: string; label: string; preview: PayoutPreview }
    | { kind: "success"; action: "distribute"; txHash: string; preview: PayoutPreview }
  >({ kind: "idle" });
  const [resolveOverrides, setResolveOverrides] = useState<Record<string, string>>({});
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);

  const tournamentQuery = useQuery({
    queryKey: ["tournament", id],
    queryFn: () => apiFetch<TournamentData>(`/tournaments/${id}`, { auth: false }),
    enabled: !!id,
  });
  const participantsQuery = useQuery({
    queryKey: ["participants", id],
    queryFn: () => apiFetch<ParticipantData[]>(`/tournaments/${id}/participants`, { auth: false }),
    enabled: !!id,
  });
  const bracketQuery = useQuery({
    queryKey: ["bracket", id],
    queryFn: () => apiFetch<MatchData[]>(`/tournaments/${id}/bracket`, { auth: false }),
    enabled: !!id,
  });
  const disputesQuery = useQuery({
    queryKey: ["disputes", id],
    queryFn: () => apiFetch<DisputeData[]>(`/tournaments/${id}/disputes`),
    enabled: !!id && !!user,
  });
  const myTournamentsQuery = useQuery({
    queryKey: ["my-tournaments", "organizer"],
    queryFn: () => apiFetch<{ id: string }[]>("/me/tournaments?role=organizer"),
    enabled: !!user,
  });

  if (tournamentQuery.isLoading) {
    return <section className="mx-auto max-w-5xl px-6 py-16 text-verdikt-ink-200">Loading…</section>;
  }
  if (tournamentQuery.isError || !tournamentQuery.data) {
    return (
      <section className="mx-auto max-w-5xl px-6 py-16">
        <p className="mb-4 text-verdikt-red-400">Failed to load tournament.</p>
        <Button onClick={() => tournamentQuery.refetch()}>Retry</Button>
      </section>
    );
  }

  const tournament = tournamentQuery.data;
  const participants = participantsQuery.data ?? [];
  const matches = bracketQuery.data ?? [];
  const disputes = disputesQuery.data ?? [];
  const isOrganizer = !!myTournamentsQuery.data?.some((t) => t.id === tournament.id);
  const isParticipant = !!user && participants.some((p) => p.userId === user.id);
  const rounds = [...new Set(matches.map((m) => m.round))].sort((a, b) => a - b);

  function invalidateAll() {
    queryClient.invalidateQueries({ queryKey: ["tournament", id] });
    queryClient.invalidateQueries({ queryKey: ["participants", id] });
    queryClient.invalidateQueries({ queryKey: ["bracket", id] });
  }

  async function handleJoin() {
    if (!user) return openConnectModal();
    setActionError(null);
    setActionStep({ kind: "busy", label: "Joining…" });
    try {
      const result = await apiFetch<{ participant: unknown; funding: { unsignedXDR: string } | null }>(
        `/tournaments/${id}/join`,
        { method: "POST" },
      );
      if (result.funding) {
        setActionStep({
          kind: "review",
          action: "join",
          unsignedXDR: result.funding.unsignedXDR,
          label: `Deposit ${tournament.entryFeeAmount} XLM entry fee`,
        });
      } else {
        setActionStep({ kind: "idle" });
        invalidateAll();
      }
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Failed to join.");
      setActionStep({ kind: "idle" });
    }
  }

  async function handleSignReview() {
    if (actionStep.kind !== "review" || !user) return;
    setActionError(null);
    const step = actionStep;
    setActionStep({ kind: "busy", label: "Waiting for signature…" });
    try {
      const { signedTxXdr } = await walletKit.signTransaction(step.unsignedXDR, {
        networkPassphrase: NETWORK_PASSPHRASE,
        address: user.pubkey,
      });
      const tx = TransactionBuilder.fromXDR(signedTxXdr, NETWORK_PASSPHRASE) as Transaction;
      const path = step.action === "join" ? `/tournaments/${id}/join/confirm` : `/tournaments/${id}/distribute/confirm`;
      const result = await apiFetch<{ txHash: string }>(path, {
        method: "POST",
        body: { signedXDR: tx.toXDR(), idempotencyKey: crypto.randomUUID() },
      });
      if (step.action === "distribute") {
        setActionStep({ kind: "success", action: "distribute", txHash: result.txHash, preview: step.preview });
      } else {
        setActionStep({ kind: "idle" });
      }
      invalidateAll();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Signing failed.");
      setActionStep({ kind: "idle" });
    }
  }

  async function handleCloseRegistration() {
    setActionError(null);
    setActionStep({ kind: "busy", label: "Closing registration…" });
    try {
      await apiFetch(`/tournaments/${id}/close-registration`, { method: "POST" });
      setActionStep({ kind: "idle" });
      invalidateAll();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Failed to close registration.");
      setActionStep({ kind: "idle" });
    }
  }

  async function handleCancel() {
    setActionError(null);
    setActionStep({ kind: "busy", label: "Cancelling…" });
    try {
      await apiFetch(`/tournaments/${id}/cancel`, { method: "POST" });
      setActionStep({ kind: "idle" });
      invalidateAll();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Failed to cancel.");
      setActionStep({ kind: "idle" });
    }
  }

  async function handleDistribute() {
    setActionError(null);
    setActionStep({ kind: "busy", label: "Preparing payout…" });
    try {
      const result = await apiFetch<{
        unsignedXDR: string;
        summary: { preview: PayoutPreview };
      }>(`/tournaments/${id}/distribute`, { method: "POST" });
      setActionStep({
        kind: "review",
        action: "distribute",
        unsignedXDR: result.unsignedXDR,
        label: "Distribute prize pool to winners",
        preview: result.summary.preview,
      });
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Failed to prepare payout.");
      setActionStep({ kind: "idle" });
    }
  }

  async function handleResolveDispute(disputeId: string, status: string) {
    setResolveError(null);
    setResolvingId(disputeId);
    try {
      const winnerId = resolveOverrides[disputeId];
      if (status === "escalated" && !winnerId) {
        throw new Error("Select a winner to override this escalated dispute.");
      }
      await apiFetch(`/disputes/${disputeId}/resolve`, {
        method: "POST",
        body: winnerId ? { winnerId } : {},
      });
      queryClient.invalidateQueries({ queryKey: ["disputes", id] });
      invalidateAll();
    } catch (err) {
      setResolveError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Failed to resolve dispute.");
    } finally {
      setResolvingId(null);
    }
  }

  const canJoin = tournament.status === "open" && !isParticipant && !isOrganizer;
  const canCloseRegistration = isOrganizer && tournament.status === "open";
  const canCancel = isOrganizer && (tournament.status === "open" || tournament.status === "in_progress");
  const canDistribute = isOrganizer && tournament.status === "completed";

  return (
    <section className="mx-auto max-w-5xl px-6 py-12">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4 border-b border-verdikt-navy-800 pb-6">
        <div>
          <h1 className="text-2xl font-semibold text-verdikt-gold-400">{tournament.title}</h1>
          <p className="text-verdikt-ink-200">{tournament.game}</p>
        </div>
        <div className="flex flex-col items-end gap-2">
          <Badge variant={statusVariant(tournament.status)}>{tournament.status}</Badge>
          <p className="text-sm text-verdikt-ink-200">
            Pot: <strong className="text-verdikt-ink-50">{tournament.committedAmount} XLM</strong>
          </p>
          {tournament.escrowContractId && (
            <a
              href={`https://stellar.expert/explorer/testnet/contract/${tournament.escrowContractId}`}
              target="_blank"
              rel="noreferrer"
              className="text-xs text-verdikt-gold-400 underline underline-offset-4"
            >
              {shortPubkey(tournament.escrowContractId)} — verify on-chain
            </a>
          )}
        </div>
      </div>

      {actionStep.kind === "review" ? (
        <div className="mb-6 rounded-md border border-verdikt-navy-700 bg-verdikt-navy-900 p-4">
          <p className="mb-3 text-sm text-verdikt-ink-200">{actionStep.label}. No other funds move.</p>
          {actionStep.action === "distribute" && (
            <table className="mb-4 w-full text-sm">
              <thead>
                <tr className="border-b border-verdikt-navy-700 text-left text-verdikt-ink-200">
                  <th className="py-1 pr-4">Rank</th>
                  <th className="py-1 pr-4">Winner</th>
                  <th className="py-1 pr-4">Split</th>
                  <th className="py-1">Gross</th>
                </tr>
              </thead>
              <tbody>
                {actionStep.preview.lines.map((line) => (
                  <tr key={line.rank} className="border-b border-verdikt-navy-800">
                    <td className="py-1 pr-4">#{line.rank}</td>
                    <td className="py-1 pr-4">{shortPubkey(line.winnerPublicKey)}</td>
                    <td className="py-1 pr-4">{line.splitPct}%</td>
                    <td className="py-1">{line.gross} XLM</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={3} className="pt-2 text-verdikt-ink-200">
                    Platform fee ({actionStep.preview.platformFeeBps / 100}%)
                  </td>
                  <td className="pt-2">{actionStep.preview.platformFee} XLM</td>
                </tr>
              </tfoot>
            </table>
          )}
          {actionError && <p className="mb-3 text-sm text-verdikt-red-400">{actionError}</p>}
          <Button onClick={handleSignReview}>Sign in Wallet</Button>
        </div>
      ) : actionStep.kind === "success" ? (
        <div className="mb-6 rounded-md border border-verdikt-green-500 bg-verdikt-navy-900 p-4">
          <p className="mb-2 text-sm text-verdikt-green-500">Prize pool distributed.</p>
          <a
            href={`https://stellar.expert/explorer/testnet/tx/${actionStep.txHash}`}
            target="_blank"
            rel="noreferrer"
            className="text-xs text-verdikt-gold-400 underline underline-offset-4"
          >
            View transaction on Stellar Expert
          </a>
        </div>
      ) : (
        <div className="mb-6 flex flex-wrap items-center gap-3">
          {canJoin && <Button onClick={handleJoin}>Join Tournament</Button>}
          {canCloseRegistration && (
            <Button variant="outline" onClick={handleCloseRegistration}>
              Close Registration
            </Button>
          )}
          {canDistribute && <Button onClick={handleDistribute}>Distribute Prizes</Button>}
          {canCancel && (
            <Button variant="ghost" onClick={handleCancel}>
              Cancel Tournament
            </Button>
          )}
          {actionStep.kind === "busy" && (
            <span className="flex items-center gap-2 text-sm text-verdikt-ink-200">
              <Loader2 className="h-4 w-4 animate-spin" /> {actionStep.label}
            </span>
          )}
          {actionError && <p className="text-sm text-verdikt-red-400">{actionError}</p>}
        </div>
      )}

      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="bracket">Bracket</TabsTrigger>
          <TabsTrigger value="participants">Participants ({participants.length})</TabsTrigger>
          <TabsTrigger value="disputes">Disputes ({disputes.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="grid grid-cols-2 gap-4 pt-4 text-sm">
          <div className="rounded-md border border-verdikt-navy-700 p-4">
            <p className="text-verdikt-ink-200">Prize model</p>
            <p className="font-medium">{tournament.prizeModel === "entry_fee" ? "Entry fee" : "Organizer-funded"}</p>
          </div>
          <div className="rounded-md border border-verdikt-navy-700 p-4">
            <p className="text-verdikt-ink-200">Max participants</p>
            <p className="font-medium">{tournament.maxParticipants}</p>
          </div>
          <div className="rounded-md border border-verdikt-navy-700 p-4">
            <p className="text-verdikt-ink-200">Prize split</p>
            <p className="font-medium">{tournament.prizeSplits.join("% / ")}%</p>
          </div>
          <div className="rounded-md border border-verdikt-navy-700 p-4">
            <p className="text-verdikt-ink-200">Dispute window</p>
            <p className="font-medium">{Math.round(tournament.disputeWindowSecs / 60)} min</p>
          </div>
        </TabsContent>

        <TabsContent value="bracket" className="pt-4">
          {matches.length === 0 ? (
            <p className="text-verdikt-ink-200">Bracket not generated yet.</p>
          ) : (
            <div className="flex flex-col gap-6">
              {rounds.map((round) => (
                <div key={round}>
                  <h3 className="mb-2 text-sm font-semibold text-verdikt-ink-200">Round {round}</h3>
                  <div className="flex flex-col gap-2">
                    {matches
                      .filter((m) => m.round === round)
                      .map((m) => (
                        <Link
                          key={m.id}
                          to={`/t/${id}/m/${m.id}`}
                          className="flex items-center justify-between rounded-md border border-verdikt-navy-700 px-4 py-2 hover:border-verdikt-gold-500"
                        >
                          <span>
                            {m.participantA ? m.participantA.displayName ?? shortPubkey(m.participantA.pubkey) : "TBD"}
                            {" vs "}
                            {m.participantB ? m.participantB.displayName ?? shortPubkey(m.participantB.pubkey) : "TBD"}
                          </span>
                          <Badge variant="outline" className={matchStatusClassName(m.status)}>
                            {m.status}
                          </Badge>
                        </Link>
                      ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="participants" className="pt-4">
          {participants.length === 0 ? (
            <p className="text-verdikt-ink-200">No participants yet.</p>
          ) : (
            <div className="flex flex-col gap-2">
              {participants.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between rounded-md border border-verdikt-navy-700 px-4 py-2"
                >
                  <span>{p.displayName ?? shortPubkey(p.pubkey)}</span>
                  <Badge variant="outline">{p.status}</Badge>
                </div>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="disputes" className="pt-4">
          {!user ? (
            <p className="text-verdikt-ink-200">Connect your wallet to view disputes.</p>
          ) : disputes.length === 0 ? (
            <p className="text-verdikt-ink-200">No disputes filed.</p>
          ) : (
            <div className="flex flex-col gap-3">
              {resolveError && <p className="text-sm text-verdikt-red-400">{resolveError}</p>}
              {disputes.map((d) => {
                const match = matches.find((m) => m.id === d.matchId);
                const isResolvable = d.status === "ai_reviewed" || d.status === "escalated";
                const canAdminResolve = user.role === "admin" && isResolvable;
                return (
                  <div key={d.id} className="rounded-md border border-verdikt-navy-700 p-4">
                    <div className="mb-1 flex items-center justify-between">
                      <Badge variant="outline" className={matchStatusClassName(d.status)}>
                        {d.status}
                      </Badge>
                      {d.aiConfidence && (
                        <span className="text-xs text-verdikt-ink-200">AI confidence: {d.aiConfidence}</span>
                      )}
                    </div>
                    {match && (
                      <Link to={`/t/${id}/m/${match.id}`} className="text-xs text-verdikt-gold-400 underline">
                        Round {match.round}: {participantLabel(match.participantA)} vs {participantLabel(match.participantB)}
                      </Link>
                    )}
                    <p className="mt-2 text-sm">{d.reason}</p>
                    {d.aiRationale && (
                      <p className="mt-2 text-xs text-verdikt-ink-200">
                        AI recommends:{" "}
                        {d.aiRecommendedWinnerId === match?.participantA?.id
                          ? participantLabel(match?.participantA)
                          : d.aiRecommendedWinnerId === match?.participantB?.id
                            ? participantLabel(match?.participantB)
                            : "—"}{" "}
                        — {d.aiRationale}
                        {d.needsHumanReview && " (flagged for human review)"}
                      </p>
                    )}
                    {d.status === "resolved" && match?.confirmedWinnerId && (
                      <p className="mt-2 text-sm text-verdikt-green-500">
                        Final outcome:{" "}
                        {match.confirmedWinnerId === match.participantA?.id
                          ? participantLabel(match.participantA)
                          : participantLabel(match.participantB)}
                      </p>
                    )}
                    {canAdminResolve && match && (
                      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-verdikt-navy-800 pt-3">
                        {d.status === "escalated" && (
                          <select
                            value={resolveOverrides[d.id] ?? ""}
                            onChange={(e) => setResolveOverrides((prev) => ({ ...prev, [d.id]: e.target.value }))}
                            className="h-8 rounded-md border border-verdikt-navy-700 bg-verdikt-navy-900 px-2 text-xs"
                          >
                            <option value="">Override winner…</option>
                            {match.participantA && (
                              <option value={match.participantA.id}>{participantLabel(match.participantA)}</option>
                            )}
                            {match.participantB && (
                              <option value={match.participantB.id}>{participantLabel(match.participantB)}</option>
                            )}
                          </select>
                        )}
                        <Button
                          size="sm"
                          disabled={resolvingId === d.id}
                          onClick={() => handleResolveDispute(d.id, d.status)}
                        >
                          {d.status === "escalated" ? "Override & Resolve" : "Confirm AI Verdict"}
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}

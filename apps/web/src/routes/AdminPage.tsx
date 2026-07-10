import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiFetch, ApiError } from "@/lib/apiClient";
import { useAuthStore } from "@/stores/authStore";

interface PlatformSettings {
  distributionsPaused: boolean;
  updatedAt: string;
  updatedBy: string | null;
}

interface EscalatedDispute {
  id: string;
  matchId: string;
  reason: string;
  status: string;
  aiRecommendedWinnerId: string | null;
  aiConfidence: string | null;
  aiRationale: string | null;
  createdAt: string;
  tournamentId: string;
  tournamentTitle: string;
  round: number;
  participantA: { id: string; pubkey: string; displayName: string | null } | null;
  participantB: { id: string; pubkey: string; displayName: string | null } | null;
}

function shortPubkey(pubkey: string): string {
  return `${pubkey.slice(0, 4)}…${pubkey.slice(-4)}`;
}

function participantLabel(p: { pubkey: string; displayName: string | null } | null): string {
  return p ? p.displayName ?? shortPubkey(p.pubkey) : "Unknown";
}

/** PRD 5.12 (VK-33, reduced scope — flags list + metrics panel cut, see PRD 1.5/5.12): escalation queue + pause switch. */
export function AdminPage() {
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [toggling, setToggling] = useState(false);

  const settingsQuery = useQuery({
    queryKey: ["admin", "platform-settings"],
    queryFn: () => apiFetch<PlatformSettings>("/admin/platform-settings"),
    enabled: !!user && user.role === "admin",
  });
  const escalatedQuery = useQuery({
    queryKey: ["admin", "disputes", "escalated"],
    queryFn: () => apiFetch<EscalatedDispute[]>("/admin/disputes/escalated"),
    enabled: !!user && user.role === "admin",
  });

  if (!user) {
    return (
      <section className="mx-auto max-w-4xl px-6 py-16">
        <h1 className="text-2xl font-semibold text-verdikt-gold-400">Admin Dashboard</h1>
        <p className="mt-3 text-verdikt-ink-200">Connect your wallet to continue.</p>
      </section>
    );
  }
  if (user.role !== "admin") {
    return (
      <section className="mx-auto max-w-4xl px-6 py-16">
        <h1 className="text-2xl font-semibold text-verdikt-gold-400">Admin Dashboard</h1>
        <p className="mt-3 text-verdikt-red-400">Admin role required.</p>
      </section>
    );
  }

  async function handleTogglePause() {
    if (!settingsQuery.data) return;
    setToggleError(null);
    setToggling(true);
    try {
      await apiFetch<PlatformSettings>("/admin/platform-settings/pause", {
        method: "POST",
        body: { paused: !settingsQuery.data.distributionsPaused },
      });
      queryClient.invalidateQueries({ queryKey: ["admin", "platform-settings"] });
    } catch (err) {
      setToggleError(err instanceof ApiError ? err.message : "Failed to update pause state.");
    } finally {
      setToggling(false);
    }
  }

  const escalated = escalatedQuery.data ?? [];

  return (
    <section className="mx-auto max-w-4xl px-6 py-16">
      <h1 className="text-2xl font-semibold text-verdikt-gold-400">Admin Dashboard</h1>

      <div className="mt-8 rounded-md border border-verdikt-navy-700 p-4">
        <h2 className="mb-3 text-lg font-semibold text-verdikt-ink-50">Platform Distributions</h2>
        {settingsQuery.isLoading ? (
          <p className="text-verdikt-ink-200">Loading…</p>
        ) : settingsQuery.isError ? (
          <p className="text-verdikt-red-400">Failed to load platform settings.</p>
        ) : (
          settingsQuery.data && (
            <div className="flex flex-wrap items-center gap-3">
              <Badge variant={settingsQuery.data.distributionsPaused ? "outline" : "default"}>
                {settingsQuery.data.distributionsPaused ? "Distributions paused" : "Distributions active"}
              </Badge>
              <Button
                variant={settingsQuery.data.distributionsPaused ? "default" : "ghost"}
                disabled={toggling}
                onClick={handleTogglePause}
              >
                {settingsQuery.data.distributionsPaused ? "Resume Distributions" : "Pause Distributions"}
              </Button>
            </div>
          )
        )}
        {toggleError && <p className="mt-2 text-sm text-verdikt-red-400">{toggleError}</p>}
        <p className="mt-2 text-xs text-verdikt-ink-200">
          Pausing blocks new prize distributions platform-wide. Already-locked escrow funds remain locked, not
          lost.
        </p>
      </div>

      <div className="mt-6 rounded-md border border-verdikt-navy-700 p-4">
        <h2 className="mb-3 text-lg font-semibold text-verdikt-ink-50">Escalated Disputes ({escalated.length})</h2>
        {escalatedQuery.isLoading ? (
          <p className="text-verdikt-ink-200">Loading…</p>
        ) : escalatedQuery.isError ? (
          <p className="text-verdikt-red-400">Failed to load escalated disputes.</p>
        ) : escalated.length === 0 ? (
          <p className="text-verdikt-ink-200">No disputes currently need human review.</p>
        ) : (
          <div className="flex flex-col gap-3">
            {escalated.map((d) => (
              <Link
                key={d.id}
                to={`/t/${d.tournamentId}/m/${d.matchId}`}
                className="block rounded-md border border-verdikt-navy-700 p-4 hover:border-verdikt-gold-500"
              >
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-sm font-medium text-verdikt-ink-50">{d.tournamentTitle}</span>
                  {d.aiConfidence && (
                    <span className="text-xs text-verdikt-ink-200">AI confidence: {d.aiConfidence}</span>
                  )}
                </div>
                <p className="text-xs text-verdikt-ink-200">
                  Round {d.round}: {participantLabel(d.participantA)} vs {participantLabel(d.participantB)}
                </p>
                <p className="mt-2 text-sm">{d.reason}</p>
                {d.aiRationale && <p className="mt-2 text-xs text-verdikt-ink-200">AI: {d.aiRationale}</p>}
              </Link>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

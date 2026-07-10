import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { TransactionBuilder, Transaction } from "@stellar/stellar-sdk";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { apiFetch, ApiError } from "@/lib/apiClient";
import { walletKit } from "@/lib/wallet";
import { useAuthStore } from "@/stores/authStore";
import { useUiStore } from "@/stores/uiStore";

// MVP is Testnet-only throughout (PRD 2.1/11.3); the create response doesn't
// echo the passphrase back (see summary in POST /tournaments), so it's
// pinned here the same way wallet.ts pins WalletNetwork.TESTNET.
const NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
const MAX_PARTICIPANTS_OPTIONS = [8, 16, 32] as const;

interface CreateTournamentResponse {
  tournament: { id: string; escrowContractId: string | null };
  funding: { unsignedXDR: string; network: string } | null;
}
interface ConfirmFundingResponse {
  txHash: string;
  status: string;
}

type Step = "form" | "review" | "submitting" | "success";

/** PRD 5.3: organizer configures + funds a tournament, against the real POST /tournaments and /fund/confirm endpoints. */
export function CreateTournamentPage() {
  const user = useAuthStore((s) => s.user);
  const openConnectModal = useUiStore((s) => s.openConnectModal);
  const navigate = useNavigate();

  const [title, setTitle] = useState("");
  const [game, setGame] = useState("");
  const [maxParticipants, setMaxParticipants] = useState<number>(8);
  const [startTime, setStartTime] = useState("");
  const [prizeModel, setPrizeModel] = useState<"organizer_funded" | "entry_fee">("organizer_funded");
  const [entryFeeAmount, setEntryFeeAmount] = useState("");
  const [committedAmount, setCommittedAmount] = useState("");
  const [split1, setSplit1] = useState(70);
  const [split2, setSplit2] = useState(30);

  const [step, setStep] = useState<Step>("form");
  const [error, setError] = useState<string | null>(null);
  const [pendingFunding, setPendingFunding] = useState<{ tournamentId: string; unsignedXDR: string } | null>(
    null,
  );
  const [result, setResult] = useState<{ tournamentId: string; escrowContractId: string } | null>(null);

  if (!user) {
    return (
      <section className="mx-auto max-w-md px-6 py-24 text-center">
        <h1 className="mb-3 text-2xl font-semibold text-verdikt-gold-400">Create Tournament</h1>
        <p className="mb-6 text-verdikt-ink-200">Connect your wallet to create and fund a tournament.</p>
        <Button onClick={openConnectModal}>Connect Wallet</Button>
      </section>
    );
  }

  const splitSum = split1 + split2;
  const effectiveCommittedAmount =
    prizeModel === "entry_fee"
      ? (Number(entryFeeAmount || 0) * maxParticipants).toString()
      : committedAmount;

  function validate(): string | null {
    if (!title.trim()) return "Title is required.";
    if (!game.trim()) return "Game is required.";
    if (!startTime) return "Start time is required.";
    if (new Date(startTime).getTime() <= Date.now()) return "Start time must be in the future.";
    if (splitSum !== 100) return `Prize splits must sum to 100 (currently ${splitSum}).`;
    if (prizeModel === "entry_fee" && !entryFeeAmount) return "Entry fee amount is required.";
    if (prizeModel === "organizer_funded" && !committedAmount) return "Prize pot amount is required.";
    return null;
  }

  async function handleCreate() {
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }
    setError(null);
    setStep("submitting");
    try {
      const prizeSplits = split2 > 0 ? [split1, split2] : [split1];
      const body = {
        title,
        game,
        maxParticipants,
        prizeModel,
        asset: "XLM",
        prizeSplits,
        startTime: new Date(startTime).toISOString(),
        committedAmount: effectiveCommittedAmount,
        ...(prizeModel === "entry_fee" ? { entryFeeAmount } : {}),
      };
      const { tournament, funding } = await apiFetch<CreateTournamentResponse>("/tournaments", {
        method: "POST",
        body,
      });

      if (funding) {
        setPendingFunding({ tournamentId: tournament.id, unsignedXDR: funding.unsignedXDR });
        setStep("review");
      } else {
        setResult({ tournamentId: tournament.id, escrowContractId: tournament.escrowContractId! });
        setStep("success");
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to create tournament.");
      setStep("form");
    }
  }

  async function handleSignAndFund() {
    if (!pendingFunding || !user) return;
    setStep("submitting");
    setError(null);
    try {
      const { signedTxXdr } = await walletKit.signTransaction(pendingFunding.unsignedXDR, {
        networkPassphrase: NETWORK_PASSPHRASE,
        address: user.pubkey,
      });
      const tx = TransactionBuilder.fromXDR(signedTxXdr, NETWORK_PASSPHRASE) as Transaction;
      await apiFetch<ConfirmFundingResponse>(`/tournaments/${pendingFunding.tournamentId}/fund/confirm`, {
        method: "POST",
        body: { signedXDR: tx.toXDR(), idempotencyKey: crypto.randomUUID() },
      });

      const detail = await apiFetch<{ escrowContractId: string }>(
        `/tournaments/${pendingFunding.tournamentId}`,
        { auth: false },
      );
      setResult({ tournamentId: pendingFunding.tournamentId, escrowContractId: detail.escrowContractId });
      setStep("success");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Signing or funding failed.");
      setStep("review");
    }
  }

  if (step === "success" && result) {
    return (
      <section className="mx-auto max-w-md px-6 py-24 text-center">
        <h1 className="mb-3 text-2xl font-semibold text-verdikt-green-500">Tournament created!</h1>
        <p className="mb-2 text-verdikt-ink-200">Escrow contract:</p>
        <p className="mb-6 break-all font-mono text-sm text-verdikt-gold-400">{result.escrowContractId}</p>
        <Button onClick={() => navigate(`/t/${result.tournamentId}`)}>View Tournament</Button>
      </section>
    );
  }

  if (step === "review" && pendingFunding) {
    return (
      <section className="mx-auto max-w-md px-6 py-16">
        <Card className="border-verdikt-navy-700 bg-verdikt-navy-900">
          <CardHeader>
            <CardTitle>Review & sign funding transaction</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <p className="text-sm text-verdikt-ink-200">
              Signing deposits <strong className="text-verdikt-ink-50">{effectiveCommittedAmount} XLM</strong>{" "}
              into this tournament's escrow. No other funds move.
            </p>
            {error && <p className="text-sm text-verdikt-red-400">{error}</p>}
            <Button onClick={handleSignAndFund}>Sign in Wallet</Button>
          </CardContent>
        </Card>
      </section>
    );
  }

  return (
    <section className="mx-auto max-w-2xl px-6 py-16">
      <h1 className="mb-6 text-2xl font-semibold text-verdikt-gold-400">Create Tournament</h1>
      <div className="flex flex-col gap-5">
        <div className="grid gap-1.5">
          <Label htmlFor="title">Title</Label>
          <Input id="title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Summer Showdown" />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="game">Game</Label>
          <Input id="game" value={game} onChange={(e) => setGame(e.target.value)} placeholder="Valorant" />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="maxParticipants">Max participants</Label>
            <select
              id="maxParticipants"
              value={maxParticipants}
              onChange={(e) => setMaxParticipants(Number(e.target.value))}
              className="h-10 rounded-md border border-verdikt-navy-700 bg-verdikt-navy-900 px-3 text-sm text-verdikt-ink-50"
            >
              {MAX_PARTICIPANTS_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="startTime">Start time</Label>
            <Input
              id="startTime"
              type="datetime-local"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
            />
          </div>
        </div>

        <div className="grid gap-2">
          <Label>Prize model</Label>
          <RadioGroup
            value={prizeModel}
            onValueChange={(v) => setPrizeModel(v as "organizer_funded" | "entry_fee")}
            className="flex gap-6"
          >
            <div className="flex items-center gap-2">
              <RadioGroupItem value="organizer_funded" id="organizer_funded" />
              <Label htmlFor="organizer_funded" className="font-normal">
                Organizer-funded
              </Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem value="entry_fee" id="entry_fee" />
              <Label htmlFor="entry_fee" className="font-normal">
                Entry-fee
              </Label>
            </div>
          </RadioGroup>
        </div>

        {prizeModel === "entry_fee" ? (
          <div className="grid gap-1.5">
            <Label htmlFor="entryFeeAmount">Entry fee (XLM per player)</Label>
            <Input
              id="entryFeeAmount"
              inputMode="decimal"
              value={entryFeeAmount}
              onChange={(e) => setEntryFeeAmount(e.target.value)}
              placeholder="5"
            />
          </div>
        ) : (
          <div className="grid gap-1.5">
            <Label htmlFor="committedAmount">Prize pot (XLM)</Label>
            <Input
              id="committedAmount"
              inputMode="decimal"
              value={committedAmount}
              onChange={(e) => setCommittedAmount(e.target.value)}
              placeholder="40"
            />
          </div>
        )}

        <div className="grid gap-2">
          <Label>Prize split (1st / 2nd — must sum to 100)</Label>
          <div className="flex items-center gap-3">
            <Input
              type="number"
              min={1}
              max={100}
              value={split1}
              onChange={(e) => setSplit1(Number(e.target.value))}
              className="w-24"
            />
            <span className="text-verdikt-ink-200">% 1st</span>
            <Input
              type="number"
              min={0}
              max={100}
              value={split2}
              onChange={(e) => setSplit2(Number(e.target.value))}
              className="w-24"
            />
            <span className="text-verdikt-ink-200">% 2nd</span>
            <span className={splitSum === 100 ? "text-verdikt-green-500" : "text-verdikt-red-400"}>
              = {splitSum}%
            </span>
          </div>
        </div>

        <div className="rounded-md border border-verdikt-navy-700 bg-verdikt-navy-900 px-4 py-3 text-sm text-verdikt-ink-200">
          Pot preview: <strong className="text-verdikt-ink-50">{effectiveCommittedAmount || "0"} XLM</strong>
        </div>

        {error && <p className="text-sm text-verdikt-red-400">{error}</p>}

        <Button onClick={handleCreate} disabled={step === "submitting"} size="lg">
          {step === "submitting" ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" /> Creating…
            </>
          ) : (
            "Create & Fund"
          )}
        </Button>
        <Link to="/" className="text-center text-sm text-verdikt-ink-200 underline underline-offset-4">
          Cancel
        </Link>
      </div>
    </section>
  );
}

import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useAuth } from "@/hooks/useAuth";
import { PRD_WALLET_IDS, walletKit } from "@/lib/wallet";
import { cn } from "@/lib/utils";

interface ConnectWalletModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const STEP_LABELS: Record<string, string> = {
  connecting: "Connecting to wallet…",
  signing: "Waiting for signature in your wallet…",
  verifying: "Verifying signature…",
};

/**
 * PRD 5.2: wallet selection list (Freighter/LOBSTR/Albedo/xBull), connecting
 * spinner, error state ("Signature rejected / wallet not found"), success
 * auto-close back to the prior screen with the session active.
 */
export function ConnectWalletModal({ open, onOpenChange }: ConnectWalletModalProps) {
  const { step, error, connect, reset } = useAuth();

  const { data: wallets } = useQuery({
    queryKey: ["supported-wallets"],
    queryFn: () => walletKit.getSupportedWallets(),
    enabled: open,
    staleTime: 60_000,
  });

  const orderedWallets = PRD_WALLET_IDS.map((id) => wallets?.find((w) => w.id === id)).filter(
    (w): w is NonNullable<typeof w> => Boolean(w),
  );

  async function handleSelect(walletId: string) {
    const success = await connect(walletId);
    if (success) onOpenChange(false);
  }

  function handleOpenChange(next: boolean) {
    if (!next) reset();
    onOpenChange(next);
  }

  const isBusy = step === "connecting" || step === "signing" || step === "verifying";

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="border-verdikt-navy-700 bg-verdikt-navy-900 text-verdikt-ink-50 sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Connect a wallet</DialogTitle>
          <DialogDescription className="text-verdikt-ink-200">
            Sign a challenge to verify your identity. No funds move.
          </DialogDescription>
        </DialogHeader>

        {isBusy && (
          <div className="flex flex-col items-center gap-3 py-8">
            <Loader2 className="h-8 w-8 animate-spin text-verdikt-gold-400" />
            <p className="text-sm text-verdikt-ink-200">{STEP_LABELS[step]}</p>
          </div>
        )}

        {step === "error" && (
          <div className="flex flex-col gap-3 py-2">
            <p className="rounded-md border border-verdikt-red-500/40 bg-verdikt-red-500/10 px-3 py-2 text-sm text-verdikt-red-400">
              {error ?? "Signature rejected or wallet not found."}
            </p>
            <button
              type="button"
              onClick={reset}
              className="text-sm text-verdikt-gold-400 underline underline-offset-4 hover:text-verdikt-gold-300"
            >
              Try again
            </button>
          </div>
        )}

        {step === "idle" && (
          <div className="flex flex-col gap-2">
            {orderedWallets.length === 0 && (
              <p className="py-6 text-center text-sm text-verdikt-ink-200">Loading wallets…</p>
            )}
            {orderedWallets.map((wallet) => (
              <button
                key={wallet.id}
                type="button"
                disabled={!wallet.isAvailable}
                onClick={() => handleSelect(wallet.id)}
                className={cn(
                  "flex items-center gap-3 rounded-md border border-verdikt-navy-700 px-4 py-3 text-left transition-colors",
                  wallet.isAvailable
                    ? "hover:border-verdikt-gold-500 hover:bg-verdikt-navy-800"
                    : "cursor-not-allowed opacity-50",
                )}
              >
                <img src={wallet.icon} alt="" className="h-6 w-6" />
                <span className="flex-1 font-medium">{wallet.name}</span>
                {!wallet.isAvailable && (
                  <span className="text-xs text-verdikt-ink-200">Not installed</span>
                )}
              </button>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

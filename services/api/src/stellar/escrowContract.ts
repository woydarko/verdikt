import {
  rpc,
  Contract,
  TransactionBuilder,
  BASE_FEE,
  nativeToScVal,
  scValToNative,
  Operation,
  Address,
} from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import type { StellarConfig } from "./config.js";
import { buildInvokeTx, scAddress, scI128, scU32, scVecAddress, scVecU32 } from "./txService.js";

/**
 * Typed builders for TournamentEscrow contract calls (contracts/escrow,
 * deployed per VK-10 — see deployments/testnet.json). Each function returns
 * unsigned, simulation-prepared XDR for the caller to sign — mirrors the
 * contract's actual current signature (VK-6/7/8), not the original PRD 8.2
 * draft: init() takes platform_fee_bps/fee_recipient (VK-7's fund-safety
 * fix), and refund()/claim_refund() are two separate calls (VK-8's
 * pull-based redesign), not a single batch refund().
 */

/**
 * Builds an unsigned tx that deploys a fresh TournamentEscrow instance from
 * the already-uploaded wasm hash (see deployments/testnet.json /
 * ESCROW_WASM_HASH) — PRD 8.5's "immutable per-tournament instance" pattern.
 * The contract has no Soroban `#[constructor]`; init() is a separate,
 * ordinary call that must follow in its own transaction (mirrors
 * scripts/deploy-instance.sh's two-step deploy-then-invoke flow). The
 * deployer/admin is a backend-only action (PRD 8.2 actor column: "deployer/
 * factory"), never something the organizer signs.
 */
export async function buildCreateContractTx(
  config: StellarConfig,
  server: rpc.Server,
  params: { deployerPublicKey: string; wasmHash: Buffer },
): Promise<string> {
  const account = await server.getAccount(params.deployerPublicKey);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(
      Operation.createCustomContract({
        address: new Address(params.deployerPublicKey),
        wasmHash: params.wasmHash,
        salt: randomBytes(32),
      }),
    )
    .setTimeout(120)
    .build();

  const prepared = await server.prepareTransaction(tx);
  return prepared.toXDR();
}

/** Extracts the new contract's address from a createCustomContract call's on-chain return value. */
export function contractIdFromCreateResult(returnValue: unknown): string {
  if (typeof returnValue !== "string" || !returnValue.startsWith("C")) {
    throw new Error(`unexpected createCustomContract return value: ${JSON.stringify(returnValue)}`);
  }
  return returnValue;
}

export async function buildInitTx(
  config: StellarConfig,
  server: rpc.Server,
  params: {
    contractId: string;
    adminPublicKey: string;
    organizerPublicKey: string;
    assetContractId: string;
    prizeSplits: number[];
    committedAmount: bigint | string | number;
    platformFeeBps: number;
    feeRecipientPublicKey: string;
  },
): Promise<string> {
  return buildInvokeTx(config, server, {
    sourcePublicKey: params.adminPublicKey,
    contractId: params.contractId,
    method: "init",
    args: [
      scAddress(params.adminPublicKey),
      scAddress(params.organizerPublicKey),
      scAddress(params.assetContractId),
      scVecU32(params.prizeSplits),
      scI128(params.committedAmount),
      scU32(params.platformFeeBps),
      scAddress(params.feeRecipientPublicKey),
    ],
  });
}

export async function buildFundTx(
  config: StellarConfig,
  server: rpc.Server,
  params: { contractId: string; fromPublicKey: string; amount: bigint | string | number },
): Promise<string> {
  return buildInvokeTx(config, server, {
    sourcePublicKey: params.fromPublicKey,
    contractId: params.contractId,
    method: "fund",
    args: [scAddress(params.fromPublicKey), scI128(params.amount)],
  });
}

export async function buildDepositEntryTx(
  config: StellarConfig,
  server: rpc.Server,
  params: { contractId: string; fromPublicKey: string; amount: bigint | string | number },
): Promise<string> {
  return buildInvokeTx(config, server, {
    sourcePublicKey: params.fromPublicKey,
    contractId: params.contractId,
    method: "deposit_entry",
    args: [scAddress(params.fromPublicKey), scI128(params.amount)],
  });
}

export async function buildLockTx(
  config: StellarConfig,
  server: rpc.Server,
  params: { contractId: string; callerPublicKey: string },
): Promise<string> {
  return buildInvokeTx(config, server, {
    sourcePublicKey: params.callerPublicKey,
    contractId: params.contractId,
    method: "lock",
    args: [scAddress(params.callerPublicKey)],
  });
}

export async function buildSetDisputeHoldTx(
  config: StellarConfig,
  server: rpc.Server,
  params: { contractId: string; callerPublicKey: string; flag: boolean },
): Promise<string> {
  return buildInvokeTx(config, server, {
    sourcePublicKey: params.callerPublicKey,
    contractId: params.contractId,
    method: "set_dispute_hold",
    args: [scAddress(params.callerPublicKey), nativeToScVal(params.flag)],
  });
}

export async function buildRefundTx(
  config: StellarConfig,
  server: rpc.Server,
  params: { contractId: string; callerPublicKey: string },
): Promise<string> {
  return buildInvokeTx(config, server, {
    sourcePublicKey: params.callerPublicKey,
    contractId: params.contractId,
    method: "refund",
    args: [scAddress(params.callerPublicKey)],
  });
}

export async function buildClaimRefundTx(
  config: StellarConfig,
  server: rpc.Server,
  params: { contractId: string; callerPublicKey: string },
): Promise<string> {
  return buildInvokeTx(config, server, {
    sourcePublicKey: params.callerPublicKey,
    contractId: params.contractId,
    method: "claim_refund",
    args: [scAddress(params.callerPublicKey)],
  });
}

export async function buildSetWinnersTx(
  config: StellarConfig,
  server: rpc.Server,
  params: { contractId: string; callerPublicKey: string; winnerPublicKeys: string[] },
): Promise<string> {
  return buildInvokeTx(config, server, {
    sourcePublicKey: params.callerPublicKey,
    contractId: params.contractId,
    method: "set_winners",
    args: [scAddress(params.callerPublicKey), scVecAddress(params.winnerPublicKeys)],
  });
}

export async function buildMarkDistributableTx(
  config: StellarConfig,
  server: rpc.Server,
  params: { contractId: string; callerPublicKey: string },
): Promise<string> {
  return buildInvokeTx(config, server, {
    sourcePublicKey: params.callerPublicKey,
    contractId: params.contractId,
    method: "mark_distributable",
    args: [scAddress(params.callerPublicKey)],
  });
}

/**
 * distribute() is permissionless (no caller argument at all — see VK-7's
 * fund-safety design note) but Soroban still requires *some* source account
 * to pay the transaction fee; it does not need to be any particular address.
 */
export async function buildDistributeTx(
  config: StellarConfig,
  server: rpc.Server,
  params: { contractId: string; feePayerPublicKey: string },
): Promise<string> {
  return buildInvokeTx(config, server, {
    sourcePublicKey: params.feePayerPublicKey,
    contractId: params.contractId,
    method: "distribute",
    args: [],
  });
}

/** Read-only view call (get_state/get_pot/get_winners) via simulation only — no transaction is ever submitted. */
export async function readView<T>(
  config: StellarConfig,
  server: rpc.Server,
  params: { contractId: string; readerPublicKey: string; method: string },
): Promise<T> {
  const account = await server.getAccount(params.readerPublicKey);
  const contract = new Contract(params.contractId);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(contract.call(params.method))
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`${params.method} simulation failed: ${sim.error}`);
  }
  if (!sim.result) {
    throw new Error(`${params.method} simulation returned no result`);
  }
  return scValToNative(sim.result.retval) as T;
}

export type EscrowState =
  "Funding" | "Locked" | "DisputeHold" | "Distributable" | "Settled" | "Refunded";

/**
 * get_state() specifically: a Rust unit-variant enum (no associated data)
 * serializes over ScVal as a one-element vec containing the variant's
 * symbol name (e.g. `["Funding"]`), not a plain string — scValToNative
 * passes that shape through as-is. This unwraps it so callers get the
 * variant name directly.
 */
export async function readEscrowState(
  config: StellarConfig,
  server: rpc.Server,
  params: { contractId: string; readerPublicKey: string },
): Promise<EscrowState> {
  const raw = await readView<[EscrowState]>(config, server, {
    ...params,
    method: "get_state",
  });
  const state = raw[0];
  if (!state) {
    throw new Error(`get_state returned an unexpected shape: ${JSON.stringify(raw)}`);
  }
  return state;
}

export async function readPot(
  config: StellarConfig,
  server: rpc.Server,
  params: { contractId: string; readerPublicKey: string },
): Promise<bigint> {
  return readView<bigint>(config, server, { ...params, method: "get_pot" });
}

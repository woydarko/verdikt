import {
  rpc,
  TransactionBuilder,
  Transaction,
  Contract,
  Address,
  Keypair,
  nativeToScVal,
  scValToNative,
  BASE_FEE,
  xdr,
} from "@stellar/stellar-sdk";
import type { StellarConfig } from "./config.js";

/** Time window (seconds) an unsigned transaction is valid for before it must be rebuilt. */
const DEFAULT_TIMEBOUNDS_SECS = 120;

export class TxValidationError extends Error {}

/**
 * Builds an unsigned, simulation-prepared transaction invoking one contract
 * function, ready to hand to a client for signing. PRD 4.3: "Simulate
 * Soroban invocations (RPC simulate) before submitting to catch failures and
 * estimate resource fees" — `prepareTransaction` does exactly this, and
 * throws if simulation fails, so a doomed call never reaches the client.
 */
export async function buildInvokeTx(
  config: StellarConfig,
  server: rpc.Server,
  params: {
    sourcePublicKey: string;
    contractId: string;
    method: string;
    args: xdr.ScVal[];
    timeboundsSecs?: number;
  },
): Promise<string> {
  const account = await server.getAccount(params.sourcePublicKey);
  const contract = new Contract(params.contractId);

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(contract.call(params.method, ...params.args))
    .setTimeout(params.timeboundsSecs ?? DEFAULT_TIMEBOUNDS_SECS)
    .build();

  const prepared = await server.prepareTransaction(tx);
  return prepared.toXDR();
}

export interface ExpectedInvocation {
  sourcePublicKey: string;
  contractId: string;
  method: string;
  /** Compared via each arg's XDR encoding — must match exactly, in order. */
  args: xdr.ScVal[];
  networkPassphrase: string;
}

/**
 * Re-validates a client-signed transaction against exactly what the backend
 * intended to build, before ever submitting it. PRD 4.3: "Reject
 * transactions whose operations do not match the intended action (defense
 * against a tampered client)." This is deliberately strict — single
 * operation, single invokeHostFunction, exact contract/method/args/source
 * match — rather than a loose "looks plausible" check, since this is the
 * last checkpoint before a transaction moves real funds.
 */
export function validateSignedTx(signedXdr: string, expected: ExpectedInvocation): Transaction {
  let tx: Transaction;
  try {
    tx = TransactionBuilder.fromXDR(signedXdr, expected.networkPassphrase) as Transaction;
  } catch (error) {
    throw new TxValidationError(`signed XDR did not parse as a transaction: ${String(error)}`);
  }

  if (tx.source !== expected.sourcePublicKey) {
    throw new TxValidationError(
      `source account mismatch: expected ${expected.sourcePublicKey}, got ${tx.source}`,
    );
  }

  if (tx.operations.length !== 1) {
    throw new TxValidationError(
      `expected exactly 1 operation, got ${tx.operations.length} — tampered client?`,
    );
  }

  const op = tx.operations[0];
  if (!op) {
    throw new TxValidationError("no operation found on the signed transaction");
  }
  if (op.type !== "invokeHostFunction") {
    throw new TxValidationError(`expected an invokeHostFunction operation, got ${op.type}`);
  }

  const hostFn = op.func;
  if (hostFn.switch().name !== "hostFunctionTypeInvokeContract") {
    throw new TxValidationError("expected a contract-invocation host function");
  }

  const invocation = hostFn.invokeContract();
  const actualContractId = Address.fromScAddress(invocation.contractAddress()).toString();
  if (actualContractId !== expected.contractId) {
    throw new TxValidationError(
      `contract address mismatch: expected ${expected.contractId}, got ${actualContractId}`,
    );
  }

  const actualMethod = invocation.functionName().toString();
  if (actualMethod !== expected.method) {
    throw new TxValidationError(
      `method mismatch: expected ${expected.method}, got ${actualMethod}`,
    );
  }

  const actualArgs = invocation.args();
  if (actualArgs.length !== expected.args.length) {
    throw new TxValidationError(
      `argument count mismatch: expected ${expected.args.length}, got ${actualArgs.length}`,
    );
  }
  actualArgs.forEach((actual, i) => {
    const expectedArg = expected.args[i];
    if (!expectedArg || !actual.toXDR("base64").length) {
      throw new TxValidationError(`argument ${i} is missing`);
    }
    if (actual.toXDR("base64") !== expectedArg.toXDR("base64")) {
      throw new TxValidationError(`argument ${i} does not match the expected value`);
    }
  });

  const timeBounds = tx.timeBounds;
  if (!timeBounds || Number(timeBounds.maxTime) === 0) {
    throw new TxValidationError("transaction has no time bounds — replay risk");
  }
  const nowSecs = Math.floor(Date.now() / 1000);
  if (Number(timeBounds.maxTime) < nowSecs) {
    throw new TxValidationError("transaction time bounds have already expired");
  }

  return tx;
}

/**
 * For calls the backend itself must authorize (contract admin actions:
 * deploy, init, lock, set_winners, mark_distributable — all
 * `admin.require_auth()` in the contract, per PRD 8.2's actor column, never
 * the organizer's own signature) — signs server-side with the platform's
 * own key and submits directly, skipping the build-unsigned/return-to-
 * client/re-validate round trip that exists specifically to guard against a
 * tampered *client*. There is no client in this path.
 */
export async function signAndSubmit(
  server: rpc.Server,
  unsignedXdr: string,
  networkPassphrase: string,
  signer: Keypair,
): Promise<SubmitResult> {
  const tx = TransactionBuilder.fromXDR(unsignedXdr, networkPassphrase) as Transaction;
  tx.sign(signer);
  return submitAndConfirm(server, tx);
}

export interface SubmitResult {
  txHash: string;
  status: "SUCCESS";
  ledger: number;
  returnValue: unknown;
}

/**
 * Submits an already-validated signed transaction and polls for
 * confirmation with backoff — PRD 9.1: "never assume success from a
 * returned promise," "poll RPC/Horizon for confirmation with backoff."
 */
export async function submitAndConfirm(
  server: rpc.Server,
  tx: Transaction,
  opts: { pollIntervalMs?: number; maxAttempts?: number } = {},
): Promise<SubmitResult> {
  const pollIntervalMs = opts.pollIntervalMs ?? 1000;
  const maxAttempts = opts.maxAttempts ?? 30;

  const sendResult = await server.sendTransaction(tx);
  if (sendResult.status === "ERROR") {
    throw new Error(`transaction submission rejected: ${JSON.stringify(sendResult.errorResult)}`);
  }

  const txHash = sendResult.hash;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const result = await server.getTransaction(txHash);
    if (result.status === "SUCCESS") {
      return {
        txHash,
        status: "SUCCESS",
        ledger: result.ledger,
        returnValue: result.returnValue ? scValToNative(result.returnValue) : undefined,
      };
    }
    if (result.status === "FAILED") {
      throw new Error(`transaction ${txHash} failed on-chain: ${JSON.stringify(result)}`);
    }
    // NOT_FOUND — still pending, back off and retry.
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  throw new Error(
    `transaction ${txHash} still pending after ${maxAttempts} attempts — check ` +
      `https://stellar.expert/explorer/testnet/tx/${txHash}`,
  );
}

export function scAddress(publicKeyOrContractId: string): xdr.ScVal {
  return new Address(publicKeyOrContractId).toScVal();
}

export function scI128(value: bigint | number | string): xdr.ScVal {
  return nativeToScVal(BigInt(value), { type: "i128" });
}

export function scU32(value: number): xdr.ScVal {
  return nativeToScVal(value, { type: "u32" });
}

export function scVecAddress(values: string[]): xdr.ScVal {
  return xdr.ScVal.scvVec(values.map((v) => scAddress(v)));
}

export function scVecU32(values: number[]): xdr.ScVal {
  return xdr.ScVal.scvVec(values.map((v) => scU32(v)));
}

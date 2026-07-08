import {
  Account,
  Keypair,
  TransactionBuilder,
  Contract,
  BASE_FEE,
  TimeoutInfinite,
} from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { TxValidationError, scAddress, scI128, validateSignedTx } from "./txService.js";

const NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
// Real (but otherwise unrelated to this test) Testnet contract addresses —
// deployed in VK-10 — used only as validly-checksummed StrKeys. No network
// call happens anywhere in this file; these are never actually invoked.
const CONTRACT_ID = "CD5HTHNQPWS357KBUA26MLKIHXKKZBQA5MAUURYTYYPMM4QXUY5VPASF";
const OTHER_CONTRACT_ID = "CCUYRVLRCUWXJ7PGC34VI5TBJUYPXITHRLQC5OWKKSIVZKSQTR422IJA";

/**
 * Pure, no-network unit tests for validateSignedTx's tamper-detection logic
 * (PRD 4.3: "Reject transactions whose operations do not match the
 * intended action"). Transactions are built entirely client-side against a
 * locally-constructed Account (a made-up sequence number, never fetched
 * from any server) — no RPC/Horizon call happens anywhere in this file.
 * The live-network round trip (build -> simulate -> sign -> submit ->
 * confirm) is covered separately by escrowContract.integration.test.ts.
 */
function buildSignedFundTx(params: {
  signer: Keypair;
  sourcePublicKey?: string;
  contractId?: string;
  method?: string;
  amount?: bigint;
}): string {
  const account = new Account(params.sourcePublicKey ?? params.signer.publicKey(), "1");
  const contract = new Contract(params.contractId ?? CONTRACT_ID);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      contract.call(
        params.method ?? "fund",
        scAddress(params.signer.publicKey()),
        scI128(params.amount ?? 100_0000000n),
      ),
    )
    .setTimeout(120)
    .build();
  tx.sign(params.signer);
  return tx.toXDR();
}

describe("validateSignedTx", () => {
  it("accepts a signed tx that exactly matches the expected invocation", () => {
    const signer = Keypair.random();
    const signedXdr = buildSignedFundTx({ signer });

    const tx = validateSignedTx(signedXdr, {
      sourcePublicKey: signer.publicKey(),
      contractId: CONTRACT_ID,
      method: "fund",
      args: [scAddress(signer.publicKey()), scI128(100_0000000n)],
      networkPassphrase: NETWORK_PASSPHRASE,
    });

    expect(tx.source).toBe(signer.publicKey());
  });

  it("rejects a source-account mismatch", () => {
    const signer = Keypair.random();
    const someoneElse = Keypair.random();
    const signedXdr = buildSignedFundTx({ signer });

    expect(() =>
      validateSignedTx(signedXdr, {
        sourcePublicKey: someoneElse.publicKey(),
        contractId: CONTRACT_ID,
        method: "fund",
        args: [scAddress(signer.publicKey()), scI128(100_0000000n)],
        networkPassphrase: NETWORK_PASSPHRASE,
      }),
    ).toThrow(TxValidationError);
  });

  it("rejects a contract-address mismatch", () => {
    const signer = Keypair.random();
    const signedXdr = buildSignedFundTx({ signer, contractId: OTHER_CONTRACT_ID });

    expect(() =>
      validateSignedTx(signedXdr, {
        sourcePublicKey: signer.publicKey(),
        contractId: CONTRACT_ID,
        method: "fund",
        args: [scAddress(signer.publicKey()), scI128(100_0000000n)],
        networkPassphrase: NETWORK_PASSPHRASE,
      }),
    ).toThrow(TxValidationError);
  });

  it("rejects a method-name mismatch (e.g. fund swapped for distribute)", () => {
    const signer = Keypair.random();
    const signedXdr = buildSignedFundTx({ signer, method: "distribute" });

    expect(() =>
      validateSignedTx(signedXdr, {
        sourcePublicKey: signer.publicKey(),
        contractId: CONTRACT_ID,
        method: "fund",
        args: [scAddress(signer.publicKey()), scI128(100_0000000n)],
        networkPassphrase: NETWORK_PASSPHRASE,
      }),
    ).toThrow(TxValidationError);
  });

  it("rejects an amount mismatch (client tampered with the argument after quoting)", () => {
    const signer = Keypair.random();
    const signedXdr = buildSignedFundTx({ signer, amount: 999_0000000n });

    expect(() =>
      validateSignedTx(signedXdr, {
        sourcePublicKey: signer.publicKey(),
        contractId: CONTRACT_ID,
        method: "fund",
        args: [scAddress(signer.publicKey()), scI128(100_0000000n)], // the amount we actually quoted
        networkPassphrase: NETWORK_PASSPHRASE,
      }),
    ).toThrow(TxValidationError);
  });

  it("rejects a transaction with an extra operation appended", () => {
    const signer = Keypair.random();
    const account = new Account(signer.publicKey(), "1");
    const contract = new Contract(CONTRACT_ID);
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(contract.call("fund", scAddress(signer.publicKey()), scI128(100_0000000n)))
      .addOperation(contract.call("distribute"))
      .setTimeout(120)
      .build();
    tx.sign(signer);

    expect(() =>
      validateSignedTx(tx.toXDR(), {
        sourcePublicKey: signer.publicKey(),
        contractId: CONTRACT_ID,
        method: "fund",
        args: [scAddress(signer.publicKey()), scI128(100_0000000n)],
        networkPassphrase: NETWORK_PASSPHRASE,
      }),
    ).toThrow(TxValidationError);
  });

  it("rejects a transaction with an infinite (unbounded) timeout", () => {
    const signer = Keypair.random();
    const account = new Account(signer.publicKey(), "1");
    const contract = new Contract(CONTRACT_ID);
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(contract.call("fund", scAddress(signer.publicKey()), scI128(100_0000000n)))
      .setTimeout(TimeoutInfinite) // maxTime=0 — no expiry, a real replay risk
      .build();
    tx.sign(signer);

    expect(() =>
      validateSignedTx(tx.toXDR(), {
        sourcePublicKey: signer.publicKey(),
        contractId: CONTRACT_ID,
        method: "fund",
        args: [scAddress(signer.publicKey()), scI128(100_0000000n)],
        networkPassphrase: NETWORK_PASSPHRASE,
      }),
    ).toThrow(TxValidationError);
  });

  it("rejects malformed XDR outright", () => {
    expect(() =>
      validateSignedTx("not-valid-base64-xdr", {
        sourcePublicKey: Keypair.random().publicKey(),
        contractId: CONTRACT_ID,
        method: "fund",
        args: [],
        networkPassphrase: NETWORK_PASSPHRASE,
      }),
    ).toThrow(TxValidationError);
  });
});

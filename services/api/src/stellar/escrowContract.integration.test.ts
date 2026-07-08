import { execFileSync } from "node:child_process";
import { Keypair, TransactionBuilder, Transaction } from "@stellar/stellar-sdk";
import { beforeAll, describe, expect, it } from "vitest";
import { createSorobanServer, loadStellarConfig, type StellarConfig } from "./config.js";
import {
  buildFundTx,
  buildInitTx,
  buildLockTx,
  readEscrowState,
  readPot,
} from "./escrowContract.js";
import {
  TxValidationError,
  scAddress,
  scI128,
  scU32,
  scVecU32,
  validateSignedTx,
} from "./txService.js";

/**
 * Real Stellar Testnet integration test for VK-11's build/validate/submit
 * pipeline — not a mock. Deploys a fresh TournamentEscrow instance (via the
 * Stellar CLI, reusing the wasm hash from VK-10's deployments/testnet.json)
 * and exercises init -> fund -> lock against it, asserting on real on-chain
 * state after each step. Requires: `stellar` CLI on PATH, and `vk-admin` /
 * `vk-organizer` identities already created + funded (see CONTRIBUTING.md /
 * scripts/deploy-contract.sh — `stellar keys generate <name> --network
 * testnet --fund`).
 *
 * Run with: pnpm test:integration (separate from the fast unit-test run —
 * this hits the network and takes tens of seconds).
 */

const WASM_HASH = "56e5a251a3134782dc5df4fc4c4a4e9fe9e62c96535c747d1d8b6eb327f3c842";
const NATIVE_ASSET = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

function deployFreshInstance(): string {
  // --network testnet (the named alias) stopped resolving its passphrase on
  // stellar CLI 25.1.0 ("rpc-url is used but network passphrase is
  // missing") even though `stellar network ls -l` shows the alias
  // configured correctly — passing --rpc-url/--network-passphrase
  // explicitly works around it.
  const output = execFileSync(
    "stellar",
    [
      "contract",
      "deploy",
      "--wasm-hash",
      WASM_HASH,
      "--source",
      "vk-admin",
      "--rpc-url",
      "https://soroban-testnet.stellar.org",
      "--network-passphrase",
      "Test SDF Network ; September 2015",
    ],
    { encoding: "utf-8" },
  );
  const lines = output.trim().split("\n");
  const contractId = lines[lines.length - 1];
  if (!contractId?.startsWith("C")) {
    throw new Error(`could not parse contract id from deploy output: ${output}`);
  }
  return contractId;
}

function getSecret(alias: string): string {
  return execFileSync("stellar", ["keys", "secret", alias], { encoding: "utf-8" }).trim();
}

describe("escrow contract tx service (live Testnet)", () => {
  let config: StellarConfig;
  let server: ReturnType<typeof createSorobanServer>;
  let adminKp: Keypair;
  let organizerKp: Keypair;
  let contractId: string;

  beforeAll(() => {
    config = loadStellarConfig({
      SOROBAN_RPC_URL: "https://soroban-testnet.stellar.org",
      HORIZON_URL: "https://horizon-testnet.stellar.org",
      STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
    } as unknown as NodeJS.ProcessEnv);
    server = createSorobanServer(config);
    adminKp = Keypair.fromSecret(getSecret("vk-admin"));
    organizerKp = Keypair.fromSecret(getSecret("vk-organizer"));
    contractId = deployFreshInstance();
  });

  it("builds, validates, submits, and confirms init() against a live contract", async () => {
    const committedAmount = 100_0000000n;
    const unsignedXdr = await buildInitTx(config, server, {
      contractId,
      adminPublicKey: adminKp.publicKey(),
      organizerPublicKey: organizerKp.publicKey(),
      assetContractId: NATIVE_ASSET,
      prizeSplits: [100],
      committedAmount,
      platformFeeBps: 150,
      feeRecipientPublicKey: adminKp.publicKey(),
    });

    const tx = TransactionBuilder.fromXDR(unsignedXdr, config.networkPassphrase) as Transaction;
    tx.sign(adminKp);

    const validated = validateSignedTx(tx.toXDR(), {
      sourcePublicKey: adminKp.publicKey(),
      contractId,
      method: "init",
      args: [
        scAddress(adminKp.publicKey()),
        scAddress(organizerKp.publicKey()),
        scAddress(NATIVE_ASSET),
        scVecU32([100]),
        scI128(committedAmount),
        scU32(150),
        scAddress(adminKp.publicKey()),
      ],
      networkPassphrase: config.networkPassphrase,
    });

    const { submitAndConfirm } = await import("./txService.js");
    const result = await submitAndConfirm(server, validated);
    expect(result.status).toBe("SUCCESS");

    const state = await readEscrowState(config, server, {
      contractId,
      readerPublicKey: adminKp.publicKey(),
    });
    expect(state).toBe("Funding");

    const pot = await readPot(config, server, { contractId, readerPublicKey: adminKp.publicKey() });
    expect(pot).toBe(0n);
  });

  it("rejects a signed tx whose contract id was swapped after validation was set up (tamper defense)", async () => {
    const unsignedXdr = await buildFundTx(config, server, {
      contractId,
      fromPublicKey: organizerKp.publicKey(),
      amount: 100_0000000n,
    });
    const tx = TransactionBuilder.fromXDR(unsignedXdr, config.networkPassphrase) as Transaction;
    tx.sign(organizerKp);

    expect(() =>
      validateSignedTx(tx.toXDR(), {
        sourcePublicKey: organizerKp.publicKey(),
        contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", // wrong on purpose
        method: "fund",
        args: [scAddress(organizerKp.publicKey()), scI128(100_0000000n)],
        networkPassphrase: config.networkPassphrase,
      }),
    ).toThrow(TxValidationError);
  });

  it("funds and locks the live contract, with real balance changes", async () => {
    const fundXdr = await buildFundTx(config, server, {
      contractId,
      fromPublicKey: organizerKp.publicKey(),
      amount: 100_0000000n,
    });
    const fundTx = TransactionBuilder.fromXDR(fundXdr, config.networkPassphrase) as Transaction;
    fundTx.sign(organizerKp);
    const { submitAndConfirm } = await import("./txService.js");
    const fundResult = await submitAndConfirm(server, fundTx);
    expect(fundResult.status).toBe("SUCCESS");

    const potAfterFund = await readPot(config, server, {
      contractId,
      readerPublicKey: adminKp.publicKey(),
    });
    expect(potAfterFund).toBe(100_0000000n);

    const lockXdr = await buildLockTx(config, server, {
      contractId,
      callerPublicKey: organizerKp.publicKey(),
    });
    const lockTx = TransactionBuilder.fromXDR(lockXdr, config.networkPassphrase) as Transaction;
    lockTx.sign(organizerKp);
    const lockResult = await submitAndConfirm(server, lockTx);
    expect(lockResult.status).toBe("SUCCESS");

    const state = await readEscrowState(config, server, {
      contractId,
      readerPublicKey: adminKp.publicKey(),
    });
    expect(state).toBe("Locked");
  });
});

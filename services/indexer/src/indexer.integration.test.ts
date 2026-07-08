import { randomUUID } from "node:crypto";
import { rpc } from "@stellar/stellar-sdk";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { insertEscrowEvent } from "./db.js";
import { pollOnce } from "./run.js";

/**
 * Real end-to-end test for VK-21: no mocking of Soroban RPC or Postgres.
 * Points a tournament row at Instance 1 from VK-10's deployments/testnet.json
 * (CD5HTHNQPWS357KBUA26MLKIHXKKZBQA5MAUURYTYYPMM4QXUY5VPASF), which already
 * has genuine on-chain history (EscrowInitialized, Funded, Locked,
 * WinnersSet, Distributed) from that sanity check — this proves the indexer
 * discovers and correctly mirrors real historical events, not just
 * synthetic ones. Requires local Postgres (docker compose up) and network
 * access to Soroban Testnet RPC.
 *
 * Run with: pnpm test:integration
 */
const DATABASE_URL = "postgresql://verdikt:verdikt@localhost:5433/verdikt";
const SOROBAN_RPC_URL = "https://soroban-testnet.stellar.org";
const INSTANCE_1_CONTRACT_ID = "CD5HTHNQPWS357KBUA26MLKIHXKKZBQA5MAUURYTYYPMM4QXUY5VPASF";

describe("indexer (live Testnet + real Postgres)", () => {
  let pool: Pool;
  let server: rpc.Server;
  let userId: string;
  let tournamentId: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    server = new rpc.Server(SOROBAN_RPC_URL);

    userId = randomUUID();
    await pool.query(
      `INSERT INTO users (id, stellar_public_key, role, updated_at)
       VALUES ($1, $2, 'organizer', now())`,
      [userId, `GTESTORGANIZER${randomUUID().replace(/-/g, "").slice(0, 42).toUpperCase()}`],
    );

    tournamentId = randomUUID();
    await pool.query(
      `INSERT INTO tournaments
         (id, organizer_id, title, game, max_participants, prize_model, asset_code,
          prize_splits, escrow_contract_id, updated_at)
       VALUES ($1, $2, 'VK-21 indexer test', 'test-game', 2, 'organizer_funded', 'XLM',
               '[100]'::jsonb, $3, now())`,
      [tournamentId, userId, INSTANCE_1_CONTRACT_ID],
    );
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM escrow_events WHERE tournament_id = $1`, [tournamentId]);
    await pool.query(`DELETE FROM tournaments WHERE id = $1`, [tournamentId]);
    await pool.query(`DELETE FROM users WHERE id = $1`, [userId]);
    await pool.end();
  });

  it("discovers and mirrors Instance 1's real historical events on first poll", async () => {
    const results = await pollOnce(pool, server);
    const forInstance1 = results.find((r) => r.escrowContractId === INSTANCE_1_CONTRACT_ID);

    expect(forInstance1).toBeDefined();
    expect(forInstance1!.fetched).toBeGreaterThanOrEqual(5);
    expect(forInstance1!.inserted).toBe(forInstance1!.fetched);

    const { rows } = await pool.query<{ event_type: string; tx_hash: string; ledger: string }>(
      `SELECT event_type, tx_hash, ledger FROM escrow_events
       WHERE tournament_id = $1 ORDER BY ledger ASC`,
      [tournamentId],
    );

    const eventTypes = rows.map((r) => r.event_type);
    expect(eventTypes).toEqual(["init", "fund", "lock", "winners_set", "distribute"]);

    // known tx hashes from deployments/testnet.json's Instance 1 record
    expect(rows.some((r) => r.tx_hash === "067cd7b8bf4e297e593469c7ed8cc35818a3a842bcf06a163fa670abf967525b")).toBe(true);
    expect(rows.some((r) => r.tx_hash === "bcfaebd3217df02819743b5bb1976432cfa572ba467be5eadecadf896d64902a")).toBe(true);
  });

  it("a second poll pass (from the advanced checkpoint) finds nothing new to fetch", async () => {
    const before = await pool.query(`SELECT count(*) FROM escrow_events WHERE tournament_id = $1`, [
      tournamentId,
    ]);

    const results = await pollOnce(pool, server);
    const forInstance1 = results.find((r) => r.escrowContractId === INSTANCE_1_CONTRACT_ID);
    expect(forInstance1!.inserted).toBe(0);

    const after = await pool.query(`SELECT count(*) FROM escrow_events WHERE tournament_id = $1`, [
      tournamentId,
    ]);
    expect(after.rows[0].count).toBe(before.rows[0].count);
  });

  it("insertEscrowEvent is idempotent on a duplicate (tx_hash, event_type) even within the same checkpoint range", async () => {
    const dup = {
      eventType: "fund" as const,
      amount: "999",
      fromAddress: null,
      toAddress: null,
      txHash: "f".repeat(64),
      ledger: 1n,
    };

    const first = await insertEscrowEvent(pool, tournamentId, INSTANCE_1_CONTRACT_ID, dup);
    const second = await insertEscrowEvent(pool, tournamentId, INSTANCE_1_CONTRACT_ID, dup);
    expect(first).toBe(true);
    expect(second).toBe(false);

    const { rows } = await pool.query(
      `SELECT count(*) FROM escrow_events WHERE tx_hash = $1`,
      [dup.txHash],
    );
    expect(rows[0].count).toBe("1");
  });
});

import { Pool } from "pg";

export type EscrowEventType =
  | "init"
  | "fund"
  | "entry"
  | "lock"
  | "dispute_hold"
  | "winners_set"
  | "distribute"
  | "refund_opened"
  | "refund_claimed";

export interface NormalizedEscrowEvent {
  eventType: EscrowEventType;
  amount: string | null;
  fromAddress: string | null;
  toAddress: string | null;
  txHash: string;
  ledger: bigint;
}

export interface TrackedContract {
  tournamentId: string;
  escrowContractId: string;
}

export function createPool(databaseUrl: string): Pool {
  return new Pool({ connectionString: databaseUrl });
}

/** Every tournament with an escrow contract attached — the indexer's poll set. */
export async function getTrackedContracts(pool: Pool): Promise<TrackedContract[]> {
  const result = await pool.query<{ id: string; escrow_contract_id: string }>(
    `SELECT id, escrow_contract_id FROM tournaments WHERE escrow_contract_id IS NOT NULL`,
  );
  return result.rows.map((row) => ({
    tournamentId: row.id,
    escrowContractId: row.escrow_contract_id,
  }));
}

/**
 * Checkpoint derivation: MAX(ledger) already mirrored for this contract, or
 * null if nothing has been indexed yet (caller should pick a sane start
 * ledger, e.g. the contract's creation ledger).
 */
export async function getLastIndexedLedger(
  pool: Pool,
  escrowContractId: string,
): Promise<bigint | null> {
  const result = await pool.query<{ max: string | null }>(
    `SELECT MAX(ledger) AS max FROM escrow_events WHERE escrow_contract_id = $1`,
    [escrowContractId],
  );
  const max = result.rows[0]?.max;
  return max === null || max === undefined ? null : BigInt(max);
}

/**
 * Idempotent insert keyed on (tx_hash, event_type) — see the Prisma schema's
 * escrow_events_tx_event_unique constraint. Safe to re-run over the same
 * ledger range after a restart without duplicating rows.
 */
export async function insertEscrowEvent(
  pool: Pool,
  tournamentId: string,
  escrowContractId: string,
  event: NormalizedEscrowEvent,
): Promise<boolean> {
  const result = await pool.query(
    `INSERT INTO escrow_events
       (id, tournament_id, escrow_contract_id, event_type, amount, from_address, to_address, tx_hash, ledger)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (tx_hash, event_type) DO NOTHING`,
    [
      tournamentId,
      escrowContractId,
      event.eventType,
      event.amount,
      event.fromAddress,
      event.toAddress,
      event.txHash,
      event.ledger.toString(),
    ],
  );
  return (result.rowCount ?? 0) > 0;
}

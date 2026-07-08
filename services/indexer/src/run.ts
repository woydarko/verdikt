import type { Pool } from "pg";
import type { rpc } from "@stellar/stellar-sdk";
import { getLastIndexedLedger, getTrackedContracts, insertEscrowEvent } from "./db.js";
import { decodeEscrowEvent, fetchContractEvents } from "./stellarEvents.js";

// Soroban RPC only retains events for a rolling window (~7 days on Testnet
// at 5s/ledger). When a contract has no checkpoint yet, start as far back
// as the RPC node will accept rather than failing outright — this is what
// lets a freshly-started indexer pick up a contract's full available
// history (e.g. VK-10's demo instances) instead of only future events.
const EVENT_RETENTION_LEDGERS = 120_960;

export interface PollResult {
  tournamentId: string;
  escrowContractId: string;
  fetched: number;
  inserted: number;
}

/** Runs one poll pass over every tracked contract. Safe to call repeatedly (idempotent inserts). */
export async function pollOnce(pool: Pool, server: rpc.Server): Promise<PollResult[]> {
  const contracts = await getTrackedContracts(pool);
  const results: PollResult[] = [];

  for (const { tournamentId, escrowContractId } of contracts) {
    const lastLedger = await getLastIndexedLedger(pool, escrowContractId);
    let startLedger: number;
    if (lastLedger !== null) {
      startLedger = Number(lastLedger) + 1;
    } else {
      const latest = await server.getLatestLedger();
      startLedger = Math.max(1, latest.sequence - EVENT_RETENTION_LEDGERS);
    }

    const { events } = await fetchContractEvents({ server, contractId: escrowContractId, startLedger });

    let inserted = 0;
    for (const event of events) {
      const normalized = decodeEscrowEvent(event);
      if (!normalized) continue;
      const wasInserted = await insertEscrowEvent(pool, tournamentId, escrowContractId, normalized);
      if (wasInserted) inserted += 1;
    }

    results.push({ tournamentId, escrowContractId, fetched: events.length, inserted });
  }

  return results;
}

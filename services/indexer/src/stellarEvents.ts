import { rpc, scValToNative } from "@stellar/stellar-sdk";
import type { EscrowEventType, NormalizedEscrowEvent } from "./db.js";

/**
 * Maps each contract event's auto-derived name (snake_case of the
 * #[contractevent] struct name — see contracts/escrow/src/lib.rs) to the
 * Prisma escrow_events.event_type enum value. Mirrors what the contract
 * actually emits (verified against live Testnet output in VK-10), not PRD
 * 8.3's original literal list.
 */
const EVENT_NAME_TO_TYPE: Record<string, EscrowEventType> = {
  escrow_initialized: "init",
  funded: "fund",
  entry_deposited: "entry",
  locked: "lock",
  dispute_hold_set: "dispute_hold",
  winners_set: "winners_set",
  distributed: "distribute",
  refunded: "refund_opened",
  refund_claimed: "refund_claimed",
};

function toDecimalString(value: unknown): string | null {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return value.toString();
  return null;
}

function toAddressString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Decodes one raw Soroban contract event into the normalized shape stored
 * in escrow_events. topic[0] is always the event-name Symbol; topic[1+] are
 * the struct's #[topic]-marked fields (in declaration order); `value` is a
 * map of the remaining (data) fields, keyed by field name.
 */
export function decodeEscrowEvent(
  event: rpc.Api.EventResponse,
): NormalizedEscrowEvent | null {
  const topic = event.topic;
  if (!topic || topic.length === 0) return null;

  const eventName = scValToNative(topic[0]!) as string;
  const eventType = EVENT_NAME_TO_TYPE[eventName];
  if (!eventType) return null;

  const topicArgs = topic.slice(1).map((t) => scValToNative(t));
  const data = (scValToNative(event.value) ?? {}) as Record<string, unknown>;

  let fromAddress: string | null = null;
  let toAddress: string | null = null;
  let amount: string | null = null;

  switch (eventType) {
    case "init":
      fromAddress = toAddressString(topicArgs[0]); // organizer
      toAddress = toAddressString(data.asset);
      amount = toDecimalString(data.committed_amount);
      break;
    case "fund":
    case "entry":
      fromAddress = toAddressString(topicArgs[0]); // from
      amount = toDecimalString(data.amount);
      break;
    case "lock":
      amount = toDecimalString(data.balance);
      break;
    case "refund_opened":
      fromAddress = toAddressString(topicArgs[0]); // triggered_by
      break;
    case "refund_claimed":
      toAddress = toAddressString(topicArgs[0]); // payee
      amount = toDecimalString(data.amount);
      break;
    case "winners_set":
    case "distribute":
    case "dispute_hold":
      // No single scalar amount/address applies to these (Vec<Address>,
      // Vec<i128>+fee, or a bool flag) — left null, full event still lands
      // in the row via txHash/ledger for lookup if the raw data is needed.
      break;
  }

  return {
    eventType,
    amount,
    fromAddress,
    toAddress,
    txHash: event.txHash,
    ledger: BigInt(event.ledger),
  };
}

export interface FetchEventsParams {
  server: rpc.Server;
  contractId: string;
  startLedger: number;
}

const LEDGER_RANGE_ERROR = /ledger range:\s*(\d+)\s*-\s*(\d+)/i;
const MAX_RANGE_RETRIES = 5;
const MAX_PAGES = 500;

/**
 * The RPC node's cursor encodes the scanned-through ledger in its high bits
 * (ledger << 32 | txIndex << 20 | opIndex << 12 | eventIndex, per Stellar's
 * TOID scheme) — decoding it tells us how far the *scan* has progressed,
 * independent of how many matching events that scan actually found.
 */
function cursorLedger(cursor: string): number {
  const prefix = cursor.split("-")[0];
  return Number(BigInt(prefix ?? "0") >> 32n);
}

/**
 * Fetches all contract events for one contract from startLedger through the
 * latest ledger, paging via the response cursor.
 *
 * Two non-obvious real-RPC behaviors this has to account for (found via
 * live testing against Testnet, not assumed from docs):
 *
 * 1. The RPC node's actual retention window (oldestLedger) isn't exposed by
 *    getLatestLedger(), and estimating it from a fixed ledger-count constant
 *    is fragile — the window keeps sliding forward as ledgers close every
 *    ~5s, so even the exact oldest-ledger value from one rejection can
 *    already be stale by the time the retry goes out. Rather than guess a
 *    safety margin, retry a few times, re-reading the oldest-allowed ledger
 *    from each fresh rejection, with a small forward buffer.
 *
 * 2. getEvents scans in fixed-size ledger chunks internally and returns
 *    whatever matched *that chunk* — which can legitimately be zero events
 *    even when matching events exist further ahead, still well before the
 *    chain tip. Stopping on `events.length < limit` (a common pattern from
 *    other Stellar event-polling examples) is wrong: it was observed to
 *    truncate a real historical event set after the first empty chunk.
 *    The only reliable "have we reached the tip" signal is the cursor's
 *    own decoded ledger position versus latestLedger.
 */
export async function fetchContractEvents(
  params: FetchEventsParams,
): Promise<{ events: rpc.Api.EventResponse[]; latestLedger: number }> {
  const { server, contractId, startLedger: requestedStart } = params;
  const events: rpc.Api.EventResponse[] = [];
  let cursor: string | undefined;
  let startLedger = requestedStart;
  let latestLedger = startLedger;
  let rangeRetries = 0;

  for (let iteration = 0; iteration < MAX_PAGES; iteration++) {
    let page;
    try {
      page = await server.getEvents(
        cursor
          ? { cursor, filters: [{ type: "contract", contractIds: [contractId] }], limit: 100 }
          : { startLedger, filters: [{ type: "contract", contractIds: [contractId] }], limit: 100 },
      );
    } catch (err) {
      // Soroban RPC JSON-RPC errors surface as plain { code, message }
      // objects, not Error instances — err.message directly, not
      // String(err) (which would stringify to "[object Object]" and never
      // match, silently defeating every retry).
      const message =
        typeof err === "object" && err !== null && "message" in err
          ? String((err as { message: unknown }).message)
          : String(err);
      const match = !cursor && rangeRetries < MAX_RANGE_RETRIES ? message.match(LEDGER_RANGE_ERROR) : null;
      if (!match) throw err;
      startLedger = Number(match[1]) + 5;
      rangeRetries += 1;
      continue;
    }
    latestLedger = page.latestLedger;
    events.push(...page.events);
    if (!page.cursor || cursorLedger(page.cursor) >= latestLedger) break;
    cursor = page.cursor;
  }

  return { events, latestLedger };
}

import { Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { rpc } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { decodeEscrowEvent } from "./stellarEvents.js";

/**
 * Builds a fake rpc.Api.EventResponse matching the ScVal shape the
 * #[contractevent] macro actually produces (verified against real Testnet
 * CLI output during VK-11/VK-21): topic[0] is the event-name Symbol,
 * topic[1+] are the struct's #[topic] fields in declaration order, and
 * `value` is a map of the remaining (data) fields keyed by field name.
 */
function mkEvent(params: {
  eventName: string;
  topicArgs?: xdr.ScVal[];
  dataFields?: Record<string, xdr.ScVal>;
  txHash?: string;
  ledger?: number;
}): rpc.Api.EventResponse {
  const topic = [
    nativeToScVal(params.eventName, { type: "symbol" }),
    ...(params.topicArgs ?? []),
  ];
  const entries = Object.entries(params.dataFields ?? {}).map(
    ([key, val]) =>
      new xdr.ScMapEntry({ key: nativeToScVal(key, { type: "symbol" }), val }),
  );
  const value = xdr.ScVal.scvMap(entries);

  return {
    id: "0000000000000000-0000000000",
    type: "contract",
    ledger: params.ledger ?? 12345,
    ledgerClosedAt: new Date().toISOString(),
    transactionIndex: 1,
    operationIndex: 0,
    inSuccessfulContractCall: true,
    txHash: params.txHash ?? "a".repeat(64),
    topic,
    value,
  } as rpc.Api.EventResponse;
}

const ADDR_A = Keypair.random().publicKey();
const ADDR_B = Keypair.random().publicKey();

describe("decodeEscrowEvent", () => {
  it("decodes escrow_initialized -> init", () => {
    const event = mkEvent({
      eventName: "escrow_initialized",
      topicArgs: [nativeToScVal(ADDR_A, { type: "address" })],
      dataFields: {
        asset: nativeToScVal(ADDR_B, { type: "address" }),
        committed_amount: nativeToScVal(100_0000000n, { type: "i128" }),
      },
    });

    const result = decodeEscrowEvent(event);
    expect(result).toEqual({
      eventType: "init",
      amount: "1000000000",
      fromAddress: ADDR_A,
      toAddress: ADDR_B,
      txHash: "a".repeat(64),
      ledger: 12345n,
    });
  });

  it("decodes funded -> fund", () => {
    const event = mkEvent({
      eventName: "funded",
      topicArgs: [nativeToScVal(ADDR_A, { type: "address" })],
      dataFields: {
        amount: nativeToScVal(50_0000000n, { type: "i128" }),
        new_balance: nativeToScVal(50_0000000n, { type: "i128" }),
      },
    });

    const result = decodeEscrowEvent(event);
    expect(result?.eventType).toBe("fund");
    expect(result?.fromAddress).toBe(ADDR_A);
    expect(result?.amount).toBe("500000000");
  });

  it("decodes entry_deposited -> entry", () => {
    const event = mkEvent({
      eventName: "entry_deposited",
      topicArgs: [nativeToScVal(ADDR_A, { type: "address" })],
      dataFields: {
        amount: nativeToScVal(10_0000000n, { type: "i128" }),
        new_balance: nativeToScVal(10_0000000n, { type: "i128" }),
      },
    });

    const result = decodeEscrowEvent(event);
    expect(result?.eventType).toBe("entry");
    expect(result?.fromAddress).toBe(ADDR_A);
    expect(result?.amount).toBe("100000000");
  });

  it("decodes locked -> lock with the balance as amount, no address", () => {
    const event = mkEvent({
      eventName: "locked",
      dataFields: { balance: nativeToScVal(200_0000000n, { type: "i128" }) },
    });

    const result = decodeEscrowEvent(event);
    expect(result?.eventType).toBe("lock");
    expect(result?.amount).toBe("2000000000");
    expect(result?.fromAddress).toBeNull();
    expect(result?.toAddress).toBeNull();
  });

  it("decodes winners_set with no scalar amount/address", () => {
    const event = mkEvent({
      eventName: "winners_set",
      dataFields: {
        winners: nativeToScVal([ADDR_A, ADDR_B], { type: "address" }),
      },
    });

    const result = decodeEscrowEvent(event);
    expect(result?.eventType).toBe("winners_set");
    expect(result?.amount).toBeNull();
    expect(result?.fromAddress).toBeNull();
    expect(result?.toAddress).toBeNull();
  });

  it("decodes distributed -> distribute with no scalar amount", () => {
    const event = mkEvent({
      eventName: "distributed",
      dataFields: {
        payouts: nativeToScVal([100n, 200n], { type: "i128" }),
        fee: nativeToScVal(15n, { type: "i128" }),
      },
    });

    const result = decodeEscrowEvent(event);
    expect(result?.eventType).toBe("distribute");
    expect(result?.amount).toBeNull();
  });

  it("decodes dispute_hold_set -> dispute_hold with no scalar amount", () => {
    const event = mkEvent({
      eventName: "dispute_hold_set",
      dataFields: { flag: nativeToScVal(true) },
    });

    const result = decodeEscrowEvent(event);
    expect(result?.eventType).toBe("dispute_hold");
    expect(result?.amount).toBeNull();
  });

  it("decodes refunded -> refund_opened, address from the trigger topic", () => {
    const event = mkEvent({
      eventName: "refunded",
      topicArgs: [nativeToScVal(ADDR_A, { type: "address" })],
    });

    const result = decodeEscrowEvent(event);
    expect(result?.eventType).toBe("refund_opened");
    expect(result?.fromAddress).toBe(ADDR_A);
    expect(result?.toAddress).toBeNull();
  });

  it("decodes refund_claimed -> refund_claimed, payee as toAddress", () => {
    const event = mkEvent({
      eventName: "refund_claimed",
      topicArgs: [nativeToScVal(ADDR_B, { type: "address" })],
      dataFields: { amount: nativeToScVal(25_0000000n, { type: "i128" }) },
    });

    const result = decodeEscrowEvent(event);
    expect(result?.eventType).toBe("refund_claimed");
    expect(result?.toAddress).toBe(ADDR_B);
    expect(result?.fromAddress).toBeNull();
    expect(result?.amount).toBe("250000000");
  });

  it("returns null for an event with no known name mapping (e.g. unrelated system event)", () => {
    const event = mkEvent({ eventName: "some_unrelated_event" });
    expect(decodeEscrowEvent(event)).toBeNull();
  });
});

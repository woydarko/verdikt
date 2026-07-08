import { describe, expect, it } from "vitest";
import { InvalidDecimalError, parseDecimalToStroops, stroopsToDecimalString } from "./decimal.js";

describe("parseDecimalToStroops / stroopsToDecimalString", () => {
  it("round-trips whole numbers", () => {
    expect(parseDecimalToStroops("100")).toBe(1_000_000_000n);
    expect(stroopsToDecimalString(1_000_000_000n)).toBe("100");
  });

  it("round-trips fractional amounts", () => {
    expect(parseDecimalToStroops("0.5")).toBe(5_000_000n);
    expect(parseDecimalToStroops("12.3456789")).toBe(123_456_789n);
    expect(stroopsToDecimalString(123_456_789n)).toBe("12.3456789");
  });

  it("computes entry-fee-model totals exactly (no float drift)", () => {
    // 0.1 * 3 famously isn't exact in floating point (0.30000000000000004) —
    // this is exactly the class of bug the fixed-point helper exists to avoid.
    const perEntry = parseDecimalToStroops("0.1");
    const total = perEntry * 3n;
    expect(total).toBe(parseDecimalToStroops("0.3"));
  });

  it("rejects more than 7 decimal places", () => {
    expect(() => parseDecimalToStroops("1.12345678")).toThrow(InvalidDecimalError);
  });

  it("rejects negative numbers", () => {
    expect(() => parseDecimalToStroops("-5")).toThrow(InvalidDecimalError);
  });

  it("rejects non-numeric garbage", () => {
    expect(() => parseDecimalToStroops("abc")).toThrow(InvalidDecimalError);
    expect(() => parseDecimalToStroops("1e10")).toThrow(InvalidDecimalError);
  });

  it("strips trailing zero fraction digits on the way back to a string", () => {
    expect(stroopsToDecimalString(1_500_000_00n)).toBe("15");
    expect(stroopsToDecimalString(1_050_000_0n)).toBe("1.05");
  });
});

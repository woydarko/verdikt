import { describe, expect, it } from "vitest";
import { seedOrder } from "./seeding.js";

describe("seedOrder", () => {
  it("matches the well-known standard bracket seeding sequences", () => {
    expect(seedOrder(2)).toEqual([1, 2]);
    expect(seedOrder(4)).toEqual([1, 4, 2, 3]);
    expect(seedOrder(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
    expect(seedOrder(16)).toEqual([1, 16, 8, 9, 4, 13, 5, 12, 2, 15, 7, 10, 3, 14, 6, 11]);
  });

  it("rejects non-power-of-two sizes", () => {
    expect(() => seedOrder(6)).toThrow();
    expect(() => seedOrder(1)).toThrow();
    expect(() => seedOrder(0)).toThrow();
  });

  it("seed 1 and seed 2 are always in opposite halves (only meet in the final)", () => {
    for (const size of [4, 8, 16, 32]) {
      const order = seedOrder(size);
      const idx1 = order.indexOf(1);
      const idx2 = order.indexOf(2);
      expect(Math.floor(idx1 / (size / 2))).not.toBe(Math.floor(idx2 / (size / 2)));
    }
  });

  it("produces a permutation of 1..n with no duplicates", () => {
    for (const size of [2, 4, 8, 16, 32, 64]) {
      const order = seedOrder(size);
      expect(new Set(order).size).toBe(size);
      expect([...order].sort((a, b) => a - b)).toEqual(Array.from({ length: size }, (_, i) => i + 1));
    }
  });
});

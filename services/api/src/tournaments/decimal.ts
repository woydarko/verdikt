/**
 * Fixed-point helpers for XLM amounts (7 decimal places, "stroops" as the
 * smallest unit — matches Stellar's own asset precision). Amounts travel
 * through the API as decimal strings, not floats, specifically so
 * committedAmount/entryFeeAmount arithmetic (VK-12's server-side
 * entry-fee-model cross-check) can't be defeated by floating-point
 * rounding.
 */
const DECIMALS = 7;
const SCALE = 10n ** BigInt(DECIMALS);
const DECIMAL_PATTERN = /^\d+(\.\d{1,7})?$/;

export class InvalidDecimalError extends Error {}

export function parseDecimalToStroops(value: string): bigint {
  if (!DECIMAL_PATTERN.test(value)) {
    throw new InvalidDecimalError(`not a valid non-negative decimal (max ${DECIMALS} places): ${value}`);
  }
  const [whole = "0", frac = ""] = value.split(".");
  const paddedFrac = frac.padEnd(DECIMALS, "0");
  return BigInt(whole) * SCALE + BigInt(paddedFrac);
}

export function stroopsToDecimalString(value: bigint): string {
  const whole = value / SCALE;
  const frac = (value % SCALE).toString().padStart(DECIMALS, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

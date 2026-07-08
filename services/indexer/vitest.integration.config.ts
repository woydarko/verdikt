import { defineConfig } from "vitest/config";

// Hits real Stellar Testnet RPC (getEvents against a live deployed contract)
// and a real local Postgres — not part of the default fast unit-test run.
export default defineConfig({
  test: {
    include: ["src/**/*.integration.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});

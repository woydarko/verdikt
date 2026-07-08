import { defineConfig } from "vitest/config";

// Separate from the default vitest config (run via `pnpm test`): these
// tests hit real Stellar Testnet (shell out to the Stellar CLI to deploy a
// fresh contract instance, then build/sign/submit/confirm real
// transactions against it) and are slow + network-dependent, so they are
// not part of the default fast unit-test run.
export default defineConfig({
  test: {
    include: ["src/**/*.integration.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});

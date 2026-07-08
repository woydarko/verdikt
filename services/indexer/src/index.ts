import { rpc } from "@stellar/stellar-sdk";
import { loadIndexerConfig } from "./config.js";
import { createPool } from "./db.js";
import { pollOnce } from "./run.js";

async function main() {
  const config = loadIndexerConfig();
  const pool = createPool(config.databaseUrl);
  const server = new rpc.Server(config.sorobanRpcUrl);

  console.log(`[indexer] starting, poll interval ${config.pollIntervalMs}ms`);

  for (;;) {
    try {
      const results = await pollOnce(pool, server);
      for (const r of results) {
        if (r.fetched > 0) {
          console.log(
            `[indexer] ${r.escrowContractId}: fetched ${r.fetched}, inserted ${r.inserted}`,
          );
        }
      }
    } catch (err) {
      console.error("[indexer] poll failed:", err);
    }
    await new Promise((resolve) => setTimeout(resolve, config.pollIntervalMs));
  }
}

main().catch((err) => {
  console.error("[indexer] fatal:", err);
  process.exit(1);
});

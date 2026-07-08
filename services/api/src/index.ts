import { buildApp } from "./app.js";

async function main() {
  const app = await buildApp();
  const port = Number(process.env.API_PORT ?? 3000);
  await app.listen({ port, host: "0.0.0.0" });
}

main().catch((err) => {
  console.error("[api] fatal:", err);
  process.exit(1);
});

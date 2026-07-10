import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(dirname, "./src"),
    },
  },
  server: {
    port: 5173,
  },
  // @creit.tech/stellar-wallets-kit's dependency graph (via
  // @hot-wallet/sdk -> @near-js/crypto -> randombytes) references Node's
  // `global`, which doesn't exist in the browser — confirmed live: this
  // threw a synchronous ReferenceError during module evaluation that
  // silently aborted the entire React mount (empty #root, no visible
  // console error). Vite pre-bundles the whole package as one chunk
  // regardless of which named exports are actually used, so scoping
  // imports to only Freighter/LOBSTR/Albedo/xBull modules doesn't avoid
  // this on its own — the standard fix is this define.
  define: {
    global: "globalThis",
  },
});

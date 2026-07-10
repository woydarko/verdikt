# Verdikt — Fair verdicts, locked prizes.

Verdikt is an esports tournament platform that combines an AI dispute
moderator with an on-chain escrow-secured prize pool on Stellar — think
Challonge, but with AI and blockchain.

## The problem

Community and semi-pro esports tournaments commonly face two trust problems:

1. **Custody risk.** The prize pool (from the organizer and/or participant
   entry fees) sits in the organizer's bank account or wallet until the
   tournament ends. Nothing forces that money to actually reach the winner.
2. **Conflict of interest.** When a match result is disputed, the decision
   rests entirely on the organizer — the same party who holds the funds.

## The solution

- The moment a tournament is created, the prize pool is locked in a
  **Soroban smart-contract escrow** — the organizer is technically incapable
  of withdrawing it.
- When a result is disputed, an **AI agent** reviews the submitted evidence
  and issues a reasoned recommended verdict as a neutral first layer of
  arbitration — it never holds signing authority; it only recommends.
- Once the tournament ends, prizes are **automatically distributed on-chain**
  to winners' wallets, publicly verifiable on
  [Stellar Expert](https://stellar.expert/explorer/testnet).

Built for the APAC Stellar Hackathon (Rise In × Stellar), Local Finance &
Real World Access track. See `Verdikt_PRD_v1.0.md` Section 0 for the full
submission framing, and Section 3 for the detailed application flow.

## Architecture

```
apps/web/          React 18 + TypeScript + Vite frontend
services/api/      Fastify + TypeScript backend (REST API at /api/v1)
services/indexer/  Node worker that mirrors on-chain escrow events into Postgres
contracts/escrow/  Soroban (Rust) smart contract — the escrow itself
```

| Layer | Technology |
|---|---|
| Frontend | React 18 + TypeScript + Vite, TailwindCSS + shadcn/ui, Zustand + TanStack Query |
| Wallet integration | Stellar Wallets Kit (Freighter / LOBSTR / Albedo / xBull) — non-custodial |
| Backend | Node.js 20 + Fastify + Prisma + PostgreSQL 16 + Redis 7 |
| Blockchain | Stellar Testnet, Soroban smart contract escrow |
| AI moderation | OpenRouter API, `z-ai/glm-5.2` model (server-side only) |
| Auth | Wallet-signature (SEP-10-style) challenge → JWT |

Full technical detail — database schema, API list, contract spec, security
architecture — is in `Verdikt_PRD_v1.0.md`.

## Running it locally

See `CONTRIBUTING.md` for the full prerequisite list and — importantly —
several toolchain gotchas (Rust/Windows linker setup, Soroban build target,
dotenv-loading quirks, wallet-kit browser bundling) that will otherwise cost
real setup time.

```bash
# 1. Install dependencies
pnpm install

# 2. Start local Postgres + Redis
docker compose up -d

# 3. Copy env templates and fill in real values
cp .env.example services/api/.env
cp apps/web/.env.example apps/web/.env
# services/api/.env needs: DATABASE_URL, REDIS_URL, JWT keys,
# STELLAR_BACKEND_SECRET (a funded Testnet keypair), OPENROUTER_API_KEY,
# PLATFORM_FEE_BPS, PLATFORM_FEE_RECIPIENT, ESCROW_WASM_HASH (see
# CONTRIBUTING.md's "Deploying the escrow contract" section to produce this).

# 4. Run migrations
pnpm --filter @verdikt/api run db:migrate:deploy

# 5. Start everything
pnpm dev
```

Frontend: http://localhost:5173 · API: http://localhost:3000/api/v1

## Testing

```bash
pnpm test              # unit tests (all packages)
pnpm --filter @verdikt/api run test:integration   # requires real .env (hits live OpenRouter + Testnet)
cargo test --features testutils                    # contract tests (from contracts/escrow)
```

## Status

Testnet-only MVP. Known accepted limitations for this phase (evidence is
URL-only rather than uploaded, no non-admin dispute-hold timeout, no
anti-fraud detection yet, etc.) are documented in `Verdikt_PRD_v1.0.md`
Section 1.5.

# Contributing to Verdikt

## Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Node.js | 20 LTS (v24 also verified working) | `pnpm` workspace at repo root |
| pnpm | 10.x | `packageManager` pinned in root `package.json` |
| Rust | stable, **GNU host toolchain** | see "Rust toolchain on Windows" below |
| Docker + Compose | latest | for local Postgres/Redis (VK-2) |
| Stellar CLI | latest | `contracts/escrow` build/deploy |

## Rust toolchain on Windows — three gotchas that will otherwise cost you an afternoon

### 1. You need a native linker, and it is not bundled with `rustup`

`rustup`'s default Windows install assumes either Visual Studio Build Tools (MSVC)
or a MinGW-w64 toolchain is already present — neither ships with `rustup` itself.
Without one, even a pure `wasm32` build fails, because build-script/proc-macro
crates (`serde_derive`, `quote`, etc. — pulled in transitively by `soroban-sdk`)
still compile for the **host** target first.

This repo uses the **GNU** host toolchain (`stable-x86_64-pc-windows-gnu`) paired
with the WinLibs MinGW-w64 distribution, not MSVC — it's a much smaller install
(~150–300MB vs. several GB for VS Build Tools) and needs no separate Visual Studio
setup:

```powershell
winget install --id Rustlang.Rustup -e
winget install --id BrechtSanders.WinLibs.POSIX.UCRT -e
rustup toolchain install stable-x86_64-pc-windows-gnu
rustup default stable-x86_64-pc-windows-gnu
```

The repo's `rust-toolchain.toml` pins `channel = "stable-x86_64-pc-windows-gnu"`
explicitly — do not change this back to a bare `"stable"` on Windows, since
`rustup` will silently resolve that to whichever host triple was installed
first (commonly MSVC), re-introducing the missing-linker failure for anyone
who only has the GNU toolchain installed.

If you're on macOS/Linux, none of this applies — a system linker (`clang`/`gcc`)
is already present and `rustup`'s default toolchain works as-is.

### 2. Target is `wasm32v1-none`, not `wasm32-unknown-unknown`

Current `soroban-sdk` (26.x) refuses to build against `wasm32-unknown-unknown`
on rustc 1.84+: that target gained `reference-types`/`multi-value` features by
default which the Soroban VM does not yet support. `soroban-sdk`'s own build
script panics with a clear message if you hit this — the fix is to build for
`wasm32v1-none` instead, which is what this repo's `rust-toolchain.toml`,
`contracts/escrow/Cargo.toml`, and CI all target:

```bash
rustup target add wasm32v1-none
cargo build --target wasm32v1-none --release
```

Don't use `wasm32-unknown-unknown` in any new build/deploy/CI script for this
repo — it will fail on any sufficiently recent rustc.

### 3. `Cargo.lock` is committed on purpose — don't `cargo update` it casually

`contracts/escrow/Cargo.lock` pins `ed25519-dalek` to `2.2.0`. Cargo's default
resolver picks `ed25519-dalek 3.0.0` transitively via `soroban-env-host`, which
fails to compile under the `testutils` feature (a `rand_core` 0.6 vs. 0.10
trait mismatch — an upstream version-skew bug, not something in our code). If
you need to bump contract dependencies, re-verify `cargo test --features
testutils` still compiles before committing an updated lockfile, and re-pin
with `cargo update -p ed25519-dalek@3.0.0 --precise 2.2.0` if the resolver
picks the broken version again.

### 4. `cargo llvm-cov` doesn't work on this GNU toolchain — don't re-attempt it

We wanted a real line-coverage % for `contracts/escrow` against PRD 10.1's
"≥90%" target. `cargo-llvm-cov` installs fine, but running it fails:

```
error[E0463]: can't find crate for `profiler_builtins`
```

The `stable-x86_64-pc-windows-gnu` toolchain this repo uses (see gotcha #1
above) does not ship the `profiler_builtins` component needed for
`-C instrument-coverage`, and there's no `rustup component add` fix for it —
it's a gap in how that host target's `rust-std` is packaged, not a missing
step. Switching to MSVC just to get coverage numbers isn't worth reintroducing
gotcha #1's whole VS Build Tools install for.

If you need real coverage numbers, either run `cargo llvm-cov` on macOS/Linux
CI (where the standard toolchain ships `profiler_builtins`), or fall back to
a manual per-function coverage read the way VK-9 did: confirm every
state-changing function has a happy-path test, every rejection-branch test,
and real-token-balance assertions rather than only internal-counter checks.
Don't re-attempt this on a Windows/GNU dev box — it's a known dead end here.

## Deploying the escrow contract (Testnet)

MVP uses immutable per-tournament escrow instances (PRD Section 8.5), not a
shared factory contract — so "deploying" happens in two steps:

```bash
# 1. Build + upload the WASM once (or whenever the contract code changes).
#    Records the resulting wasm hash + network config in deployments/<network>.json.
scripts/deploy-contract.sh testnet vk-admin

# 2. Instantiate one new instance per tournament from that wasm hash, then
#    call init() on it. This is what VK-12 (Tournaments API) does
#    programmatically via the JS SDK; the script is for manual testing/demo
#    seeding (VK-40) without the API running.
scripts/deploy-instance.sh testnet vk-admin \
  <admin-address> <organizer-address> <asset-contract-id> \
  '[70,20,10]' <committed-amount-stroops> <platform-fee-bps> <fee-recipient-address>
```

`stellar keys generate <alias> --network testnet --fund` creates and funds a
Testnet identity via Friendbot. `stellar contract id asset --asset native
--network testnet` returns the native XLM asset's Soroban contract ID, useful
as the `asset` parameter for a quick manual test.

`deployments/testnet.json` records real deployment history (wasm hash,
upload tx, and any demo instance IDs + transaction hashes) — it's committed
on purpose, same reasoning as `Cargo.lock`: this is Testnet only, no real
value at stake, and having the actual deployed contract IDs and tx hashes in
the repo is more useful than not.

## Stellar CLI `--network <alias>` may stop resolving its passphrase after an update

On stellar CLI 25.1.0, `stellar contract deploy --network testnet` started
failing with `rpc-url is used but network passphrase is missing, use
--network-passphrase or STELLAR_NETWORK_PASSPHRASE` — even though `stellar
network ls -l` shows the `testnet` alias configured correctly with both a
rpc_url and a network_passphrase. Root cause not identified (possibly a
regression in that CLI version's alias-resolution path); the workaround is to
pass `--rpc-url https://soroban-testnet.stellar.org --network-passphrase
"Test SDF Network ; September 2015"` explicitly instead of `--network
testnet`, which does work. If `scripts/deploy-contract.sh` /
`scripts/deploy-instance.sh` hit this too, apply the same substitution there.

## Soroban RPC `getEvents` — pagination gotcha (VK-21)

If you're paging through `server.getEvents(...)` results (the indexer does
this in `services/indexer/src/stellarEvents.ts`), don't stop paging just
because a page comes back with `events.length < limit`. The RPC node scans
in fixed-size internal ledger chunks and returns whatever matched *that
chunk* — a chunk can legitimately contain zero matching events even when
real matches exist later, well before the actual chain tip. Confirmed live
against Testnet: a real historical event set was silently truncated after
the first empty chunk before this was caught.

The reliable way to know you've actually reached the tip is to decode the
returned `cursor` (it encodes the scanned-through ledger in its high bits —
`Number(BigInt(cursor.split("-")[0]) >> 32n)`) and keep paging until that
ledger reaches `latestLedger` from the response. See `cursorLedger()` /
`fetchContractEvents()` for the implementation.

Separately: `startLedger` has to fall within the RPC node's retention
window, but that window keeps sliding forward every ~5s — even the exact
`oldestLedger` value from one rejection can be stale by the time a retry
using it goes out. `fetchContractEvents()` retries a few times with a small
forward buffer rather than assuming one retry is enough.

## `services/api/.env` isn't loaded by every integration test the same way (VK-17)

Integration test files (`src/**/*.integration.test.ts`) were relying on
`.env` loading as an *incidental side effect* of constructing a
`PrismaClient()` — `@prisma/client`'s runtime bundles its own `dotenv`
call, which happens to populate the whole `.env` file into `process.env`,
not just `DATABASE_URL`. A test file with no Prisma import at all (e.g.
`aiModeration.integration.test.ts`, which only calls an external AI API and
never touches the database) got a genuinely empty `process.env` as a
result — confirmed live: `OPENROUTER_API_KEY` read as `undefined` even
though it was set correctly in `.env`, purely because that one file never
happened to construct a `PrismaClient`.

Fixed with an explicit `setupFiles: ["./vitest.setup.integration.ts"]` in
`vitest.integration.config.ts` (that file just does `import "dotenv/config"`)
so `.env` loading no longer depends on which unrelated modules a given test
file happens to import.

## Frontend: two gotchas found getting VK-25 to actually render (not assumed)

**`@creit.tech/stellar-wallets-kit`'s `allowAllModules()` silently kills the
entire React mount.** It pulls in `HotWalletModule`, whose dependency chain
(`@hot-wallet/sdk` → `@near-js/crypto` → `randombytes`) references Node's
`global`, which doesn't exist in the browser. This throws a synchronous
`ReferenceError` during module evaluation — before React ever calls
`.render()` — leaving `#root` completely empty with **no visible console
error** (confirmed live: `preview_screenshot` hung, `#root.innerHTML` was
empty, and `preview_console_logs` showed nothing; the actual error only
surfaced by directly `import()`-ing the module in the page's own console).
Fixed two ways, both needed: `apps/web/src/lib/wallet.ts` scopes the kit to
only the four wallets PRD 5.2 names (`FreighterModule`/`LobstrModule`/
`AlbedoModule`/`xBullModule`) instead of `allowAllModules()`; and
`apps/web/vite.config.ts` adds `define: { global: "globalThis" }`, because
Vite pre-bundles the whole package as one opaque chunk regardless of which
named exports are actually used, so scoping the imports alone didn't avoid
the `HotWalletModule` code path.

**`CORS_ORIGIN` existed since the scaffold but nothing ever registered a
CORS plugin.** Every backend integration test uses `curl`-equivalent
requests (Fastify's `.inject()` or direct HTTP), which don't enforce CORS,
so this went unnoticed until an actual browser (`apps/web`) made the first
real cross-origin request and got silently blocked (no
`Access-Control-Allow-Origin` header, `fetch` failed with a generic "Failed
to fetch" and no further detail). Fixed by registering `@fastify/cors` in
`services/api/src/app.ts` using the `CORS_ORIGIN` env var that was already
there, unused.

## Verifying a clean setup

```bash
# Rust / contract side
cargo fmt --check
cargo clippy --target wasm32v1-none --release -- -D warnings
cargo clippy --all-targets --features testutils -- -D warnings
cargo test --features testutils
cargo build --target wasm32v1-none --release

# Node / TS side
pnpm install
pnpm exec eslint .
pnpm exec prettier --check .
pnpm -r --if-present run typecheck
```

All of the above must pass before opening a PR (see VK-3 for the CI pipeline
that enforces this automatically).

#!/usr/bin/env bash
# Builds contracts/escrow and uploads its WASM to the given network,
# recording the resulting wasm hash in deployments/<network>.json.
#
# MVP uses immutable per-tournament escrow instances (PRD Section 8.5), not
# a factory contract — so this script uploads the WASM once (or re-uploads
# on a code change) and the backend (VK-12) later calls `stellar contract
# deploy --wasm-hash <hash>` per tournament to instantiate a fresh, separate
# instance from this same uploaded code, then calls init() on it. The value
# this script produces for the rest of the app is the wasm hash + network
# config, not a single shared contract ID.
#
# Usage: scripts/deploy-contract.sh <network> <source-identity>
#   scripts/deploy-contract.sh testnet vk-admin

set -euo pipefail

NETWORK="${1:?Usage: $0 <network> <source-identity>}"
SOURCE="${2:?Usage: $0 <network> <source-identity>}"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WASM_PATH="$REPO_ROOT/target/wasm32v1-none/release/verdikt_escrow.wasm"
DEPLOYMENTS_DIR="$REPO_ROOT/deployments"
OUT_FILE="$DEPLOYMENTS_DIR/${NETWORK}.json"

echo "==> Building contracts/escrow (locked, wasm32v1-none)"
(cd "$REPO_ROOT" && cargo build --target wasm32v1-none --release --locked)

echo "==> Uploading WASM to $NETWORK (source: $SOURCE)"
UPLOAD_OUTPUT="$(stellar contract upload \
  --wasm "$WASM_PATH" \
  --source "$SOURCE" \
  --network "$NETWORK" 2>&1)"
echo "$UPLOAD_OUTPUT"

WASM_HASH="$(echo "$UPLOAD_OUTPUT" | tail -n 1 | tr -d '\r')"
if [ -z "$WASM_HASH" ]; then
  echo "error: could not parse wasm hash from upload output" >&2
  exit 1
fi

mkdir -p "$DEPLOYMENTS_DIR"
cat > "$OUT_FILE" <<JSON
{
  "network": "$NETWORK",
  "wasmHash": "$WASM_HASH",
  "wasmPath": "target/wasm32v1-none/release/verdikt_escrow.wasm",
  "uploadedBy": "$SOURCE",
  "uploadedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
JSON

echo "==> Wrote $OUT_FILE"
cat "$OUT_FILE"

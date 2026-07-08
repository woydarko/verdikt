#!/usr/bin/env bash
# Instantiates one new TournamentEscrow instance from the wasm hash recorded
# by scripts/deploy-contract.sh, then calls init() on it. This is what the
# backend (VK-12, tournament creation) does programmatically per tournament
# via the JS SDK; this script exists for manual testing/demo seeding
# (VK-40) without needing the API running.
#
# Usage: scripts/deploy-instance.sh <network> <source-identity> <admin-address> \
#          <organizer-address> <asset-contract-id> <prize-splits-json> \
#          <committed-amount> <platform-fee-bps> <fee-recipient-address>
#
# Example (native XLM testnet, single winner-take-all rank, 1.5% fee):
#   scripts/deploy-instance.sh testnet vk-admin \
#     $(stellar keys public-key vk-admin) $(stellar keys public-key vk-organizer) \
#     CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC \
#     '[100]' 500000000 150 $(stellar keys public-key vk-fee-recipient)

set -euo pipefail

NETWORK="${1:?network required}"
SOURCE="${2:?source identity required}"
ADMIN="${3:?admin address required}"
ORGANIZER="${4:?organizer address required}"
ASSET="${5:?asset contract id required}"
PRIZE_SPLITS="${6:?prize splits JSON array required, e.g. '[70,20,10]'}"
COMMITTED_AMOUNT="${7:?committed amount (stroops) required}"
PLATFORM_FEE_BPS="${8:?platform fee bps required}"
FEE_RECIPIENT="${9:?fee recipient address required}"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPLOYMENT_FILE="$REPO_ROOT/deployments/${NETWORK}.json"

if [ ! -f "$DEPLOYMENT_FILE" ]; then
  echo "error: $DEPLOYMENT_FILE not found — run scripts/deploy-contract.sh first" >&2
  exit 1
fi

WASM_HASH="$(grep -o '"wasmHash": *"[^"]*"' "$DEPLOYMENT_FILE" | sed 's/.*"\([0-9a-f]*\)"$/\1/')"
if [ -z "$WASM_HASH" ]; then
  echo "error: could not read wasmHash from $DEPLOYMENT_FILE" >&2
  exit 1
fi

echo "==> Deploying new instance from wasm hash $WASM_HASH"
CONTRACT_ID="$(stellar contract deploy \
  --wasm-hash "$WASM_HASH" \
  --source "$SOURCE" \
  --network "$NETWORK" | tail -n 1 | tr -d '\r')"
echo "Contract ID: $CONTRACT_ID"

echo "==> Calling init()"
stellar contract invoke \
  --id "$CONTRACT_ID" \
  --source "$SOURCE" \
  --network "$NETWORK" \
  -- init \
  --admin "$ADMIN" \
  --organizer "$ORGANIZER" \
  --asset "$ASSET" \
  --prize_splits "$PRIZE_SPLITS" \
  --committed_amount "$COMMITTED_AMOUNT" \
  --platform_fee_bps "$PLATFORM_FEE_BPS" \
  --fee_recipient "$FEE_RECIPIENT"

echo "==> Done. Contract ID: $CONTRACT_ID"

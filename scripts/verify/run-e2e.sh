#!/usr/bin/env bash
# Strict local verification pipeline for the WebUI + collector.
#
# Usage (from repository root):
#   bash scripts/verify/run-e2e.sh                 # build, deploy, verify, run e2e + Go checks
#   bash scripts/verify/run-e2e.sh --verify-only  # only assert served assets equal dist/
#
# Rationale: a previous batch had `npm run build` fail inside an `&&` list under
# `set -e`, so a stale dist was deployed and e2e still reported green. Every step
# here is a plain command under `set -euo pipefail`, and the served HTML/assets
# are byte-compared with the freshly built dist before any test runs.

set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$ROOT"

WEBUI=extension/adminext/webui-react
COMPOSE=scripts/verify/compose.yaml
DIST="$WEBUI/dist"
BINARY=bin/customcol-verify-linux
BASE_URL=${VERIFY_BASE_URL:-http://127.0.0.1:18088}
VERIFY_ONLY=0

for arg in "$@"; do
  case "$arg" in
    --verify-only) VERIFY_ONLY=1 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

step() { printf '\n==> %s\n' "$1"; }

verify_served_assets() {
  step 'Verify served HTML/assets match dist (byte-for-byte)'
  curl -fsS "$BASE_URL/ui/" -o "$TMP/index.html"
  if ! cmp -s "$TMP/index.html" "$DIST/index.html"; then
    echo 'FAIL: served /ui/ differs from dist/index.html (stale deployment?)' >&2
    exit 1
  fi

  local assets
  assets=$(grep -o '/ui/assets/[^"]*' "$DIST/index.html" || true)
  if [[ -z "$assets" ]]; then
    echo 'FAIL: dist/index.html references no /ui/assets/*' >&2
    exit 1
  fi

  local count=0 asset name
  while IFS= read -r asset; do
    [[ -n "$asset" ]] || continue
    name=${asset##*/}
    curl -fsS "$BASE_URL$asset" -o "$TMP/$name"
    if ! cmp -s "$TMP/$name" "$DIST/assets/$name"; then
      echo "FAIL: served $asset differs from dist asset (stale deployment?)" >&2
      exit 1
    fi
    count=$((count + 1))
  done <<< "$assets"
  echo "OK: index.html + $count assets match"
}

if [[ "$VERIFY_ONLY" -eq 0 ]]; then
  step 'Frontend build (tsc -b && vite build)'
  npm --prefix "$WEBUI" run build

  step 'Cross-compile Linux collector binary (go:embed dist)'
  CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -o "$BINARY" ./cmd/customcol

  step 'Recreate collector container and wait for healthy'
  docker compose -f "$COMPOSE" up -d --force-recreate collector --wait
fi

verify_served_assets

if [[ "$VERIFY_ONLY" -eq 0 ]]; then
  step 'Playwright e2e'
  npm --prefix "$WEBUI" run test:e2e

  step 'Go tests and full build'
  go test ./extension/adminext/...
  go build ./...
fi

step 'Verification passed'

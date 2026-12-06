#!/usr/bin/env bash
# S4.5 Phase C browser run (offline: no provider, no paid call). Starts an ISOLATED stack (API 3045, web 5215, DB keyif_ai_rules), seeds two disposable designs
# (s45-seed.mjs), runs apps/web/e2e/s45-alternatives.spec.ts once, tears everything down. Evidence: /tmp/renoda-s4-5/browser/.
#   bash apps/web/e2e/support/s45-run.sh
# The API process loads DATABASE_URL from the repo .env itself; this script never reads, prints or logs it. ANTHROPIC_API_KEY is a dummy (no provider is needed).
set -u
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
SUP="$ROOT/apps/web/e2e/support"
ENVFILE="$ROOT/.env"; [ -f "$ROOT/apps/api/.env" ] && ENVFILE="$ROOT/apps/api/.env"
API_PORT=3045; WEB_PORT=5215
OUT="${S45_OUT_DIR:-/tmp/renoda-s4-5/browser}"  # open-gate run: S45_OUT_DIR=/tmp/renoda-s4-5/browser-open
mkdir -p "$OUT"
for p in $API_PORT $WEB_PORT; do
  if lsof -nP -iTCP:$p -sTCP:LISTEN >/dev/null 2>&1; then echo "port $p is busy; refusing to start" >&2; exit 3; fi
done
PIDS=()
cleanup() { for pid in ${PIDS[@]+"${PIDS[@]}"}; do [ -n "$pid" ] && kill "$pid" 2>/dev/null; done; sleep 1; for pid in ${PIDS[@]+"${PIDS[@]}"}; do [ -n "$pid" ] && kill -9 "$pid" 2>/dev/null; done; rm -rf "$ROOT/apps/api/.s45-dist"; }
trap cleanup EXIT
wait_port() { for _ in $(seq 1 90); do lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1 && return 0; sleep 1; done; echo "port $1 did not open" >&2; return 1; }

cd "$ROOT/apps/api" || exit 1
rm -rf .s45-dist; pnpm exec tsc -p tsconfig.build.json --outDir .s45-dist --incremental false >"$OUT/build.log" 2>&1 || { echo "API build failed (see $OUT/build.log)" >&2; exit 4; }
node --env-file="$ENVFILE" "$SUP/s45-seed.mjs" "$OUT/fixture-private.json" || exit 5

# Phase B flags: the dev routes on, one solver worker (the routes answer 503 ALT_POOL_REQUIRED without a pool). Throttling is skipped outside production.
env ANTHROPIC_API_KEY=offline-dummy-key API_PORT=$API_PORT NODE_ENV=development RATE_LIMIT_ENABLED=false AI_DESIGN_ALTERNATIVES_DEV=on AI_SOLVER_WORKERS=1 \
  CORS_ORIGINS="http://localhost:$WEB_PORT" WEB_PUBLIC_URL="http://localhost:$WEB_PORT" \
  node .s45-dist/main.js >"$OUT/api.log" 2>&1 & PIDS+=($!)
wait_port $API_PORT || { echo "API did not start (see $OUT/api.log)" >&2; exit 6; }

cd "$ROOT/apps/web" || exit 1
VITE_DESIGN_ALTERNATIVES_DEV=on WEB_DEV_PORT=$WEB_PORT WEB_DEV_API_PROXY="http://127.0.0.1:$API_PORT" node node_modules/vite/bin/vite.js --port $WEB_PORT --strictPort >"$OUT/web.log" 2>&1 & PIDS+=($!)
wait_port $WEB_PORT || exit 6

# The spec process gets a BLANK ANTHROPIC_API_KEY; DATABASE_URL is loaded by node from the env file, never printed.
ANTHROPIC_API_KEY= E2E_BASE_URL="http://localhost:$WEB_PORT" S45_BROWSER=1 S45_REQUIRE_GATE="${S45_REQUIRE_GATE:-}" S45_FIXTURE="$OUT/fixture-private.json" S45_OUT="$OUT" S45_SUPPORT="$SUP" \
  node --env-file="$ENVFILE" node_modules/@playwright/test/cli.js test e2e/s45-alternatives.spec.ts --project=desktop --reporter=list --output="$OUT/pw-output" 2>&1 | tee "$OUT/playwright.log"
RC=${PIPESTATUS[0]}
echo "spec exit code: $RC; evidence: $OUT/result.json"
exit $RC

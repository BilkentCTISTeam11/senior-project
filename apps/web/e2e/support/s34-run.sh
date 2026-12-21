#!/usr/bin/env bash
# S3.4 browser run through the cumulative ledger proxy. Starts an ISOLATED stack (API 3041, web 5214, ledger proxy 8921, DB keyif_ai_rules),
# seeds a disposable user/design, runs apps/web/e2e/s34-live-browser.spec.ts once, tears everything down.
#
#   offline rehearsal (no real provider, scripted upstream, scratch ledger):  bash apps/web/e2e/support/s34-run.sh offline
#   LIVE (real provider, paid; shared ledger; needs the owner's go):
#     S34_LEDGER=/tmp/renoda-s3-4/live/provider-ledger-ab.json S34_CAP_HTTP=200 S34_CAP_USD=2.00 bash apps/web/e2e/support/s34-run.sh live
#
# The API process loads ANTHROPIC_API_KEY (live) and DATABASE_URL from the repo .env itself; this script never reads, prints or logs them
# (offline sets a dummy key in the API process env, so the real key can never be used). Offline never reaches api.anthropic.com: the proxy's upstream is
# the local scripted provider and its test-mode guard allows 127.0.0.1 only.
set -u
MODE="${1:-}"
[ "$MODE" = offline ] || [ "$MODE" = live ] || { echo "usage: s34-run.sh offline|live" >&2; exit 2; }
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
SUP="$ROOT/apps/web/e2e/support"
ENVFILE="$ROOT/.env"; [ -f "$ROOT/apps/api/.env" ] && ENVFILE="$ROOT/apps/api/.env"
API_PORT=3041; WEB_PORT=5214; PROXY_PORT=8921; PROV_PORT=8931
BASE=/tmp/renoda-s3-4/browser
if [ "$MODE" = offline ]; then OUT="$BASE/offline"; LEDGER="${S34_LEDGER:-$OUT/ledger.json}"; CAP_HTTP="${S34_CAP_HTTP:-200}"; CAP_USD="${S34_CAP_USD:-2.00}"
else OUT="$BASE"; LEDGER="${S34_LEDGER:?live needs S34_LEDGER (the shared ledger file)}"; CAP_HTTP="${S34_CAP_HTTP:?live needs S34_CAP_HTTP}"; CAP_USD="${S34_CAP_USD:?live needs S34_CAP_USD}"; fi
if [ "$MODE" = live ] && [ "${S34_CONFIRM_PAID:-}" != yes ]; then echo "live mode is paid: set S34_CONFIRM_PAID=yes (owner go required)" >&2; exit 2; fi
mkdir -p "$OUT" "$(dirname "$LEDGER")"
for p in $API_PORT $WEB_PORT $PROXY_PORT $PROV_PORT; do
  if lsof -nP -iTCP:$p -sTCP:LISTEN >/dev/null 2>&1; then
    if [ "$p" = $PROV_PORT ] && [ "$MODE" = live ]; then continue; fi
    echo "port $p is busy; refusing to start" >&2; exit 3; fi
done
PIDS=()
cleanup() { for pid in ${PIDS[@]+"${PIDS[@]}"}; do [ -n "$pid" ] && kill "$pid" 2>/dev/null; done; sleep 1; for pid in ${PIDS[@]+"${PIDS[@]}"}; do [ -n "$pid" ] && kill -9 "$pid" 2>/dev/null; done; rm -rf "$ROOT/apps/api/.s34-dist"; }
trap cleanup EXIT
wait_port() { for _ in $(seq 1 90); do lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1 && return 0; sleep 1; done; echo "port $1 did not open" >&2; return 1; }

cd "$ROOT/apps/api" || exit 1
rm -rf .s34-dist; pnpm exec tsc -p tsconfig.build.json --outDir .s34-dist --incremental false >"$OUT/build.log" 2>&1 || { echo "API build failed (see $OUT/build.log)" >&2; exit 4; }
node --env-file="$ENVFILE" "$SUP/s34-seed.mjs" "$OUT/fixture-private.json" || exit 5

UP_ENV=(); API_KEY_ENV=()
if [ "$MODE" = offline ]; then
  S34_PROVIDER_PORT=$PROV_PORT S34_PROVIDER_LOG="$OUT/scripted/provider.jsonl" node "$SUP/s34-scripted-provider.mjs" >"$OUT/provider.out" 2>&1 & PIDS+=($!)
  wait_port $PROV_PORT || exit 6
  UP_ENV=(S34_PROXY_TEST_MODE=1 "S34_PROXY_UPSTREAM=http://127.0.0.1:$PROV_PORT")
  API_KEY_ENV=(ANTHROPIC_API_KEY=offline-dummy-key)
fi
rm -f "$OUT/proxy.log"
env ${UP_ENV[@]+"${UP_ENV[@]}"} S34_PROXY_LEDGER="$LEDGER" S34_PROXY_CAP_HTTP="$CAP_HTTP" S34_PROXY_CAP_USD="$CAP_USD" S34_PROXY_PORT=$PROXY_PORT S34_PROXY_LOG="$OUT/proxy.log" S34_PROXY_KEY="browser-$MODE" \
  node "$SUP/s34-ledger-proxy.mjs" >"$OUT/proxy.out" 2>&1 & PIDS+=($!)
wait_port $PROXY_PORT || exit 6

# Flags per the S3.4 plan. The key is NOT set here in live mode: the API process loads it from the repo .env itself.
env ${API_KEY_ENV[@]+"${API_KEY_ENV[@]}"} API_PORT=$API_PORT AI_BASE_URL="http://127.0.0.1:$PROXY_PORT" AI_CHAT_ENABLED=true NODE_ENV=development RATE_LIMIT_ENABLED=false \
  CORS_ORIGINS="http://localhost:$WEB_PORT" WEB_PUBLIC_URL="http://localhost:$WEB_PORT" \
  AI_TOOL_RECOVERY=on AI_SEMANTIC_CORRECTION=on AI_PLAN_REPLAN=on AI_ACTION_PLAN_EXECUTOR=on AI_TARGETED_MOVE=1 \
  node .s34-dist/main.js >"$OUT/api.log" 2>&1 & PIDS+=($!)
wait_port $API_PORT || { echo "API did not start (see $OUT/api.log)" >&2; exit 6; }

cd "$ROOT/apps/web" || exit 1
WEB_DEV_PORT=$WEB_PORT WEB_DEV_API_PROXY="http://127.0.0.1:$API_PORT" node node_modules/vite/bin/vite.js --port $WEB_PORT --strictPort >"$OUT/web.log" 2>&1 & PIDS+=($!)
wait_port $WEB_PORT || exit 6

# The spec process gets a BLANK ANTHROPIC_API_KEY (and never reads one); DATABASE_URL is loaded by node from the env file, never printed.
ANTHROPIC_API_KEY= E2E_BASE_URL="http://localhost:$WEB_PORT" S34_LIVE_BROWSER=1 S34_MODE="$MODE" S34_LEDGER="$LEDGER" S34_PROXY_URL="http://127.0.0.1:$PROXY_PORT" \
  S34_PROXY_LOG="$OUT/proxy.log" S34_FIXTURE="$OUT/fixture-private.json" S34_OUT="$OUT" \
  node --env-file="$ENVFILE" node_modules/@playwright/test/cli.js test e2e/s34-live-browser.spec.ts --project=desktop --reporter=list --output="$OUT/pw-output" 2>&1 | tee "$OUT/playwright.log"
RC=${PIPESTATUS[0]}
echo "spec exit code: $RC; evidence: $OUT/result.json"
exit $RC

#!/usr/bin/env bash
# Isolated local API, editor and non-forwarding fixture provider. No migration or production credentials.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
SUP="$ROOT/apps/web/e2e/support"
ENVFILE="$ROOT/.env"
[ ! -f "$ROOT/apps/api/.env" ] || ENVFILE="$ROOT/apps/api/.env"
API_PORT=3053
WEB_PORT=5253
PROVIDER_PORT=7151
OUT="${S51_OUT_DIR:-/tmp/renoda-s5-1/owner}"
MODE="${1:-serve}"
FLAG="${S51_ALTERNATIVES:-on}"
case "$MODE" in serve|test) ;; *) echo 'usage: s51-run.sh [serve|test]' >&2; exit 2;; esac
case "$FLAG" in on|off) ;; *) exit 2;; esac
umask 077
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
for port in "$API_PORT" "$WEB_PORT" "$PROVIDER_PORT"; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then echo "Port $port is already in use" >&2; exit 3; fi
done
node --env-file="$ENVFILE" -e 'const d = new URL(process.env.DATABASE_URL ?? ""); if (!["localhost","127.0.0.1"].includes(d.hostname) || d.pathname !== "/keyif_ai_rules") process.exit(3);'
PIDS=()
cleanup() { for pid in ${PIDS[@]+"${PIDS[@]}"}; do kill "$pid" 2>/dev/null || true; done; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
wait_for() {
  for _ in $(seq 1 90); do
    if curl --fail --silent --output /dev/null "$1"; then return 0; fi
    sleep 1
  done
  echo "Service did not become ready. See $OUT" >&2
  return 1
}
cd "$ROOT"
if [ "${S51_REUSE_BUILD:-0}" != 1 ]; then
  pnpm --filter @keyif/scene-engine build >"$OUT/engine-build.log" 2>&1
  (cd apps/api && pnpm exec tsc -p tsconfig.build.json --outDir .s51-dist --incremental false) >"$OUT/api-build.log" 2>&1
fi
if [ ! -f "$OUT/fixture-private.json" ]; then
  S51_SEED=1 node --env-file="$ENVFILE" "$SUP/s45-seed.mjs" "$OUT/fixture-private.json" >"$OUT/seed.log" 2>&1
fi
S51_PROVIDER_PORT=$PROVIDER_PORT node "$SUP/s51-scripted-provider.mjs" >"$OUT/provider.jsonl" 2>&1 & PIDS+=($!)
wait_for "http://127.0.0.1:$PROVIDER_PORT/health"
cd "$ROOT/apps/api"
env ANTHROPIC_API_KEY=offline-dummy-key AI_BASE_URL="http://127.0.0.1:$PROVIDER_PORT" API_PORT=$API_PORT NODE_ENV=development RATE_LIMIT_ENABLED=false AI_DESIGN_ALTERNATIVES_DEV=$FLAG AI_SOLVER_WORKERS=1 \
  AI_CHAT_ENABLED=true AI_TARGETED_EXECUTOR=on AI_ACTION_PLAN_EXECUTOR=on AI_TARGETED_MOVE=1 \
  CORS_ORIGINS="http://localhost:$WEB_PORT" WEB_PUBLIC_URL="http://localhost:$WEB_PORT" \
  node --env-file="$ENVFILE" .s51-dist/main.js >"$OUT/api.log" 2>&1 & PIDS+=($!)
wait_for "http://localhost:$API_PORT/api/v1/health"
cd "$ROOT/apps/web"
VITE_DESIGN_ALTERNATIVES_DEV=$FLAG VITE_LOCAL_CATALOGUE_ASSETS=on WEB_DEV_PORT=$WEB_PORT WEB_DEV_API_PROXY="http://127.0.0.1:$API_PORT" \
  node node_modules/vite/bin/vite.js --host localhost --port "$WEB_PORT" --strictPort >"$OUT/web.log" 2>&1 & PIDS+=($!)
wait_for "http://localhost:$WEB_PORT/"
if [ "$MODE" = serve ]; then
  echo "Editor http://localhost:$WEB_PORT  API http://localhost:$API_PORT"
  node -p 'const f=require(process.argv[1]); "Disposable room  http://localhost:5253/editor/" + f.designs.living.designId' "$OUT/fixture-private.json"
  echo "Disposable login and logs: $OUT (Ctrl-C stops this stack)"
  wait
else
  ANTHROPIC_API_KEY= E2E_BASE_URL="http://localhost:$WEB_PORT" S51_ALTERNATIVES=$FLAG S51_FIXTURE="$OUT/fixture-private.json" S51_OUT="$OUT" \
    node --env-file="$ENVFILE" node_modules/@playwright/test/cli.js test e2e/s51-chat-alternatives.spec.ts --project=desktop --workers=1 --output="$OUT/pw" >"$OUT/playwright.log" 2>&1
fi

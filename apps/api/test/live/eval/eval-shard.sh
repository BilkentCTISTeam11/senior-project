#!/usr/bin/env bash
# AI-07 eval shard runner (paid: Haiku). Usage:
#
#   apps/api/test/live/eval/eval-shard.sh <runId> <briefs> [matrix=full] [repeat=3] [capUsd=1.5] [mode=propose]
#
# - The API key is never handled here: `test/live/guard.ts` loads it from the `.env` files it reads (`apps/api/.env`, then the
#   repo-root `.env`; dotenv never overrides a set variable, so the first file holding it wins). Any ANTHROPIC_API_KEY in the
#   calling shell is removed from the child environment, so only those files can supply it. Nothing here prints a key or the
#   database URL, and every value travels in the environment, not on a command line (no `ps` exposure).
# - The eval database is the dev DATABASE_URL from the repo-root `.env` with the database name `keyif` replaced by
#   `keyif_ai_eval`.
# - AI-07 E10 spec 5.1: the run directory `<AI_EVAL_OUT or test/live/eval/out>/<runId>` must not exist (a reused run id would
#   resume into an existing directory, and existing `out/` content is read-only). The run aborts otherwise. A relative
#   AI_EVAL_OUT is resolved against `apps/api`, as the eval process (`out-dir.ts`, cwd `apps/api`) resolves it.
# - Passed through when set: AI_EVAL_REUSE_BRIEF (1 = reuse cached briefs), AI_EVAL_CAPTURE_LAYOUT, AI_EVAL_CONCURRENCY,
#   AI_EVAL_OUT. The vitest log goes to "$AI_EVAL_LOG_DIR/<runId>.log" (default: $TMPDIR, else /tmp), created with umask 077.
set -u

if [ "$#" -lt 2 ]; then
  echo "usage: eval-shard.sh <runId> <briefs> [matrix] [repeat] [capUsd] [mode]" >&2
  exit 1
fi
RUN_ID="$1"
case "$RUN_ID" in
  ''|*[!A-Za-z0-9._-]*|.*) echo "eval-shard: invalid run id (letters, digits, '.', '_', '-'; not starting with '.')" >&2; exit 1 ;;
esac

LOG_DIR="${AI_EVAL_LOG_DIR:-${TMPDIR:-/tmp}}"
umask 077
mkdir -p "$LOG_DIR" || exit 1
LOG_DIR="$(cd "$LOG_DIR" && pwd)"

API_DIR="$(cd "$(dirname "$0")/../../.." && pwd)"
ROOT_DIR="$(cd "$API_DIR/../.." && pwd)"
# E10a2 review finding 4: resolve the out root from apps/api, the cwd of the eval process.
cd "$API_DIR" || exit 1
OUT_ROOT="${AI_EVAL_OUT:-$API_DIR/test/live/eval/out}"
case "$OUT_ROOT" in
  /*) ;;
  *) OUT_ROOT="$API_DIR/$OUT_ROOT" ;;
esac
if [ -e "$OUT_ROOT/$RUN_ID" ]; then
  echo "eval-shard: run directory $OUT_ROOT/$RUN_ID already exists; refusing to resume or overwrite (spec 5.1)" >&2
  exit 3
fi
if [ ! -f "$ROOT_DIR/.env" ]; then
  echo "eval-shard: no .env at the repository root" >&2
  exit 1
fi
DB="$(grep -E '^DATABASE_URL=' "$ROOT_DIR/.env" | head -n 1 | cut -d= -f2- | sed -E 's#/keyif\?#/keyif_ai_eval?#')"
case "$DB" in
  *keyif_ai_eval*) ;;
  *) echo "eval-shard: could not derive the keyif_ai_eval database URL from .env" >&2; exit 1 ;;
esac

# E10a2 review finding 5: exported, so the values reach the child through the environment rather than argv.
export RUN_AI_LIVE=1 RUN_AI_EVAL=1 AI_EVAL_DATABASE_URL="$DB" \
  AI_LIVE_MAX_USD="${5:-1.5}" AI_EVAL_MODE="${6:-propose}" AI_EVAL_MATRIX="${3:-full}" AI_EVAL_SPLIT=all AI_EVAL_REPEAT="${4:-3}" \
  AI_EVAL_BRIEFS="$2" AI_EVAL_RUN_ID="$RUN_ID" AI_EVAL_LABEL="$RUN_ID" AI_EVAL_REUSE_BRIEF="${AI_EVAL_REUSE_BRIEF:-}"
unset DB
exec caffeinate -i env -u CI -u ANTHROPIC_API_KEY \
  pnpm --config.verify-deps-before-run=false exec vitest run --config vitest.ai-live.config.ts test/live/eval/eval.live.ts \
  > "$LOG_DIR/$RUN_ID.log" 2>&1

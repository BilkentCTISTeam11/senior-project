#!/usr/bin/env bash
# DETECTOR-FOLDS-01 Part C / spec section 9: deploy detector-data and detector-train code to the ai-server
# from a git commit (never from the working directory). Run from the Mac; the server side runs through ssh
# in the owner's shell, no sudo, counts-only output. NOT run by the implementation agent.
#
#   ml/tools/deploy_detector.sh --commit <rev> [--host ulas@ai-server] [--backup-label b5b23791] [--dry-run]
#
# Steps: git archive of ml/detector-data + ml/detector-train at the commit -> local tree sha256 ->
# scp the tar to a clean server staging dir -> server refuses if a train/review process or an active run
# or the pipeline lock is held -> extract, recompute tree sha256, require equality -> back up the current
# code dirs (no .venv) -> copy-only rsync (no --delete, venvs untouched) -> write .deployed-commit
# (commit=, tree_sha256=) -> preflight `UV_OFFLINE=1 uv sync --frozen` and synthetic pytest in both.
# --dry-run performs the local archive/hash only and prints the ssh/scp commands without running them.
#
# After a successful deploy, in the run shell on the server:
#   export RENODA_DATA_GIT_COMMIT=<commit> RENODA_TRAIN_GIT_COMMIT=<commit>   # the tree is not a git repo
set -euo pipefail
umask 077

usage() {
  echo "usage: deploy_detector.sh --commit REV [--host HOST] [--remote-base DIR] [--backup-label LABEL]" >&2
  echo "                          [--repo DIR] [--no-tests] [--dry-run]" >&2
}
die() { echo "deploy_detector: $*" >&2; exit "${2:-2}"; }

# shellcheck disable=SC2088  # the literal ~ is expanded by the remote shell
COMMIT="" HOST="ulas@ai-server" REMOTE_BASE='~/renoda' LABEL="" REPO="" DRY=0 TESTS=1
while [ $# -gt 0 ]; do
  case "$1" in
    --commit) COMMIT="${2:?}"; shift 2 ;;
    --host) HOST="${2:?}"; shift 2 ;;
    --remote-base) REMOTE_BASE="${2:?}"; shift 2 ;;
    --backup-label) LABEL="${2:?}"; shift 2 ;;
    --repo) REPO="${2:?}"; shift 2 ;;
    --no-tests) TESTS=0; shift ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "unknown argument" ;;
  esac
done
[ -n "$COMMIT" ] || { usage; die "--commit is required"; }
[[ "$HOST" =~ ^[A-Za-z0-9_.@-]+$ ]] || die "invalid host"
[[ -z "$LABEL" || "$LABEL" =~ ^[A-Za-z0-9._-]+$ ]] || die "invalid backup label"
[[ "$REMOTE_BASE" =~ ^[A-Za-z0-9_./~-]+$ ]] || die "invalid remote base"

SSH="${DEPLOY_SSH:-ssh}"
SCP="${DEPLOY_SCP:-scp}"
REPO="${REPO:-$(git rev-parse --show-toplevel)}"
FULL="$(git -C "$REPO" rev-parse --verify --quiet "$COMMIT^{commit}")" || die "unknown commit"
[[ "$FULL" =~ ^[0-9a-f]{40}$ ]] || die "commit did not resolve to 40 hex"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
STAGE="$TMP/stage"
mkdir -p "$STAGE"
git -C "$REPO" archive "$FULL" ml/detector-data ml/detector-train | tar -x -C "$STAGE"

# Sorted sha256 of every file, then sha256 of that list. Paths are relative to $1 and cover the two code
# dirs only; caches, venvs and .deployed-commit are pruned so the Mac and server values are comparable.
tree_sha() {
  local sum=(sha256sum)
  command -v sha256sum >/dev/null 2>&1 || sum=(shasum -a 256)
  (cd "$1" && find detector-data detector-train \
      \( -name .venv -o -name __pycache__ -o -name .pytest_cache -o -name .ruff_cache -o -name '*.egg-info' \) -prune -o \
      -type f ! -name .deployed-commit -print0 | LC_ALL=C sort -z | xargs -0 "${sum[@]}" | "${sum[@]}" | cut -d' ' -f1)
}
TREE="$(tree_sha "$STAGE/ml")"
[[ "$TREE" =~ ^[0-9a-f]{64}$ ]] || die "tree hash failed"
tar -C "$STAGE" -cf "$TMP/deploy.tar" ml
FILES="$(cd "$STAGE/ml" && find detector-data detector-train -type f | wc -l | tr -d ' ')"
echo "commit=$FULL tree_sha256=$TREE files=$FILES"

REMOTE_STAGE="$REMOTE_BASE/.deploy-staging"

# The remote program. Values arrive as positional parameters, never interpolated into code.
read -r -d '' REMOTE <<'EOS' || true
set -euo pipefail
BASE="$1"; COMMIT="$2"; TREE="$3"; LABEL="$4"; TESTS="$5"
[ "$LABEL" != - ] || LABEL=""   # "-" stands for no label (an empty argument would not survive ssh)
BASE="$(eval echo "$BASE")"
fail() { echo "deploy: $*" >&2; exit 3; }
sumcmd="sha256sum"; command -v sha256sum >/dev/null 2>&1 || sumcmd="shasum -a 256"
tree_sha() {
  (cd "$1" && find detector-data detector-train \
      \( -name .venv -o -name __pycache__ -o -name .pytest_cache -o -name .ruff_cache -o -name '*.egg-info' \) -prune -o \
      -type f ! -name .deployed-commit -print0 | LC_ALL=C sort -z | xargs -0 $sumcmd | $sumcmd | cut -d' ' -f1)
}
PRIVATE="${RENODA_PRIVATE_ROOT:-$HOME/renoda-veri}"

# 1. Refuse while anything uses the pipeline: processes, run markers, review locks, the pipeline lock.
if pgrep -f 'renoda-train |renoda-data |run_folds.sh' >/dev/null 2>&1; then
  fail "a renoda train/data/review process is running"
fi
if [ -d "$PRIVATE" ]; then
  active=0
  while IFS= read -r marker; do
    pid="$(cat "$marker" 2>/dev/null || true)"
    if [ -z "$pid" ] || kill -0 "$pid" 2>/dev/null; then active=$((active + 1)); fi
  done < <(find "$PRIVATE/runs" -maxdepth 2 -name .active 2>/dev/null)
  [ "$active" -eq 0 ] || fail "active runs: $active"
  reviews=0
  while IFS= read -r marker; do
    pid="$(head -c 20 "$marker" 2>/dev/null | tr -dc 0-9)"
    if [ -z "$pid" ] || kill -0 "$pid" 2>/dev/null; then reviews=$((reviews + 1)); fi
  done < <(find "$PRIVATE" -maxdepth 4 -name .review.lock 2>/dev/null)
  [ "$reviews" -eq 0 ] || fail "review locks held: $reviews"
  if [ -f "$PRIVATE/.pipeline.lock" ] && command -v flock >/dev/null 2>&1; then
    flock -n "$PRIVATE/.pipeline.lock" true || fail "pipeline lock is held"
  fi
else
  echo "private root not mounted: lock and run checks limited to the process list"
fi

# 2. Verify the transferred tree in a clean staging dir.
STAGING="$BASE/.deploy-staging"
TARFILE="$STAGING/$COMMIT.tar"
[ -f "$TARFILE" ] || fail "tar missing"
if tar -tf "$TARFILE" | grep -qE '^/|(^|/)\.\.(/|$)'; then fail "unsafe tar paths"; fi
EXTRACT="$STAGING/$COMMIT"
case "$EXTRACT" in "$STAGING"/*) rm -rf "$EXTRACT" ;; *) fail "bad staging path" ;; esac
mkdir -p "$EXTRACT"
tar -xf "$TARFILE" -C "$EXTRACT"
[ "$(tree_sha "$EXTRACT/ml")" = "$TREE" ] || fail "tree sha256 mismatch (Mac vs server)"
echo "tree sha256 verified"

# 3. Back up current code (no .venv), refusing to overwrite an earlier backup.
if [ -z "$LABEL" ]; then
  LABEL="$(sed -n 's/^commit=\(.\{8\}\).*/\1/p' "$BASE/detector-data/.deployed-commit" 2>/dev/null | head -n1 || true)"
  LABEL="${LABEL:-unrecorded-$(date +%Y%m%d%H%M%S)}"
fi
BACKUP="$BASE/code-backup-$LABEL"
[ ! -e "$BACKUP" ] || fail "backup label already exists"
mkdir -p "$BACKUP"
for d in detector-data detector-train; do
  [ -d "$BASE/$d" ] || fail "code dir missing"
  rsync -a --exclude .venv --exclude __pycache__ --exclude .pytest_cache --exclude .ruff_cache "$BASE/$d/" "$BACKUP/$d/"
done
echo "backup done (label recorded)"

# 4. Copy-only replace: no --delete, venvs and caches untouched.
for d in detector-data detector-train; do
  rsync -a --exclude .venv --exclude __pycache__ --exclude .pytest_cache --exclude .ruff_cache --exclude .deployed-commit \
    "$EXTRACT/ml/$d/" "$BASE/$d/"
  printf 'commit=%s\ntree_sha256=%s\ndeployed_at=%s\n' "$COMMIT" "$TREE" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$BASE/$d/.deployed-commit"
done
if [ "$(tree_sha "$BASE")" = "$TREE" ]; then echo "post-copy tree identical"; else
  echo "post-copy tree differs (stale files from the old version remain; the copy never deletes by design)"; fi

# 5. Preflight, offline only; if the lockfile cannot be satisfied from the cache, stop and ask the owner.
for d in detector-data detector-train; do
  if ! (cd "$BASE/$d" && UV_OFFLINE=1 uv sync --frozen >/dev/null 2>&1); then
    fail "offline uv sync --frozen failed in $d; ask the owner before any network sync"
  fi
done
echo "offline uv sync ok"
if [ "$TESTS" = 1 ]; then
  for d in detector-data detector-train; do
    (cd "$BASE/$d" && UV_OFFLINE=1 uv run --frozen pytest -q 2>&1 | tail -n 1)
  done
fi
echo "deployed commit recorded. In the run shell: export RENODA_DATA_GIT_COMMIT=$COMMIT RENODA_TRAIN_GIT_COMMIT=$COMMIT"
EOS

run() {
  if [ "$DRY" = 1 ]; then printf 'dry-run:'; printf ' %q' "$@"; printf '\n'; else "$@"; fi
}

run "$SSH" "$HOST" "mkdir -p $REMOTE_STAGE && chmod 700 $REMOTE_STAGE"
run "$SCP" -q "$TMP/deploy.tar" "$HOST:$REMOTE_STAGE/$FULL.tar"
if [ "$DRY" = 1 ]; then
  echo "dry-run: $SSH $HOST bash -s -- $REMOTE_BASE $FULL $TREE '${LABEL:--}' $TESTS   # remote program on stdin"
  echo "dry-run: remote program is $(printf '%s' "$REMOTE" | wc -l | tr -d ' ') lines; nothing was sent"
else
  printf '%s\n' "$REMOTE" | "$SSH" "$HOST" bash -s -- "$REMOTE_BASE" "$FULL" "$TREE" "${LABEL:--}" "$TESTS"
fi

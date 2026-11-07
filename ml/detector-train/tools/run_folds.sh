#!/usr/bin/env bash
# DETECTOR-FOLDS-01 Part C: sequential, resumable fold loop on one GPU (server, owner's shell, no sudo).
#
# Per fold N (f<N>): generate config -> export -> fit -> evaluate --split val [--classes-subset K]
# -> (full profile only) evaluate --split test. The pilot profile NEVER runs the test split.
# Stops on the first error. Re-running skips finished steps (export.json present, status.json
# completed, script val marker, test/.evaluated) and resumes an unfinished run of the same run id
# with --resume. A run whose state is "stopped" is not resumed automatically (owner decision).
# Output is the CLIs' counts-only JSON plus step lines (fold id, export name, run id); no paths with codes.
#
# Example (full runs, folds 1-5, after the pilot):
#   tools/run_folds.sh --manifest folds/folds-2026-11-v1.json --profile full --folds 1,2,3,4,5 \
#       --audit-max-pairs 40 --classes-subset 61
# Pilot (fold 1, val only):
#   tools/run_folds.sh --manifest folds/folds-2026-11-v1.json --profile pilot --folds 1 --audit-max-pairs 40
#
# Environment: RENODA_PRIVATE_ROOT (default ~/renoda-veri), RENODA_DATA_RUN / RENODA_TRAIN_RUN (command
# prefixes, default "uv run --frozen"), RENODA_DATA_GIT_COMMIT / RENODA_TRAIN_GIT_COMMIT (40 hex; default
# read from <dir>/.deployed-commit), NVIDIA_SMI, MOUNTPOINT, FINDMNT (overridable for tests).
set -euo pipefail
umask 077

usage() {
  cat <<'USAGE'
usage: run_folds.sh --manifest PATH --profile pilot|full --folds 1,2,.. --audit-max-pairs N [options]
  --base-config PATH       base config for the generated fold configs (default configs/second-2026-10-all.yaml)
  --prefix NAME            export/config prefix (default folds-2026-11)
  --run-suffix PATTERN     run id suffix; {n} is replaced by the fold number (default v1 for full, none for pilot)
  --classes-subset K       also report public-val means over the first K classes (default 61)
  --data-dir DIR           detector-data code dir (default ~/renoda/detector-data)
  --train-dir DIR          detector-train code dir (default ~/renoda/detector-train)
  --all-classes            fold configs use the full current classes.json list (default: classes of the base config)
  --dry-run                print the plan and the skip state, run nothing
USAGE
}

die() { echo "run_folds: $*" >&2; exit "${2:-2}"; }

MANIFEST="" PROFILE="" FOLDS="" AUDIT="" BASE="configs/second-2026-10-all.yaml" PREFIX="folds-2026-11"
SUFFIX="__default__" SUBSET="61" DATA_DIR="$HOME/renoda/detector-data" TRAIN_DIR="$HOME/renoda/detector-train"
DRY=0 ALLCLASSES=0
while [ $# -gt 0 ]; do
  case "$1" in
    --manifest) MANIFEST="${2:?}"; shift 2 ;;
    --profile) PROFILE="${2:?}"; shift 2 ;;
    --folds) FOLDS="${2:?}"; shift 2 ;;
    --audit-max-pairs) AUDIT="${2:?}"; shift 2 ;;
    --base-config) BASE="${2:?}"; shift 2 ;;
    --prefix) PREFIX="${2:?}"; shift 2 ;;
    --run-suffix) SUFFIX="${2:?}"; shift 2 ;;
    --classes-subset) SUBSET="${2:?}"; shift 2 ;;
    --data-dir) DATA_DIR="${2:?}"; shift 2 ;;
    --train-dir) TRAIN_DIR="${2:?}"; shift 2 ;;
    --all-classes) ALLCLASSES=1; shift ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "unknown argument" ;;
  esac
done

[ -n "$MANIFEST" ] && [ -n "$PROFILE" ] && [ -n "$FOLDS" ] && [ -n "$AUDIT" ] || { usage >&2; die "missing required argument"; }
case "$PROFILE" in pilot|full) ;; *) die "profile must be pilot or full" ;; esac
[[ "$AUDIT" =~ ^[0-9]+$ ]] || die "audit-max-pairs must be a non-negative integer"
[[ "$SUBSET" =~ ^[0-9]+$ ]] || die "classes-subset must be an integer"
[[ "$PREFIX" =~ ^[a-z0-9-]+$ ]] || die "invalid prefix"
[[ "$FOLDS" =~ ^[0-9]+(,[0-9]+)*$ ]] || die "folds must be a comma-separated list of numbers"
if [ "$SUFFIX" = "__default__" ]; then
  if [ "$PROFILE" = full ]; then SUFFIX="v1"; else SUFFIX=""; fi
fi
[[ -z "$SUFFIX" || "$SUFFIX" =~ ^[A-Za-z0-9{}-]+$ ]] || die "invalid run suffix"

PRIVATE="${RENODA_PRIVATE_ROOT:-$HOME/renoda-veri}"
DATA_RUN="${RENODA_DATA_RUN:-uv run --frozen}"
TRAIN_RUN="${RENODA_TRAIN_RUN:-uv run --frozen}"
IFS=',' read -r -a FOLD_LIST <<<"$FOLDS"

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

run_id_for() { # $1 = fold number
  local suffix="${SUFFIX//\{n\}/$1}"
  echo "yolox-${PREFIX}-f$1-${PROFILE}${suffix:+-$suffix}"
}

state_of() { # prints the run state or empty
  local file="$PRIVATE/runs/$1/status.json"
  [ -f "$file" ] || return 0
  grep -o '"state":"[a-z]*"' "$file" | head -n1 | cut -d'"' -f4 || true
}

# --- plan / skip state (read-only) -------------------------------------------------------------
export_done() { [ -f "$PRIVATE/exports/$PREFIX-f$1/export.json" ]; }
fit_state() { state_of "$(run_id_for "$1")"; }
val_done() { [ -f "$PRIVATE/runs/$(run_id_for "$1")/.folds-val-done" ]; }
test_pending() { [ -f "$PRIVATE/runs/$(run_id_for "$1")/test/.evaluating" ] && ! test_done "$1"; }
test_done() { [ -f "$PRIVATE/runs/$(run_id_for "$1")/test/.evaluated" ]; }

if [ "$DRY" = 1 ]; then
  echo "plan: profile=$PROFILE folds=$FOLDS prefix=$PREFIX audit_max_pairs=$AUDIT classes_subset=$SUBSET"
  echo "preflight: GPU idle, private root mounted, no running train/review, deployed commit present"
  for n in "${FOLD_LIST[@]}"; do
    run="$(run_id_for "$n")"
    echo "fold f$n run=$run"
    echo "  config: configs/$PREFIX-f$n.yaml (generate)"
    if export_done "$n"; then echo "  export: skip (done)"; else echo "  export: $PREFIX-f$n"; fi
    case "$(fit_state "$n")" in
      completed) echo "  fit: skip (completed)" ;;
      "") echo "  fit: start --profile $PROFILE" ;;
      stopped) echo "  fit: BLOCKED (stopped run; owner decision)" ;;
      *) echo "  fit: --resume" ;;
    esac
    if val_done "$n"; then echo "  evaluate val: skip (done)"; else echo "  evaluate val: --classes-subset $SUBSET"; fi
    if [ "$PROFILE" = full ]; then
      if test_done "$n"; then echo "  evaluate test: skip (evaluated)"
      elif test_pending "$n"; then echo "  evaluate test: BLOCKED (.evaluating without .evaluated; owner decision)"
      else echo "  evaluate test: once, after val"; fi
    else
      echo "  evaluate test: never (pilot)"
    fi
  done
  exit 0
fi

# --- preflight ---------------------------------------------------------------------------------
NVIDIA_SMI="${NVIDIA_SMI:-nvidia-smi}"
MOUNTPOINT="${MOUNTPOINT:-mountpoint}"
FINDMNT="${FINDMNT:-findmnt}"

[ -d "$PRIVATE" ] || die "private root missing" 3
"$MOUNTPOINT" -q "$PRIVATE" || die "private root is not a mount point (container not mounted)" 3
source_dev="$("$FINDMNT" -n -o SOURCE --target "$PRIVATE" 2>/dev/null || true)"
case "$source_dev" in */mapper/*|*renoda-veri*) ;; *) die "private root is not on the encrypted mapper device" 3 ;; esac
apps="$("$NVIDIA_SMI" --query-compute-apps=pid --format=csv,noheader 2>/dev/null)" || die "GPU query failed" 3
[ -z "${apps//[$' \t\r\n']/}" ] || die "GPU is not idle (compute processes present)" 3
# The tmux server keeps the argv of the command that first started it; it is not a pipeline process.
busy=0
for p in $(pgrep -f 'renoda-train (fit|evaluate)|renoda-data (review|export)' 2>/dev/null || true); do
  [ "$(ps -o comm= -p "$p" 2>/dev/null || true)" = "tmux: server" ] && continue
  busy=$((busy + 1))
done
[ "$busy" -eq 0 ] || die "a train/review/export process is already running" 3
[ -d "$DATA_DIR" ] && [ -d "$TRAIN_DIR" ] || die "code directory missing"
[ -f "$DATA_DIR/$MANIFEST" ] || die "manifest not found in the data dir"
[ ! -e "$DATA_DIR/.deploy-incomplete" ] && [ ! -e "$TRAIN_DIR/.deploy-incomplete" ] \
  || die "an interrupted deploy left .deploy-incomplete; redeploy or restore first" 3
for marker in "$PRIVATE"/runs/*/.active; do
  [ -e "$marker" ] || continue
  pid="$(cat "$marker" 2>/dev/null || true)"
  if [ -z "$pid" ] || kill -0 "$pid" 2>/dev/null; then die "a training run is active" 3; fi
done

commit_from() { sed -n 's/^commit=\([0-9a-f]\{40\}\)$/\1/p' "$1/.deployed-commit" 2>/dev/null | head -n1; }
export RENODA_DATA_GIT_COMMIT="${RENODA_DATA_GIT_COMMIT:-$(commit_from "$DATA_DIR")}"
export RENODA_TRAIN_GIT_COMMIT="${RENODA_TRAIN_GIT_COMMIT:-$(commit_from "$TRAIN_DIR")}"
[[ "$RENODA_DATA_GIT_COMMIT" =~ ^[0-9a-f]{40}$ && "$RENODA_TRAIN_GIT_COMMIT" =~ ^[0-9a-f]{40}$ ]] \
  || die "no 40-hex deployed commit (deploy first or set RENODA_*_GIT_COMMIT)" 3

mkdir -p "$PRIVATE/.tmp"
LOG="$PRIVATE/.tmp/run_folds-$PREFIX-$PROFILE-$(date +%Y%m%d-%H%M%S).log"
LOCK="$PRIVATE/.tmp/run_folds.lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  other="$(cat "$LOCK/pid" 2>/dev/null || true)"
  if [ -n "$other" ] && kill -0 "$other" 2>/dev/null; then die "another run_folds is active" 3; fi
  rm -rf "$LOCK"; mkdir "$LOCK"
fi
echo $$ >"$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT

log() { printf '%s %s\n' "$(date +%H:%M:%S)" "$*" | tee -a "$LOG"; }

step() { # $1 = label, $2 = directory, rest = command; stops the whole script on failure
  local label="$1" dir="$2"; shift 2
  log "step $label: start"
  if ! (cd "$dir" && "$@") >>"$LOG" 2>&1; then
    log "step $label: FAILED (see log; stopping)"
    exit 1
  fi
  log "step $label: ok"
}

log "start profile=$PROFILE folds=$FOLDS prefix=$PREFIX (log in private .tmp)"
MANIFEST_REL="$MANIFEST"
for n in "${FOLD_LIST[@]}"; do
  run="$(run_id_for "$n")" export_name="$PREFIX-f$n"
  log "fold f$n run=$run"
  config_args=(--base "$BASE" --manifest "$MANIFEST_REL" --fold "f$n" --audit-max-pairs "$AUDIT" --prefix "$PREFIX")
  [ "$ALLCLASSES" = 1 ] && config_args+=(--all-classes)
  # shellcheck disable=SC2086  # command prefixes are intentionally word-split
  step "f$n config" "$DATA_DIR" $DATA_RUN python tools/make_fold_config.py "${config_args[@]}"
  if export_done "$n"; then
    log "step f$n export: skip (done)"
  else
    # shellcheck disable=SC2086
    step "f$n export" "$DATA_DIR" $DATA_RUN renoda-data export "$export_name" --config "configs/$export_name.yaml"
  fi
  case "$(fit_state "$n")" in
    completed) log "step f$n fit: skip (completed)" ;;
    stopped) log "step f$n fit: BLOCKED, run is stopped (owner decision)"; exit 1 ;;
    "")
      fit_args=(fit --export "$export_name" --profile "$PROFILE")
      suffix="${SUFFIX//\{n\}/$n}"
      [ -n "$suffix" ] && fit_args+=(--run-suffix "$suffix")
      # shellcheck disable=SC2086
      step "f$n fit" "$TRAIN_DIR" $TRAIN_RUN renoda-train "${fit_args[@]}" ;;
    *)
      fit_args=(fit --export "$export_name" --profile "$PROFILE" --resume)
      suffix="${SUFFIX//\{n\}/$n}"
      [ -n "$suffix" ] && fit_args+=(--run-suffix "$suffix")
      # shellcheck disable=SC2086
      step "f$n fit-resume" "$TRAIN_DIR" $TRAIN_RUN renoda-train "${fit_args[@]}" ;;
  esac
  [ "$(fit_state "$n")" = completed ] || { log "fold f$n: run not completed after fit; stopping"; exit 1; }
  if val_done "$n"; then
    log "step f$n evaluate-val: skip (done)"
  else
    # shellcheck disable=SC2086
    step "f$n evaluate-val" "$TRAIN_DIR" $TRAIN_RUN renoda-train evaluate --run "$run" --split val --classes-subset "$SUBSET"
    : >"$PRIVATE/runs/$run/.folds-val-done"
  fi
  if [ "$PROFILE" = full ]; then
    if test_done "$n"; then
      log "step f$n evaluate-test: skip (evaluated)"
    elif test_pending "$n"; then
      log "step f$n evaluate-test: BLOCKED, an earlier test evaluation did not finish (.evaluating without .evaluated); owner decision, no automatic retry"
      exit 1
    else
      # shellcheck disable=SC2086
      step "f$n evaluate-test" "$TRAIN_DIR" $TRAIN_RUN renoda-train evaluate --run "$run" --split test
    fi
  else
    log "fold f$n: pilot, test split not evaluated"
  fi
done
log "done"

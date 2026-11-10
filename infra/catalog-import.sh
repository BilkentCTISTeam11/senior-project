#!/usr/bin/env bash
# Run the catalogue importer (CV2-05h, docs/tasks/catalog/CV2-05h-ops-runbook.md) as a one-off container of the image
# infra/deploy.sh built, on the ai-server, from the deployment checkout:
#
#   infra/catalog-import.sh self-check
#   infra/catalog-import.sh smoke
#   infra/catalog-import.sh verify   --scratch DIR
#   infra/catalog-import.sh plan     --scratch DIR
#   infra/catalog-import.sh upload   --scratch DIR --upload-plan-sha256 SHA --ack 12HEX --yes
#   infra/catalog-import.sh apply    --scratch DIR --plan-sha256 SHA --ack 12HEX --yes
#   infra/catalog-import.sh report   --scratch DIR [--sample N]
#
# Wave 2 (CV2-05v-6c, docs/tasks/catalog/CV2-05h-ops-runbook.md section 8): `--kind attach` attaches the ABO siblings of an imported anchor
# to its family as variants. It works with plan, upload, apply, report and the kill switch only:
#
#   infra/catalog-import.sh plan       --kind attach --scratch DIR
#   infra/catalog-import.sh upload     --kind attach --scratch DIR --upload-plan-sha256 SHA --ack 12HEX --yes
#   infra/catalog-import.sh apply      --kind attach --scratch DIR --plan-sha256 SHA --ack 12HEX --yes [--max-chunks 1 | --after-canary BATCHID]
#   infra/catalog-import.sh report     --kind attach --scratch DIR [--sample N]
#   infra/catalog-import.sh deactivate|reactivate|rollback --kind attach --plan-sha256 SHA --ack 12HEX --yes [--batch ID | --wave seeded|new]
#
# Wave 1 (CV2-05f3, docs/tasks/catalog/CV2-05f3-bulk-importer.md section 4.7-4.11): `--kind bulk` imports the ABO anchors in chunks, canary first.
# `verify` and `stage` run OFFLINE (no database, no network) with the scratch directory read-only except `out/`; `upload` talks to the object
# store only; the rest is database work. `--chunk-products N` (plan, upload, apply, report) must be the same for every command of one run.
#
#   infra/catalog-import.sh verify     --kind bulk --scratch DIR                      (writes out/anchors.json, prints its sha256)
#   infra/catalog-import.sh stage      --kind bulk --scratch DIR
#   infra/catalog-import.sh plan       --kind bulk --scratch DIR [--chunk-products N]
#   infra/catalog-import.sh upload     --kind bulk --scratch DIR --upload-plan-sha256 SHA --ack 12HEX --yes [--chunk K]
#   infra/catalog-import.sh apply      --kind bulk --scratch DIR --plan-sha256 SHA --ack 12HEX --yes [--max-chunks 1 | --after-canary BATCHID]
#   infra/catalog-import.sh report     --kind bulk --scratch DIR [--sample N]
#   infra/catalog-import.sh deactivate|reactivate|rollback --kind bulk --plan-sha256 SHA --ack 12HEX --yes (--batch ID | --wave)
#
# Surfaces (CV2-16b1a, docs/tasks/catalog/CV2-16b1a-surface-apply-paint.md section 6 and 10): `--kind surface` imports the pinned frozen surface set
# (W1a: 60 paint colours) with the bulk rules: chunks of 25, canary first, the api RUNNING on this image for apply, the halt latch. `generate` runs on
# the Mac only; `--profile scratch` and `--purge-objects` are never accepted here. The scratch directory holds `objects/` (the thumbnails) and `out/`.
#   infra/catalog-import.sh verify     --kind surface --scratch DIR                   (writes out/verify.json; its sha is the pinned verify-report sha)
#   infra/catalog-import.sh plan       --kind surface
#   infra/catalog-import.sh upload     --kind surface --scratch DIR --upload-plan-sha256 SHA --ack 12HEX --yes
#   infra/catalog-import.sh apply      --kind surface --plan-sha256 SHA --ack 12HEX --yes [--max-chunks 1 | --after-canary BATCHID]
#   infra/catalog-import.sh report     --kind surface
#   infra/catalog-import.sh deactivate|reactivate|rollback --kind surface --plan-sha256 SHA --ack 12HEX --yes (--batch ID | --wave)
#     (with --wave the digest is the frozen set sha; with --batch it is that batch's plan sha)
#   CV2-16b1b: every surface mode takes `--set w1a|w1b` (default w1a), passed through unchanged; W1b is the textured wave.
#
# Objects (CV2-16c1, docs/tasks/catalog/CV2-16c1-spot-product.md section 4 and runbook section 11): `--kind object` imports the pinned frozen object set
# (16c1: two Renoda Stüdyo surface spots) with the surface rules: canary = the first record, then chunks of 25, the api RUNNING on this image for apply,
# the object halt latch. `freeze` runs on the Mac only; `--profile scratch` and `--purge-objects` are never accepted here. The scratch directory holds
# `objects/` (primary and mobile GLBs, the two renders) and `out/`.
#   infra/catalog-import.sh verify     --kind object --scratch DIR                    (writes out/verify.json; its sha is the pinned verify-report sha)
#   infra/catalog-import.sh plan       --kind object
#   infra/catalog-import.sh upload     --kind object --scratch DIR --upload-plan-sha256 SHA --ack 12HEX --yes
#   infra/catalog-import.sh apply      --kind object --plan-sha256 SHA --ack 12HEX --yes [--max-chunks 1 | --after-canary BATCHID]
#   infra/catalog-import.sh report     --kind object
#   infra/catalog-import.sh deactivate|reactivate|rollback --kind object --plan-sha256 SHA --ack 12HEX --yes (--batch ID | --wave)
#   CV2-04g S3: every object mode takes `--set c1|rec` (default c1), passed through unchanged; `rec` is the recessed ceiling downlight wave
#   (3 sizes, one SIZE family; runbook section 11.7) with its own pinned set, wave identity and canary: `plan --kind object --set rec`, ...
#
# Opening delta (CV2-16g1a, runbook section 12): `--delta openings` imports the 15 pinned G1a doors through the seed path (batch kind SEED) from a frozen delta
# directory given as `--scratch DIR` (the wrapper passes it to the importer as `--delta-dir /scratch`, read-only; objects/ holds the 60 uploads). Canary first:
# `apply --hidden --only kapi-duz-mese-86`, then `apply --hidden --after-canary BATCHID` (plan sha recomputed after the canary), then `reactivate --batch ID`.
#   infra/catalog-import.sh verify     --delta openings --scratch DIR [--freeze]
#   infra/catalog-import.sh plan       --delta openings --scratch DIR
#   infra/catalog-import.sh upload     --delta openings --scratch DIR --upload-plan-sha256 SHA --ack 12HEX --yes
#   infra/catalog-import.sh apply      --delta openings --scratch DIR --plan-sha256 SHA --ack 12HEX --yes --hidden (--only IDS | --after-canary BATCHID)
#   infra/catalog-import.sh report     --delta openings --scratch DIR
#   infra/catalog-import.sh deactivate|reactivate|rollback --delta openings --plan-sha256 SHA --ack 12HEX --yes --batch ID
#   --rehearsal works with plan, report, apply, rollback, deactivate and reactivate on the restored copy (the importer treats it as kind `opening-delta`).
#   CV2-16g3a: every `--delta openings` mode takes `--set g1a|g1b|g2a|g3a` (default g1a). `g1b` (CV2-16g1b) is the set of 21 sliding doors (9 barn, 3 pocket,
#   9 sürme; 84 objects, canary `kapi-barn-lake-90`; the spec rows carry `slide_mode`). `g2a` (CV2-16g2a) is the set of 33 PVC windows and balcony doors
#   (132 objects, canary `pencere-vasistas-beyaz-90x120`). `g3a` is the textile set of 33 curtain pairs (132 objects, canary
#   `perde-santuk-tul-ekru-200`); the live apply shape rules (--hidden, exactly one of --only / --after-canary, --only == the set's canary) apply per set.
#
# Slug refold (CV2-17, docs/tasks/catalog/CV2-17-slug-tr-fold.md section 5.1 and 6): `--kind slug-refold` renames the importer surface slugs
# (`--scope importer`) or the vendor-created product slugs (`--scope vendor`) to the shared Turkish fold, keeping each old slug as a redirect.
#   infra/catalog-import.sh plan       --kind slug-refold --scope importer|vendor [--only KEY|ID]
#   infra/catalog-import.sh apply      --kind slug-refold --scope importer|vendor [--only KEY|ID] --plan-sha256 SHA --ack 12HEX --yes
#   infra/catalog-import.sh revert     --kind slug-refold --run RUN_ID --rows-sha256 SHA --ack RUN_ID:12HEX --yes
#
# Rehearsal (spec 4.11): `--rehearsal` runs plan, report, apply, rollback, deactivate, reactivate or snapshot (`--kind bulk`, `attach`, `surface` or `object`),
# or (CV2-17) plan, apply or revert `--kind slug-refold`, against the
# RESTORED live copy `keyif_restore_rehearsal`: the database URL is the live one with only the database name replaced, the importer runs with the
# `live-rehearsal` profile (CATALOG_IMPORT_REHEARSAL=1, never CATALOG_IMPORT_LIVE), and the object store is reached with the READ-ONLY R2 token of
# ~/.config/renoda/r2-readonly.env (R2_RO_ACCESS_KEY_ID, R2_RO_SECRET_ACCESS_KEY; mode 0600). A missing file is a refusal, never a fallback to the
# read-write token of .env.production; the values are never printed. A rehearsal WRITE needs HEAD contained in origin/main like a live write.
#
# `apply --kind attach` additionally needs the `api` container RUNNING on this checkout's image and answering GET /api/v1/health with
# both `family-read@1` and `family-collapse@1` (the capability probe, finding A1: siblings are ordinary active products, so the
# collapse code must be serving before the first one exists). The probe fails closed and runs immediately before the write.
#
# It exists because `deploy.sh` never runs an import, and a hand-typed `docker compose run importer` has five traps
# (CV2-05b architect review F5): IMAGE_TAG is only exported inside deploy.sh, the tunnel overlay must also define the
# service, the image user cannot read an operator-owned 0700 directory, the image carries no commit id, and the live
# database name has to be asserted. This script derives IMAGE_TAG from the checkout, refuses a dirty tree, a missing
# image or an image built from another commit, prints the image id, mounts the scratch directory read-only and runs as
# the operator's uid. The importer itself enforces the `live` profile (database `keyif` on the compose host `postgres`,
# bucket `renoda-demo`, `https://assets.renoda.app`, `--ack`, `--plan-sha256`). Writes need the owner's go.
#
# `self-check`, `smoke` and `verify` open no database and no network (`docker run --network none`) and read no secrets.
# Everything else reads infra/.env.production through compose (only the settings the `live` profile needs reach the
# container), is forced onto `--profile live` and never accepts `--tool-commit` (the commit is the image's).
set -euo pipefail

IMAGE_REPO=renoda/api
CLI=/app/worker/dist/catalog-import/cli.js
READ_ONLY_MODES=(self-check smoke verify)
ATTACH_MODES=(plan upload apply report rollback deactivate reactivate)
BULK_MODES=(verify stage snapshot plan upload apply report rollback deactivate reactivate)
SURFACE_MODES=(verify snapshot plan upload apply report rollback deactivate reactivate)
OBJECT_MODES=(verify snapshot plan upload apply report rollback deactivate reactivate)
SLUG_REFOLD_MODES=(plan apply revert)
REHEARSAL_MODES=(plan report apply rollback deactivate reactivate snapshot revert)
RO_TOKEN_FILE="${HOME:-/nonexistent}/.config/renoda/r2-readonly.env"
# CV2-05v-6c capability probe, run INSIDE the api container (node is there; nothing else is needed). Exit 0: both capabilities are
# reported; 3: the api answers but a capability is missing; 4: it cannot be read (down, not ok, malformed). Prints what it found.
# The URL is the container's own health check (port from API_PORT, default 3000); a missing `capabilities` key is an old api.
REQUIRED_CAPABILITIES=(family-read@1 family-collapse@1)
PROBE_JS='const need=process.argv.slice(1);fetch("http://127.0.0.1:"+(process.env.API_PORT||3000)+"/api/v1/health",{signal:AbortSignal.timeout(5000)}).then(r=>r.ok?r.json():Promise.reject(new Error("status"))).then(j=>{const c=Array.isArray(j&&j.capabilities)?j.capabilities:[];const missing=need.filter(k=>!c.includes(k));console.log(JSON.stringify({capabilities:c,missing}));process.exit(missing.length?3:0)}).catch(()=>{console.log("{\"error\":\"health_unreadable\"}");process.exit(4)})'
DELTA_MODES=(verify plan snapshot upload apply report rollback deactivate reactivate)
DB_MODES=(plan snapshot report upload apply probe rollback deactivate reactivate revert)
MUTATING_MODES=(upload apply probe rollback deactivate reactivate revert)

die() {
  echo "catalog-import: $*" >&2
  exit 1
}

usage() {
  sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//' >&2
  exit 2
}

in_list() {
  local needle="$1" item
  shift
  for item in "$@"; do
    [[ "$item" == "$needle" ]] && return 0
  done
  return 1
}

need_value() {
  [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || die "$1 needs a value"
}

# attach_capability_probe IMAGE_ID COMPOSE_CMD...: a RUNNING api on this checkout's image that reports every REQUIRED_CAPABILITIES entry.
attach_capability_probe() {
  local image_id="$1" api running serving out rc
  shift
  local compose=("$@")
  api="$("${compose[@]}" ps -q api)" || die "docker compose ps failed; cannot tell whether the api is running (apply --kind attach needs it)"
  api="$(printf '%s\n' "$api" | head -n 1)"
  [[ -n "$api" ]] || die "apply --kind attach needs the api container RUNNING on this checkout's image (capability probe); it is down"
  running="$(docker inspect --format '{{.State.Running}}' "$api")" || die "cannot inspect the api container"
  [[ "$running" == true ]] || die "apply --kind attach needs the api container RUNNING; it is not (capability probe)"
  serving="$(docker inspect --format '{{.Image}}' "$api")" || die "cannot inspect the api container"
  [[ "$serving" == "$image_id" ]] \
    || die "the running api uses another image ($serving) than $image_id: finish the deploy first (capability probe)"
  rc=0
  out="$("${compose[@]}" exec -T api node -e "$PROBE_JS" "${REQUIRED_CAPABILITIES[@]}" 2>/dev/null)" || rc=$?
  case "$rc" in
    0)
      # exit 0 alone is not proof: the snippet must have printed its verdict (an empty answer is a failed probe)
      [[ "$out" == '{"capabilities":'*'"missing":[]}' ]] || die "the capability probe printed no verdict ('${out:-nothing}'): the attach is refused"
      echo "catalog-import: capability probe ok: $out" >&2 ;;
    3) die "the running api does not report ${REQUIRED_CAPABILITIES[*]} ($out): deploy 05v-2a and 05v-2b first (capability probe)" ;;
    *) die "cannot read GET /api/v1/health from the running api (exit $rc, ${out:-no output}): the attach is refused (capability probe)" ;;
  esac
}

# prepare_rehearsal ENV_FILE: exports DATABASE_URL (the live URL with ONLY the database name replaced) and the READ-ONLY R2 key pair into this shell,
# so compose interpolation (the shell beats the env file) hands them to the container without ever putting a value on a command line or in a message.
prepare_rehearsal() {
  local env_file="$1" live_url re='^(postgres(ql)?://[^/?#]+)/keyif(\?schema=public)?$' rehearsal_url access secret rw_access mode_bits owner dir content
  live_url="$(sed -n 's/^DATABASE_URL=//p' "$env_file" | head -n 1)"
  # The documented production URL is postgresql://...@postgres:5432/keyif?schema=public: that one optional suffix is carried over, any other query is refused.
  [[ "$live_url" =~ $re ]] || die "$env_file DATABASE_URL is not <scheme>://<authority>/keyif[?schema=public]: the rehearsal URL cannot be derived (rehearsal_url_underivable)"
  rehearsal_url="${BASH_REMATCH[1]}/keyif_restore_rehearsal${BASH_REMATCH[3]}"
  [[ "$rehearsal_url" != "$live_url" ]] || die "the rehearsal URL equals the live URL (rehearsal_url_is_live)"
  # The token directory: a real directory of this user, not writable by others (the owner's umask policy makes 0775 normal, so only o+w is refused).
  dir="$(dirname "$RO_TOKEN_FILE")"
  [[ -e "$dir" || -L "$dir" ]] || die "r2_readonly_token_missing: live-rehearsal needs the read-only R2 token file $RO_TOKEN_FILE; it never falls back to the read-write token"
  [[ -d "$dir" && ! -L "$dir" ]] || die "r2_readonly_token_unsafe: $dir must be a real directory (not a symlink)"
  mode_bits="$(stat -c '%a' "$dir" 2>/dev/null || stat -f '%Lp' "$dir")"
  owner="$(stat -c '%u' "$dir" 2>/dev/null || stat -f '%u' "$dir")"
  [[ "$owner" == "$(id -u)" ]] && (( (8#$mode_bits & 2) == 0 )) || die "r2_readonly_token_unsafe: $dir must be owned by $(id -un) and not world-writable"
  [[ -f "$RO_TOKEN_FILE" && ! -L "$RO_TOKEN_FILE" ]] \
    || die "r2_readonly_token_missing: live-rehearsal needs the read-only R2 token file $RO_TOKEN_FILE; it never falls back to the read-write token"
  mode_bits="$(stat -c '%a' "$RO_TOKEN_FILE" 2>/dev/null || stat -f '%Lp' "$RO_TOKEN_FILE")"
  owner="$(stat -c '%u' "$RO_TOKEN_FILE" 2>/dev/null || stat -f '%u' "$RO_TOKEN_FILE")"
  [[ "$mode_bits" == 600 && "$owner" == "$(id -u)" ]] || die "r2_readonly_token_unsafe: $RO_TOKEN_FILE must be mode 0600 and owned by $(id -un)"
  # One read after the checks (narrows the check-then-read window); both values come out of the same text.
  content="$(cat "$RO_TOKEN_FILE")" || die "r2_readonly_token_unreadable: $RO_TOKEN_FILE"
  access="$(printf '%s\n' "$content" | sed -n 's/^R2_RO_ACCESS_KEY_ID=//p' | head -n 1)"
  secret="$(printf '%s\n' "$content" | sed -n 's/^R2_RO_SECRET_ACCESS_KEY=//p' | head -n 1)"
  content=""
  [[ "$access" =~ ^[A-Za-z0-9]{8,128}$ && "$secret" =~ ^[A-Za-z0-9/+=_-]{8,255}$ ]] \
    || die "r2_readonly_token_invalid: $RO_TOKEN_FILE must define R2_RO_ACCESS_KEY_ID and R2_RO_SECRET_ACCESS_KEY"
  # The file must hold a DIFFERENT key than the read-write one of the env file: a copy of that token under the read-only name would defeat the barrier.
  rw_access="$(sed -n 's/^S3_ACCESS_KEY_ID=//p' "$env_file" | head -n 1)"
  # An env file may quote the value ("..." or '...'): strip one pair so the comparison sees the key itself.
  if [[ "$rw_access" =~ ^\"(.*)\"$ || "$rw_access" =~ ^\'(.*)\'$ ]]; then rw_access="${BASH_REMATCH[1]}"; fi
  [[ -z "$rw_access" || "$rw_access" != "$access" ]] || die "r2_readonly_token_is_readwrite: $RO_TOKEN_FILE holds the access key of $env_file; create a read-only token"
  export DATABASE_URL="$rehearsal_url" S3_ACCESS_KEY_ID="$access" S3_SECRET_ACCESS_KEY="$secret"
}

# api_image_check IMAGE_ID COMPOSE_CMD...: the image check of the capability probe WITHOUT the capability part (spec 4.10): `apply --kind bulk` needs the api
# container RUNNING on this checkout's image (the importer writes ACTIVE products the api serves at once); the family capabilities are not required.
api_image_check() {
  local image_id="$1" api running serving
  shift
  local compose=("$@")
  api="$("${compose[@]}" ps -q api)" || die "docker compose ps failed; cannot tell whether the api is running (apply --kind bulk needs it)"
  api="$(printf '%s\n' "$api" | head -n 1)"
  [[ -n "$api" ]] || die "apply --kind bulk needs the api container RUNNING on this checkout's image; it is down"
  running="$(docker inspect --format '{{.State.Running}}' "$api")" || die "cannot inspect the api container"
  [[ "$running" == true ]] || die "apply --kind bulk needs the api container RUNNING; it is not"
  serving="$(docker inspect --format '{{.Image}}' "$api")" || die "cannot inspect the api container"
  [[ "$serving" == "$image_id" ]] || die "the running api uses another image ($serving) than $image_id: finish the deploy first"
}

main() {
  # Before the first docker or git call: a leftover project, daemon or context selection must not steer any of them (the project is the compose file's `keyif-prod`).
  unset COMPOSE_PROJECT_NAME DOCKER_HOST DOCKER_CONTEXT
  local mode="${1:-}"
  [[ -n "$mode" && "$mode" != -h && "$mode" != --help ]] || usage
  shift

  # `stage` is a Mac mode for the seed kind; the bulk kind stages on the server (offline), so it passes here and is checked against --kind below.
  if ! in_list "$mode" "${READ_ONLY_MODES[@]}" "${DB_MODES[@]}" stage; then
    die "unknown mode '$mode' (generate, freeze, local-seed and cleanup-demo-objects run on the Mac, never here)"
  fi

  # ---- argument allowlist: nothing the operator types reaches the importer unchecked ----
  local scratch="" plan_sha="" upload_sha="" ack="" batch="" sample="" conditional="" yes=0 metadata="" kind="" set_name="" max_chunks="" wave="" after_canary="" chunk="" chunk_products="" rehearsal=0
  local scope="" only="" run_id="" rows_sha="" delta="" hidden=0 freeze=0
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --scratch) need_value "$@"; scratch="$2"; shift 2 ;;
      --plan-sha256) need_value "$@"; plan_sha="$2"; shift 2 ;;
      --upload-plan-sha256) need_value "$@"; upload_sha="$2"; shift 2 ;;
      --ack) need_value "$@"; ack="$2"; shift 2 ;;
      --batch) need_value "$@"; batch="$2"; shift 2 ;;
      --sample) need_value "$@"; sample="$2"; shift 2 ;;
      --conditional) need_value "$@"; conditional="$2"; shift 2 ;;
      --metadata) need_value "$@"; metadata="$2"; shift 2 ;;
      --kind) need_value "$@"; kind="$2"; shift 2 ;;
      --set) need_value "$@"; set_name="$2"; shift 2 ;;
      --max-chunks) need_value "$@"; max_chunks="$2"; shift 2 ;;
      # `--wave` takes seeded|new for attach and is a bare switch for bulk (the whole wave).
      --wave) if [[ $# -ge 2 && "$2" != --* ]]; then wave="$2"; shift 2; else wave=__all__; shift; fi ;;
      --chunk) need_value "$@"; chunk="$2"; shift 2 ;;
      --chunk-products) need_value "$@"; chunk_products="$2"; shift 2 ;;
      --rehearsal) rehearsal=1; shift ;;
      --after-canary) need_value "$@"; after_canary="$2"; shift 2 ;;
      --scope) need_value "$@"; scope="$2"; shift 2 ;;
      --only) need_value "$@"; only="$2"; shift 2 ;;
      --delta) need_value "$@"; delta="$2"; shift 2 ;;
      --hidden) hidden=1; shift ;;
      --freeze) freeze=1; shift ;;
      --run) need_value "$@"; run_id="$2"; shift 2 ;;
      --rows-sha256) need_value "$@"; rows_sha="$2"; shift 2 ;;
      --yes) yes=1; shift ;;
      --profile) die "--profile is fixed to 'live' by this script" ;;
      --tool-commit) die "--tool-commit is not accepted: the commit is the image's GIT_SHA" ;;
      *) die "unsupported argument '$1'" ;;
    esac
  done
  [[ -z "$plan_sha" || "$plan_sha" =~ ^[a-f0-9]{64}$ ]] || die "--plan-sha256 must be 64 lower-case hex characters"
  [[ -z "$upload_sha" || "$upload_sha" =~ ^[a-f0-9]{64}$ ]] || die "--upload-plan-sha256 must be 64 lower-case hex characters"
  if [[ "$kind" == slug-refold && "$mode" == revert ]]; then
    [[ "$ack" =~ ^[a-f0-9-]{36}:[a-f0-9]{12}$ ]] || die "--ack of revert must be RUN_ID:<first 12 hex of --rows-sha256>"
  else
    [[ -z "$ack" || "$ack" =~ ^[a-f0-9]{12}$ ]] || die "--ack must be the first 12 hex characters of the digest"
  fi
  [[ -z "$batch" || "$batch" =~ ^[a-f0-9-]{36}$ ]] || die "--batch must be a batch id (uuid)"
  [[ -z "$sample" || "$sample" =~ ^[0-9]{1,4}$ ]] || die "--sample must be a number"
  [[ -z "$conditional" || "$conditional" == if-none-match || "$conditional" == head-then-put ]] \
    || die "--conditional must be if-none-match or head-then-put"
  [[ -z "$metadata" || "$metadata" == embedded ]] || die "--metadata only accepts 'embedded'"
  # CV2-16g1a: the opening delta rides on the seed kind; its flags are checked here and again by the importer.
  [[ -z "$delta" || "$delta" == openings ]] || die "--delta only accepts 'openings'"
  if [[ -n "$delta" ]]; then
    [[ -z "$kind" || "$kind" == seed ]] || die "--delta openings is the seed kind's (no --kind $kind)"
    in_list "$mode" "${DELTA_MODES[@]}" || die "--delta openings works with verify, plan, snapshot, upload, apply, report, rollback, deactivate and reactivate only"
    [[ -z "$metadata$wave$max_chunks$chunk$chunk_products" ]] || die "--delta openings takes no --metadata, --wave, --max-chunks, --chunk or --chunk-products"
    # CV2-16g3a: the set registry; `--set g1a|g1b|g2a|g3a` (default g1a, the importer applies the same default) selects the doors, the sliding doors, the PVC windows or the curtains.
    [[ -z "$set_name" || "$set_name" == g1a || "$set_name" == g1b || "$set_name" == g2a || "$set_name" == g3a ]] || die "--set must be g1a, g1b, g2a or g3a with --delta openings"
    if in_list "$mode" verify plan upload apply report; then
      [[ -n "$scratch" ]] || die "$mode --delta openings needs --scratch (the frozen delta directory)"
    fi
    if in_list "$mode" rollback deactivate reactivate; then
      [[ -n "$batch" ]] || die "$mode --delta openings needs --batch ID"
    fi
    [[ "$hidden$only$after_canary" == 0 || "$mode" == apply ]] || die "--hidden, --only and --after-canary belong to apply --delta openings"
    [[ -z "$only" || "$only" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,255}(,[A-Za-z0-9][A-Za-z0-9._-]{0,255})*$ ]] || die "--only must be a comma-separated list of model ids"
    [[ -z "$only" || -z "$after_canary" ]] || die "--only (the canary) and --after-canary are two applies, never one"
    # Live safety: outside a rehearsal an apply is hidden-first and exactly one canary step (the canary id is fixed; the importer re-checks it).
    if [[ "$mode" == apply && "$rehearsal" -eq 0 ]]; then
      [[ "$hidden" -eq 1 ]] || die "apply --delta openings needs --hidden (the doors are created INACTIVE; reactivate flips them)"
      [[ -n "$only" || -n "$after_canary" ]] || die "apply --delta openings needs exactly one of --only (the canary) and --after-canary BATCHID"
      local canary=kapi-duz-mese-86
      [[ "$set_name" != g1b ]] || canary=kapi-barn-lake-90
      [[ "$set_name" != g2a ]] || canary=pencere-vasistas-beyaz-90x120
      [[ "$set_name" != g3a ]] || canary=perde-santuk-tul-ekru-200
      [[ -z "$only" || "$only" == "$canary" ]] || die "--only must be exactly the canary $canary of the set"
    fi
    [[ "$freeze" -eq 0 || "$mode" == verify ]] || die "--freeze belongs to verify --delta openings"
  else
    [[ "$hidden" -eq 0 && "$freeze" -eq 0 ]] || die "--hidden and --freeze belong to --delta openings"
  fi
  [[ -z "$kind" || "$kind" == seed || "$kind" == attach || "$kind" == bulk || "$kind" == surface || "$kind" == object || "$kind" == slug-refold ]] || die "--kind must be seed, attach, bulk, surface, object or slug-refold"
  # CV2-17: the slug refold flags belong to --kind slug-refold only, and that kind takes no other kind's flags.
  if [[ "$kind" == slug-refold ]]; then
    in_list "$mode" "${SLUG_REFOLD_MODES[@]}" || die "--kind slug-refold works with plan, apply and revert only"
    [[ -z "$scratch$upload_sha$batch$sample$conditional$metadata$set_name$max_chunks$wave$after_canary$chunk$chunk_products" ]] \
      || die "--kind slug-refold takes --scope, --only, --plan-sha256, --ack, --yes, --run and --rows-sha256 only"
    if [[ "$mode" == revert ]]; then
      [[ "$run_id" =~ ^[a-f0-9-]{36}$ && "$rows_sha" =~ ^[a-f0-9]{64}$ ]] || die "revert --kind slug-refold needs --run RUN_ID and --rows-sha256 SHA"
      [[ -z "$scope$only$plan_sha" ]] || die "revert --kind slug-refold takes no --scope, --only or --plan-sha256"
    else
      [[ "$scope" == importer || "$scope" == vendor ]] || die "--scope must be importer or vendor"
      [[ -z "$only" || "$only" =~ ^[A-Za-z0-9:._-]{1,200}$ ]] || die "--only must be a product key or id"
      [[ -z "$run_id$rows_sha" ]] || die "--run and --rows-sha256 belong to revert --kind slug-refold"
    fi
  else
    [[ -z "$scope$run_id$rows_sha" && ( -z "$only" || -n "$delta" ) ]] || die "--scope, --only, --run and --rows-sha256 belong to --kind slug-refold"
    [[ "$mode" != revert ]] || die "revert belongs to --kind slug-refold"
  fi
  [[ -z "$max_chunks" || "$max_chunks" =~ ^[1-9][0-9]{0,3}$ ]] || die "--max-chunks must be a positive number"
  [[ -z "$set_name" || "$kind" == surface || "$kind" == object || -n "$delta" ]] || die "--set belongs to --kind surface or object, or --delta openings"
  if [[ "$kind" == bulk || "$kind" == surface || "$kind" == object ]]; then
    [[ -z "$wave" || "$wave" == __all__ ]] || die "--wave takes no value with --kind $kind (it means the whole wave)"
  else
    [[ -z "$wave" || "$wave" == seeded || "$wave" == new ]] || die "--wave must be seeded or new"
  fi
  [[ -z "$chunk" || "$chunk" =~ ^[0-9]{1,4}$ ]] || die "--chunk must be a number"
  [[ -z "$chunk_products" || ( "$chunk_products" =~ ^[1-9][0-9]{0,2}$ && "$chunk_products" -le 500 ) ]] || die "--chunk-products must be a number from 1 to 500"
  [[ -z "$chunk" || ( "$kind" == bulk && "$mode" == upload ) ]] || die "--chunk belongs to upload --kind bulk"
  [[ -z "$chunk_products" || ( "$kind" == bulk ) && ( "$mode" == plan || "$mode" == upload || "$mode" == apply || "$mode" == report ) ]] \
    || die "--chunk-products belongs to plan, upload, apply and report --kind bulk"
  [[ -z "$after_canary" || "$after_canary" =~ ^[a-f0-9-]{36}$ ]] || die "--after-canary must be a batch id (uuid)"
  [[ -z "$after_canary" || ( ( "$kind" == attach || "$kind" == bulk || "$kind" == surface || "$kind" == object || -n "$delta" ) && "$mode" == apply ) ]] || die "--after-canary belongs to apply --kind attach, bulk, surface or object, or apply --delta openings"
  if [[ "$kind" == attach ]]; then
    in_list "$mode" "${ATTACH_MODES[@]}" || die "--kind attach works with plan, upload, apply, report, rollback, deactivate and reactivate only"
    [[ -z "$metadata" ]] || die "--kind attach has no embedded metadata"
  fi
  [[ -z "$max_chunks" || ( ( "$kind" == attach || "$kind" == bulk || "$kind" == surface || "$kind" == object ) && "$mode" == apply ) ]] || die "--max-chunks belongs to apply --kind attach, bulk, surface or object"
  if [[ "$kind" == bulk ]]; then
    in_list "$mode" "${BULK_MODES[@]}" || die "--kind bulk works with verify, stage, snapshot, plan, upload, apply, report, rollback, deactivate and reactivate only"
    [[ -z "$metadata" ]] || die "--kind bulk has no embedded metadata"
    if in_list "$mode" rollback deactivate reactivate; then
      [[ -n "$wave" || -n "$batch" ]] || die "$mode --kind bulk needs --batch ID or --wave"
    fi
  elif [[ "$kind" == surface ]]; then
    in_list "$mode" "${SURFACE_MODES[@]}" || die "--kind surface works with verify, snapshot, plan, upload, apply, report, rollback, deactivate and reactivate only (generate runs on the Mac)"
    [[ -z "$metadata" ]] || die "--kind surface has no embedded metadata"
    [[ -z "$set_name" || "$set_name" == w1a || "$set_name" == w1b ]] || die "--set must be w1a or w1b"
    if in_list "$mode" rollback deactivate reactivate; then
      [[ -n "$wave" || -n "$batch" ]] || die "$mode --kind surface needs --batch ID or --wave"
    fi
    if in_list "$mode" verify upload; then
      [[ -n "$scratch" ]] || die "$mode --kind surface needs --scratch (objects/ and out/)"
    fi
  elif [[ "$kind" == object ]]; then
    in_list "$mode" "${OBJECT_MODES[@]}" || die "--kind object works with verify, snapshot, plan, upload, apply, report, rollback, deactivate and reactivate only (freeze runs on the Mac)"
    [[ -z "$metadata" ]] || die "--kind object has no embedded metadata"
    [[ -z "$set_name" || "$set_name" == c1 || "$set_name" == rec ]] || die "--set must be c1 or rec with --kind object"
    if in_list "$mode" rollback deactivate reactivate; then
      [[ -n "$wave" || -n "$batch" ]] || die "$mode --kind object needs --batch ID or --wave"
    fi
    if in_list "$mode" verify upload; then
      [[ -n "$scratch" ]] || die "$mode --kind object needs --scratch (objects/ and out/)"
    fi
  elif [[ "$mode" == stage ]]; then
    die "stage runs on the Mac for the seed kind (use --kind bulk to stage the wave-1 shards here)"
  fi
  if [[ -n "$wave" ]]; then
    in_list "$mode" rollback deactivate reactivate && [[ "$kind" == attach || "$kind" == bulk || "$kind" == surface || "$kind" == object ]] || die "--wave belongs to deactivate, reactivate and rollback --kind attach, bulk, surface or object"
    [[ -z "$batch" ]] || die "--wave and --batch exclude each other (a batch has one wave)"
  fi
  if [[ -n "$metadata" && ( "$mode" == apply || "$mode" == upload ) ]]; then
    die "$mode runs on the verified bundle path (family_original_key and the object bytes), never --metadata embedded"
  fi
  if in_list "$mode" "${MUTATING_MODES[@]}" && [[ "$yes" -ne 1 ]]; then
    die "$mode writes: it needs --yes (and the owner's go for this plan digest)"
  fi
  if ! in_list "$mode" "${MUTATING_MODES[@]}" && [[ "$yes" -eq 1 ]]; then
    die "$mode is read-only; --yes is refused"
  fi
  if [[ "$mode" == self-check || "$mode" == smoke ]]; then
    [[ -z "$scratch" && -z "$plan_sha$upload_sha$ack$batch$sample$conditional$metadata$kind$max_chunks$wave$after_canary$chunk$chunk_products$scope$only$run_id$rows_sha$delta" && "$hidden" -eq 0 && "$freeze" -eq 0 && "$rehearsal" -eq 0 ]] || die "$mode takes no arguments"
  fi
  if [[ "$rehearsal" -eq 1 ]]; then
    [[ "$kind" == bulk || "$kind" == attach || "$kind" == surface || "$kind" == object || "$kind" == slug-refold || -n "$delta" ]] || die "--rehearsal works with --kind bulk, attach, surface, object or slug-refold, or --delta openings, only"
    in_list "$mode" "${REHEARSAL_MODES[@]}" || die "--rehearsal works with plan, report, apply, rollback, deactivate, reactivate, snapshot and (slug-refold) revert only (no upload, probe, verify or stage)"
  fi

  # ---- the checkout and the image it was built into (deploy.sh exports IMAGE_TAG only inside its own process) ----
  cd "$(dirname "${BASH_SOURCE[0]}")/.."
  if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
    die "the checkout has local changes; the image would not match it (deploy.sh refuses the same)"
  fi
  local tag image revision image_id
  tag="$(git rev-parse --short=12 HEAD)"
  export IMAGE_TAG="$tag"
  image="$IMAGE_REPO:$tag"
  image_id="$(docker image inspect --format '{{.Id}}' "$image" 2>/dev/null)" \
    || die "image $image not found: run infra/deploy.sh for this commit first"
  revision="$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")"
  [[ "$revision" == "$tag" ]] || die "image $image was built from revision '${revision:-none}', not $tag (rebuild it with infra/deploy.sh)"
  echo "catalog-import: mode=$mode image=$image id=$image_id revision=$revision" >&2

  # ---- scratch directory: resolved, read-only, readable by the uid that runs the container ----
  local uid gid mount=()
  uid="$(id -u)"
  gid="$(id -g)"
  local args=()
  if [[ -n "$scratch" ]]; then
    [[ "$scratch" == /* && -d "$scratch" && -r "$scratch" && -x "$scratch" ]] \
      || die "--scratch must be an existing absolute directory readable by $(id -un)"
    [[ "$scratch" != *[:,]* ]] || die "--scratch must not contain ':' or ','"
    scratch="$(cd "$scratch" && pwd -P)"
    [[ "$scratch" != *[:,]* ]] || die "--scratch resolves to a path containing ':' or ','"
    mount=(-v "$scratch:/scratch:ro")
    # The bulk kind writes next to its inputs: `out/` (anchors.json, stage.json, upload-KKK.json) is the one writable part of the scratch directory.
    if [[ "$kind" == bulk || "$kind" == surface || "$kind" == object ]] && in_list "$mode" verify stage upload; then
      [[ -d "$scratch/out" && -w "$scratch/out" ]] || die "--kind $kind $mode needs a writable $scratch/out"
      # The one read-write mount: never a symlink, and it must resolve to exactly $scratch/out (no write outside the scratch directory).
      [[ ! -L "$scratch/out" ]] || die "$scratch/out must not be a symlink"
      local out_real
      out_real="$(cd "$scratch/out" && pwd -P)" || die "cannot resolve $scratch/out"
      [[ "$out_real" == "$scratch/out" ]] || die "$scratch/out resolves outside $scratch ($out_real)"
      mount+=(-v "$scratch/out:/scratch/out:rw")
    fi
    # The opening delta reads its frozen files from the (read-only) scratch directory under the importer's own flag name.
    if [[ -n "$delta" ]]; then args+=(--delta-dir /scratch); else args+=(--scratch /scratch); fi

  elif [[ "$mode" == verify ]]; then
    die "verify needs --scratch"
  fi
  [[ -z "$plan_sha" ]] || args+=(--plan-sha256 "$plan_sha")
  [[ -z "$upload_sha" ]] || args+=(--upload-plan-sha256 "$upload_sha")
  [[ -z "$ack" ]] || args+=(--ack "$ack")
  [[ -z "$batch" ]] || args+=(--batch "$batch")
  [[ -z "$sample" ]] || args+=(--sample "$sample")
  [[ -z "$conditional" ]] || args+=(--conditional "$conditional")
  [[ -z "$metadata" ]] || args+=(--metadata "$metadata")
  [[ -z "$kind" ]] || args+=(--kind "$kind")
  [[ -z "$set_name" ]] || args+=(--set "$set_name")
  [[ -z "$max_chunks" ]] || args+=(--max-chunks "$max_chunks")
  if [[ "$wave" == __all__ ]]; then args+=(--wave); elif [[ -n "$wave" ]]; then args+=(--wave "$wave"); fi
  [[ -z "$after_canary" ]] || args+=(--after-canary "$after_canary")
  [[ -z "$chunk" ]] || args+=(--chunk "$chunk")
  [[ -z "$chunk_products" ]] || args+=(--chunk-products "$chunk_products")
  [[ -z "$scope" ]] || args+=(--scope "$scope")
  [[ -z "$only" ]] || args+=(--only "$only")
  [[ -z "$delta" ]] || args+=(--delta "$delta")
  [[ "$hidden" -eq 0 ]] || args+=(--hidden)
  [[ "$freeze" -eq 0 ]] || args+=(--freeze)
  [[ -z "$run_id" ]] || args+=(--run "$run_id")
  [[ -z "$rows_sha" ]] || args+=(--rows-sha256 "$rows_sha")
  [[ "$yes" -eq 0 ]] || args+=(--yes)

  # ---- offline modes: no network, no secrets, read-only root filesystem ----
  if in_list "$mode" "${READ_ONLY_MODES[@]}" || [[ "$kind" == bulk && "$mode" == stage ]]; then
    local offline=()
    case "$mode" in
      self-check) offline=(verify --self-check) ;;
      smoke) offline=(verify --smoke) ;;
      verify) offline=(verify ${args[@]+"${args[@]}"}) ;;
      stage) offline=(stage ${args[@]+"${args[@]}"}) ;;
    esac
    exec docker run --rm --network none --read-only --tmpfs /tmp --cap-drop ALL \
      --security-opt no-new-privileges:true --user "$uid:$gid" -e HOME=/tmp \
      ${mount[@]+"${mount[@]}"} --entrypoint node "$image_id" "$CLI" "${offline[@]}"
  fi

  # ---- database modes: the `importer` service of both compose files, profile ops ----
  local env_file=infra/.env.production
  [[ -f "$env_file" ]] || die "missing $env_file"
  # compose interpolation silently truncates a value at '$' and lets variables exported in this shell beat the env file:
  # refuse the first, drop the second (the importer's profile guard would catch a wrong target, not a wrong credential).
  if grep -qE '^(DATABASE_URL|S3_[A-Z_]+|ASSET_PUBLIC_URL)=.*[$]' "$env_file"; then
    die "$env_file has a '\$' in a value the importer reads; compose interpolation would truncate it"
  fi
  unset DATABASE_URL S3_ENDPOINT S3_REGION S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY S3_FORCE_PATH_STYLE \
    ASSET_PUBLIC_URL CATALOG_IMPORT_LIVE CATALOG_IMPORT_REHEARSAL COMPOSE_PROFILES GIT_SHA
  local compose=(docker compose -f infra/docker-compose.prod.yml -f infra/docker-compose.tunnel.yml --env-file "$env_file")
  local profile=live live_switch=(-e CATALOG_IMPORT_LIVE=1)
  if [[ "$rehearsal" -eq 1 ]]; then
    profile=live-rehearsal
    live_switch=(-e CATALOG_IMPORT_REHEARSAL=1)
    prepare_rehearsal "$env_file"
  fi
  if in_list "$mode" "${MUTATING_MODES[@]}"; then
    # A write must come from the image that is serving: refuse only on a definite mismatch (api down is not one). A rehearsal does not touch what the
    # api serves (it writes the restored copy), so it skips this check.
    local api serving ps_out
    if [[ "$rehearsal" -eq 0 ]]; then
      # A failing `compose ps` is not "api is down": it stops the write (the runbook's break-glass section covers an incident).
      ps_out="$("${compose[@]}" ps -q api)" || die "docker compose ps failed; cannot tell which image is serving"
      api="$(printf '%s\n' "$ps_out" | head -n 1)"
      if [[ -n "$api" ]]; then
        serving="$(docker inspect --format '{{.Image}}' "$api")" || die "cannot inspect the api container"
        [[ "$serving" == "$image_id" ]] \
          || die "the running api uses another image ($serving) than $image_id: finish the deploy first"
      fi
    fi
    # Live changes, and rehearsals of them, only go through main (AGENTS.md): the gates deploy from main before the rehearsal, so the checkout
    # must be contained in origin/main either way. A pre-merge rehearsal is not supported.
    git rev-parse --verify --quiet origin/main >/dev/null || die "origin/main is unknown here (git fetch origin)"
    git merge-base --is-ancestor HEAD origin/main || die "HEAD is not contained in origin/main: live and rehearsal writes use a commit of main"
    if [[ "$rehearsal" -eq 1 ]]; then
      echo "catalog-import: REHEARSAL WRITE ($mode) on keyif_restore_rehearsal; the importer re-checks the profile, the digest and --ack" >&2
    else
      echo "catalog-import: LIVE WRITE ($mode) requested; the importer re-checks the profile, the digest and --ack" >&2
    fi
  fi
  # CV2-05v-6c (finding A1): an attach writes ACTIVE products that become sibling cards the moment they exist, so the api that
  # collapses them must be serving first. Unlike every other mode, "api down" is a refusal here, and the probe fails closed.
  if [[ ( "$kind" == bulk || "$kind" == surface || "$kind" == object ) && "$mode" == apply && "$rehearsal" -eq 0 ]]; then
    api_image_check "$image_id" "${compose[@]}"
  fi
  # CV2-17: old product links resolve only through the api's former-slug resolver, so a refold (or its revert) needs that api serving.
  # A rehearsal (CV2-17 follow-up) writes only the restored copy keyif_restore_rehearsal, which the serving api never reads, so it skips
  # this check exactly like the bulk, surface, object and attach rehearsals.
  if [[ "$kind" == slug-refold && ( "$mode" == apply || "$mode" == revert ) && "$rehearsal" -eq 0 ]]; then
    api_image_check "$image_id" "${compose[@]}"
  fi
  # CV2-16g1a: the doors are written hidden, but the serving api must already know their families before the ACTIVE flip, so the image must match.
  if [[ -n "$delta" && "$mode" == apply && "$rehearsal" -eq 0 ]]; then
    api_image_check "$image_id" "${compose[@]}"
  fi
  if [[ "$kind" == attach && "$mode" == apply && "$rehearsal" -eq 0 ]]; then
    attach_capability_probe "$image_id" "${compose[@]}"
  fi
  # The R2 key pair is only needed where the importer talks to the store; blank it everywhere else (least privilege).
  local blank=()
  if ! in_list "$mode" upload probe report; then
    blank=(-e S3_ACCESS_KEY_ID= -e S3_SECRET_ACCESS_KEY=)
  fi
  exec "${compose[@]}" --profile ops run --rm --no-deps -T --user "$uid:$gid" "${live_switch[@]}" \
    ${blank[@]+"${blank[@]}"} \
    ${mount[@]+"${mount[@]}"} importer "$mode" --profile "$profile" ${args[@]+"${args[@]}"}
}

main "$@"

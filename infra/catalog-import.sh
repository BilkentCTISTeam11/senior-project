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
# CV2-05v-6c capability probe, run INSIDE the api container (node is there; nothing else is needed). Exit 0: both capabilities are
# reported; 3: the api answers but a capability is missing; 4: it cannot be read (down, not ok, malformed). Prints what it found.
# The URL is the container's own health check (port from API_PORT, default 3000); a missing `capabilities` key is an old api.
REQUIRED_CAPABILITIES=(family-read@1 family-collapse@1)
PROBE_JS='const need=process.argv.slice(1);fetch("http://127.0.0.1:"+(process.env.API_PORT||3000)+"/api/v1/health",{signal:AbortSignal.timeout(5000)}).then(r=>r.ok?r.json():Promise.reject(new Error("status"))).then(j=>{const c=Array.isArray(j&&j.capabilities)?j.capabilities:[];const missing=need.filter(k=>!c.includes(k));console.log(JSON.stringify({capabilities:c,missing}));process.exit(missing.length?3:0)}).catch(()=>{console.log("{\"error\":\"health_unreadable\"}");process.exit(4)})'
DB_MODES=(plan snapshot report upload apply probe rollback deactivate reactivate)
MUTATING_MODES=(upload apply probe rollback deactivate reactivate)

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

main() {
  local mode="${1:-}"
  [[ -n "$mode" && "$mode" != -h && "$mode" != --help ]] || usage
  shift

  if ! in_list "$mode" "${READ_ONLY_MODES[@]}" "${DB_MODES[@]}"; then
    die "unknown mode '$mode' (stage, generate, local-seed and cleanup-demo-objects run on the Mac, never here)"
  fi

  # ---- argument allowlist: nothing the operator types reaches the importer unchecked ----
  local scratch="" plan_sha="" upload_sha="" ack="" batch="" sample="" conditional="" yes=0 metadata="" kind="" max_chunks="" wave="" after_canary=""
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
      --max-chunks) need_value "$@"; max_chunks="$2"; shift 2 ;;
      --wave) need_value "$@"; wave="$2"; shift 2 ;;
      --after-canary) need_value "$@"; after_canary="$2"; shift 2 ;;
      --yes) yes=1; shift ;;
      --profile) die "--profile is fixed to 'live' by this script" ;;
      --tool-commit) die "--tool-commit is not accepted: the commit is the image's GIT_SHA" ;;
      *) die "unsupported argument '$1'" ;;
    esac
  done
  [[ -z "$plan_sha" || "$plan_sha" =~ ^[a-f0-9]{64}$ ]] || die "--plan-sha256 must be 64 lower-case hex characters"
  [[ -z "$upload_sha" || "$upload_sha" =~ ^[a-f0-9]{64}$ ]] || die "--upload-plan-sha256 must be 64 lower-case hex characters"
  [[ -z "$ack" || "$ack" =~ ^[a-f0-9]{12}$ ]] || die "--ack must be the first 12 hex characters of the digest"
  [[ -z "$batch" || "$batch" =~ ^[a-f0-9-]{36}$ ]] || die "--batch must be a batch id (uuid)"
  [[ -z "$sample" || "$sample" =~ ^[0-9]{1,4}$ ]] || die "--sample must be a number"
  [[ -z "$conditional" || "$conditional" == if-none-match || "$conditional" == head-then-put ]] \
    || die "--conditional must be if-none-match or head-then-put"
  [[ -z "$metadata" || "$metadata" == embedded ]] || die "--metadata only accepts 'embedded'"
  [[ -z "$kind" || "$kind" == seed || "$kind" == attach ]] || die "--kind must be seed or attach"
  [[ -z "$max_chunks" || "$max_chunks" =~ ^[1-9][0-9]{0,3}$ ]] || die "--max-chunks must be a positive number"
  [[ -z "$wave" || "$wave" == seeded || "$wave" == new ]] || die "--wave must be seeded or new"
  [[ -z "$after_canary" || "$after_canary" =~ ^[a-f0-9-]{36}$ ]] || die "--after-canary must be a batch id (uuid)"
  [[ -z "$after_canary" || ( "$kind" == attach && "$mode" == apply ) ]] || die "--after-canary belongs to apply --kind attach"
  if [[ "$kind" == attach ]]; then
    in_list "$mode" "${ATTACH_MODES[@]}" || die "--kind attach works with plan, upload, apply, report, rollback, deactivate and reactivate only"
    [[ -z "$metadata" ]] || die "--kind attach has no embedded metadata"
  fi
  [[ -z "$max_chunks" || ( "$kind" == attach && "$mode" == apply ) ]] || die "--max-chunks belongs to apply --kind attach"
  if [[ -n "$wave" ]]; then
    [[ "$kind" == attach ]] && in_list "$mode" rollback deactivate reactivate || die "--wave belongs to deactivate, reactivate and rollback --kind attach"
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
    [[ -z "$scratch" && -z "$plan_sha$upload_sha$ack$batch$sample$conditional$metadata$kind$max_chunks$wave$after_canary" ]] || die "$mode takes no arguments"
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
    args+=(--scratch /scratch)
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
  [[ -z "$max_chunks" ]] || args+=(--max-chunks "$max_chunks")
  [[ -z "$wave" ]] || args+=(--wave "$wave")
  [[ -z "$after_canary" ]] || args+=(--after-canary "$after_canary")
  [[ "$yes" -eq 0 ]] || args+=(--yes)

  # ---- offline modes: no network, no secrets, read-only root filesystem ----
  if in_list "$mode" "${READ_ONLY_MODES[@]}"; then
    local offline=()
    case "$mode" in
      self-check) offline=(verify --self-check) ;;
      smoke) offline=(verify --smoke) ;;
      verify) offline=(verify ${args[@]+"${args[@]}"}) ;;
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
    ASSET_PUBLIC_URL CATALOG_IMPORT_LIVE COMPOSE_PROFILES GIT_SHA
  local compose=(docker compose -f infra/docker-compose.prod.yml -f infra/docker-compose.tunnel.yml --env-file "$env_file")
  if in_list "$mode" "${MUTATING_MODES[@]}"; then
    # A write must come from the image that is serving: refuse only on a definite mismatch (api down is not one).
    local api serving ps_out
    # A failing `compose ps` is not "api is down": it stops the write (the runbook's break-glass section covers an incident).
    ps_out="$("${compose[@]}" ps -q api)" || die "docker compose ps failed; cannot tell which image is serving"
    api="$(printf '%s\n' "$ps_out" | head -n 1)"
    if [[ -n "$api" ]]; then
      serving="$(docker inspect --format '{{.Image}}' "$api")" || die "cannot inspect the api container"
      [[ "$serving" == "$image_id" ]] \
        || die "the running api uses another image ($serving) than $image_id: finish the deploy first"
    fi
    # Live changes only go through main (AGENTS.md): the checkout must be contained in origin/main.
    git rev-parse --verify --quiet origin/main >/dev/null || die "origin/main is unknown here (git fetch origin)"
    git merge-base --is-ancestor HEAD origin/main || die "HEAD is not contained in origin/main: live writes use a commit of main"
    echo "catalog-import: LIVE WRITE ($mode) requested; the importer re-checks the profile, the digest and --ack" >&2
  fi
  # CV2-05v-6c (finding A1): an attach writes ACTIVE products that become sibling cards the moment they exist, so the api that
  # collapses them must be serving first. Unlike every other mode, "api down" is a refusal here, and the probe fails closed.
  if [[ "$kind" == attach && "$mode" == apply ]]; then
    attach_capability_probe "$image_id" "${compose[@]}"
  fi
  # The R2 key pair is only needed where the importer talks to the store; blank it everywhere else (least privilege).
  local blank=()
  if ! in_list "$mode" upload probe report; then
    blank=(-e S3_ACCESS_KEY_ID= -e S3_SECRET_ACCESS_KEY=)
  fi
  exec "${compose[@]}" --profile ops run --rm --no-deps -T --user "$uid:$gid" -e CATALOG_IMPORT_LIVE=1 \
    ${blank[@]+"${blank[@]}"} \
    ${mount[@]+"${mount[@]}"} importer "$mode" --profile live ${args[@]+"${args[@]}"}
}

main "$@"

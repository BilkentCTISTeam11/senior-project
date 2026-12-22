#!/usr/bin/env bash
# Load a material library pack on the live server (OC-36, docs/tasks/capture/OC-36-go-live.md): runs the loader
# (`node /app/api/dist/scripts/library-load.js`) as a one-off container of the image infra/deploy.sh built, from the
# deployment checkout on the ai-server:
#
#   infra/library-load.sh /abs/path/pack <pack sha256>                          # dry run: checks everything, prints the plan
#   infra/library-load.sh /abs/path/pack <pack sha256> --yes                    # uploads what is missing, then adds the rows
#   infra/library-load.sh /abs/path/pack <pack sha256> --update-review [--yes]  # a later pack: only review fields may change
#
# Nothing is ever deleted or overwritten; a stopped run is simply repeated. Like infra/detector-register.sh it derives
# IMAGE_TAG from the checkout, refuses a dirty tree, a missing image or an image built from another commit, and runs as the
# operator's uid with a read-only root filesystem and the pack mounted read-only. The database name is fixed to `keyif` and
# the bucket to S3_BUCKET of infra/.env.production. A write (--yes) needs the owner's go and a commit contained in origin/main.
set -euo pipefail

IMAGE_REPO=renoda/api

die() {
  echo "library-load: $*" >&2
  exit 1
}

usage() {
  sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//' >&2
  exit 2
}

main() {
  [[ $# -ge 2 && "$1" != -h && "$1" != --help ]] || usage
  local pack="$1" sha="$2" yes=0
  shift 2
  [[ "$pack" == /* && -d "$pack" && -r "$pack/pack.json" ]] || die "'$pack' must be an absolute pack directory readable by $(id -un)"
  pack="$(cd "$pack" && pwd -P)"
  [[ "$pack" != *[:,]* ]] || die "'$pack' must not contain ':' or ','"
  [[ "$sha" =~ ^[0-9a-f]{64}$ ]] || die "the second argument is the pack's sha256"
  local args=(/in/pack --pack-sha256 "$sha" --expect-database keyif)
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --yes) yes=1; args+=(--yes) ;;
      --update-review) args+=(--update-review) ;;
      *) die "unsupported argument '$1'" ;;
    esac
    shift
  done

  # ---- the checkout and the image it was built into ----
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
  echo "library-load: image=$image id=$image_id revision=$revision" >&2

  local env_file=infra/.env.production
  [[ -f "$env_file" ]] || die "missing $env_file"
  # compose interpolation silently truncates a value at '$' and lets variables exported in this shell beat the env file:
  # refuse the first, drop the second.
  # Also `export KEY=` and indented lines, which compose's dotenv parser accepts (security review F6).
  if grep -qE '^[[:space:]]*(export[[:space:]]+)?(DATABASE_URL|S3_[A-Z_]+)[[:space:]]*=.*[$]' "$env_file"; then
    die "$env_file has a '\$' in a value the loader reads; compose interpolation would truncate it"
  fi
  unset DATABASE_URL S3_ENDPOINT S3_REGION S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY S3_FORCE_PATH_STYLE COMPOSE_PROFILES
  local compose=(docker compose -f infra/docker-compose.prod.yml -f infra/docker-compose.tunnel.yml --env-file "$env_file")

  if [[ "$yes" -eq 1 ]]; then
    # A write must come from the image that is serving: refuse only on a definite mismatch (api down is not one).
    local api serving ps_out
    ps_out="$("${compose[@]}" ps -q api)" || die "docker compose ps failed; cannot tell which image is serving"
    api="$(printf '%s\n' "$ps_out" | head -n 1)"
    if [[ -n "$api" ]]; then
      serving="$(docker inspect --format '{{.Image}}' "$api")" || die "cannot inspect the api container"
      [[ "$serving" == "$image_id" ]] || die "the running api uses another image ($serving) than $image_id: finish the deploy first"
    fi
    # Live changes only go through main (AGENTS.md): the checkout must be contained in origin/main.
    git rev-parse --verify --quiet origin/main >/dev/null || die "origin/main is unknown here (git fetch origin)"
    git merge-base --is-ancestor HEAD origin/main || die "HEAD is not contained in origin/main: live writes use a commit of main"
    echo "library-load: LIVE WRITE requested; the loader re-checks the database, the bucket and every sha256" >&2
  fi

  # The bucket is said by name in the plan; it is a name, not a secret.
  local bucket
  bucket="$(sed -nE 's/^S3_BUCKET=["'"'"']?([a-z0-9.-]+)["'"'"']?[[:space:]]*$/\1/p' "$env_file" | tail -n 1)"
  [[ -n "$bucket" ]] || die "S3_BUCKET not found in $env_file"
  args+=(--expect-bucket "$bucket")

  local uid gid
  uid="$(id -u)"
  gid="$(id -g)"
  exec "${compose[@]}" --profile ops run --rm --no-deps -T --user "$uid:$gid" \
    -v "$pack:/in/pack:ro" library-load "${args[@]}"
}

main "$@"

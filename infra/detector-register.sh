#!/usr/bin/env bash
# Register the on-device detector model on the live server (M9-1a §5, docs/ops/deploy-ai-server.md section 5): runs the register
# CLI (`node /app/api/dist/scripts/detector-register.js`) as a one-off container of the image infra/deploy.sh built, from the
# deployment checkout on the ai-server:
#
#   infra/detector-register.sh /abs/path/model.aar /abs/path/model.json [--activate]         # dry run: prints the plan only
#   infra/detector-register.sh /abs/path/model.aar /abs/path/model.json [--activate] --yes   # uploads, registers (and activates)
#   infra/detector-register.sh --deactivate <version> [--yes]                                 # the download answers DETECTOR_NONE
#   infra/detector-register.sh --activate-version <version> [--yes]                           # rollback by version (M9-1g)
#
# Rollback to an earlier model: `--activate-version <version>` (the stored object is checked against its row; nothing is uploaded and
# no archive is needed), or run it again with that model's archive and sidecar and --activate (nothing is uploaded either).
#
# Like infra/catalog-import.sh it derives IMAGE_TAG from the checkout, refuses a dirty tree, a missing image or an image built
# from another commit, and runs as the operator's uid with a read-only root filesystem. The archive and the sidecar are
# mounted read-only, one file each. The container gets only the settings the CLI reads (the `detector-register` service of
# infra/docker-compose.prod.yml, profile ops): the database, the private bucket and its own token, plus S3_BUCKET and
# S3_ACCESS_KEY_ID so the CLI can refuse the asset bucket and the asset token. The CLI always runs with
# `--expect-database keyif`. A write (--yes) needs the owner's go and a commit contained in origin/main.
set -euo pipefail

IMAGE_REPO=renoda/api

die() {
  echo "detector-register: $*" >&2
  exit 1
}

usage() {
  sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//' >&2
  exit 2
}

# resolve_file PATH: an existing, readable regular file, absolute, without ':' or ',' (docker -v syntax).
resolve_file() {
  local path="$1" dir
  [[ "$path" == /* && -f "$path" && -r "$path" ]] || die "'$path' must be an existing absolute file readable by $(id -un)"
  dir="$(cd "$(dirname "$path")" && pwd -P)"
  path="$dir/$(basename "$path")"
  [[ "$path" != *[:,]* ]] || die "'$path' must not contain ':' or ','"
  printf '%s\n' "$path"
}

main() {
  [[ $# -gt 0 && "$1" != -h && "$1" != --help ]] || usage

  # ---- argument allowlist ----
  local positional=() activate=0 yes=0 deactivate="" activate_version=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --activate) activate=1; shift ;;
      --yes) yes=1; shift ;;
      --deactivate)
        [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || die "--deactivate needs a version"
        deactivate="$2"; shift 2 ;;
      --activate-version)
        [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || die "--activate-version needs a version"
        activate_version="$2"; shift 2 ;;
      --expect-database) die "--expect-database is fixed to 'keyif' by this script" ;;
      -*) die "unsupported argument '$1'" ;;
      *) positional+=("$1"); shift ;;
    esac
  done
  local args=() mount=()
  if [[ -n "$deactivate" && -n "$activate_version" ]]; then
    die "--deactivate and --activate-version exclude each other"
  elif [[ -n "$activate_version" ]]; then
    [[ ${#positional[@]} -eq 0 && "$activate" -eq 0 ]] || die "--activate-version takes no archive, sidecar or --activate"
    [[ "$activate_version" =~ ^[a-z0-9][a-z0-9.-]{0,63}$ ]] || die "the version must match ^[a-z0-9][a-z0-9.-]{0,63}$"
    args=(--activate-version "$activate_version")
  elif [[ -n "$deactivate" ]]; then
    [[ ${#positional[@]} -eq 0 && "$activate" -eq 0 ]] || die "--deactivate takes no archive, sidecar or --activate"
    [[ "$deactivate" =~ ^[a-z0-9][a-z0-9.-]{0,63}$ ]] || die "the version must match ^[a-z0-9][a-z0-9.-]{0,63}$"
    args=(--deactivate "$deactivate")
  else
    [[ ${#positional[@]} -eq 2 ]] || die "expected <archive.aar> <model.json> (absolute paths)"
    local archive sidecar
    archive="$(resolve_file "${positional[0]}")"
    sidecar="$(resolve_file "${positional[1]}")"
    [[ "$archive" == *.aar ]] || die "the archive must be an Apple Archive (.aar)"
    [[ "$sidecar" == *.json ]] || die "the sidecar must be a .json file"
    mount=(-v "$archive:/in/model.aar:ro" -v "$sidecar:/in/model.json:ro")
    args=(/in/model.aar /in/model.json)
    [[ "$activate" -eq 0 ]] || args+=(--activate)
  fi
  args+=(--expect-database keyif)
  [[ "$yes" -eq 0 ]] || args+=(--yes)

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
  echo "detector-register: image=$image id=$image_id revision=$revision" >&2

  local env_file=infra/.env.production
  [[ -f "$env_file" ]] || die "missing $env_file"
  # compose interpolation silently truncates a value at '$' and lets variables exported in this shell beat the env file:
  # refuse the first, drop the second.
  # Also `export KEY=` and indented lines, which compose's dotenv parser accepts (security review F6).
  if grep -qE '^[[:space:]]*(export[[:space:]]+)?(DATABASE_URL|S3_[A-Z_]+)[[:space:]]*=.*[$]' "$env_file"; then
    die "$env_file has a '\$' in a value the register CLI reads; compose interpolation would truncate it"
  fi
  unset DATABASE_URL S3_ENDPOINT S3_REGION S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY S3_FORCE_PATH_STYLE \
    S3_PRIVATE_BUCKET S3_PRIVATE_ACCESS_KEY_ID S3_PRIVATE_SECRET_ACCESS_KEY COMPOSE_PROFILES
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
    echo "detector-register: LIVE WRITE requested; the CLI re-checks the database name, the archive digest and the bucket rules" >&2
  fi

  local uid gid
  uid="$(id -u)"
  gid="$(id -g)"
  exec "${compose[@]}" --profile ops run --rm --no-deps -T --user "$uid:$gid" \
    ${mount[@]+"${mount[@]}"} detector-register "${args[@]}"
}

main "$@"

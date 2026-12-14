#!/usr/bin/env bash
# Build and (re)start the demo stack on the ai-server (docs/ops/deploy-ai-server.md).
#
#   infra/deploy.sh v0.2.0     # a tag (preferred), a branch such as origin/main, or a commit
#
# Run it from the deployment checkout as a member of the docker group. It refuses to run on a
# checkout with local edits, builds the images for the chosen commit (api, web, postgres, blender and sculpt), applies migrations (the
# migrate service), restarts the stack and waits until the API reports healthy.
set -euo pipefail

main() {
  local ref="${1:-}"
  if [[ -z "$ref" ]]; then
    echo "usage: infra/deploy.sh <tag|branch|commit>" >&2
    exit 2
  fi

  cd "$(dirname "${BASH_SOURCE[0]}")/.."
  local env_file=infra/.env.production
  if [[ ! -f "$env_file" ]]; then
    echo "missing $env_file: copy infra/.env.production.example and fill it in" >&2
    exit 1
  fi
  # M9-3b: the API refuses to start in production without this key; check before migrating and replacing the running API.
  if ! grep -Eq '^CONSENT_EVIDENCE_HMAC_KEY=[^<[:space:]]{32,}$' "$env_file"; then
    echo "$env_file: CONSENT_EVIDENCE_HMAC_KEY is missing or shorter than 32 characters (openssl rand -base64 48)" >&2
    exit 1
  fi
  # OC-17 B2 (P0 merge review): the worker and the sculpt sidecar refuse to start without this secret (32 to 256 characters);
  # check it here, like the key above, before migrating and replacing the running stack. The example's placeholder
  # (`<openssl rand -hex 32>`) is refused too.
  if ! grep -Eq '^SCULPT_RUNNER_TOKEN=[^<[:space:]]{32,256}$' "$env_file"; then
    echo "$env_file: SCULPT_RUNNER_TOKEN is missing, still the example placeholder, or not 32 to 256 characters (openssl rand -hex 32)" >&2
    exit 1
  fi
  if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
    echo "the checkout has local changes; commit or discard them before deploying" >&2
    exit 1
  fi

  git fetch --tags --prune origin
  git checkout --quiet --detach "$ref"
  IMAGE_TAG="$(git rev-parse --short=12 HEAD)"
  export IMAGE_TAG

  local compose=(docker compose -f infra/docker-compose.prod.yml -f infra/docker-compose.tunnel.yml --env-file "$env_file")
  echo "building $ref ($IMAGE_TAG)"
  "${compose[@]}" build
  "${compose[@]}" up -d --remove-orphans

  local api status=""
  api="$("${compose[@]}" ps -q api)"
  for _ in $(seq 1 36); do
    status="$(docker inspect -f '{{.State.Health.Status}}' "$api" 2>/dev/null || true)"
    [[ "$status" == healthy ]] && break
    sleep 5
  done
  if [[ "$status" != healthy ]]; then
    echo "the API did not become healthy (status: ${status:-unknown}); recent logs:" >&2
    "${compose[@]}" logs --tail 60 migrate api >&2
    exit 1
  fi

  # Keep the three newest builds of each image for a quick rollback; drop the rest.
  local repo
  for repo in renoda/api renoda/web renoda/blender renoda/sculpt; do
    docker image ls "$repo" --format '{{.Tag}}' | grep -vx local | tail -n +4 \
      | xargs -r -I{} docker image rm "$repo:{}" >/dev/null 2>&1 || true
  done
  docker image prune -f >/dev/null

  echo "deployed $ref ($IMAGE_TAG)"
}

# Wrapped in a function so bash has read the whole script before `git checkout` replaces it.
main "$@"
exit

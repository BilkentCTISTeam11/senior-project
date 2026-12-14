#!/usr/bin/env bash
# OC-17 part B2 integration check of the `sculpt` sidecar, opt-in, on a machine with Docker. Nothing touches a database,
# storage or the network beyond the image build (the Debian base and its python3 package).
#
#   infra/docker/sculpt-it.sh                 # build oc17-b2-sculpt:it, run the check, remove the container and directory
#   OC17_IT_SKIP_BUILD=1 infra/docker/sculpt-it.sh
#
# 1. builds the sculpt image for linux/amd64 (OC17_IT_IMAGE, default oc17-b2-sculpt:it; the image is left for the caller);
# 2. makes the socket directory on the host as production's `sculpt-socket` volume is (owner uid 10003, this user's group
#    standing in for the worker's, 0750), under OC17_IT_DIR_PARENT (default /tmp; a Unix socket path must stay short);
# 3. starts the `sculpt` service of infra/docker-compose.prod.yml with its hardening (compose project OC17_IT_PROJECT,
#    default oc17-b2, so the container is oc17-b2-sculpt-1) and sculpt-it.compose.yml's test token, canary and directory;
# 4. runs apps/worker/test/sculpt-runner.docker-check.ts from the host through the worker's own adapter;
# 5. starts the service again on production's own `sculpt-socket` volume (no host directory) and connects from throw-away
#    containers as the worker's uid:gid (10001:10001: hello answered) and as the step uid (10031: refused);
# 6. removes the containers, the volume and the directory, also on failure.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
project="${OC17_IT_PROJECT:-oc17-b2}"
image="${OC17_IT_IMAGE:-oc17-b2-sculpt:it}"
export OC17_IT_IMAGE="$image"
token=oc17-it-only-token-0123456789abcdefghijklmnopqrstuvwxyz
canary=oc17-it-canary-5b1e0f-must-never-be-seen
scratch="$(mktemp -d)"
sockdir="$(mktemp -d "${OC17_IT_DIR_PARENT:-/tmp}/oc17s.XXXXXX")"
export OC17_IT_SOCKET_DIR="$sockdir"
# The production file interpolates these; none of the services that use them but `sculpt` is started.
printf 'DOMAIN=it.invalid\nPOSTGRES_PASSWORD=unused\nBLENDER_RUNNER_TOKEN=unused-by-this-check-0123456789abcdefghij\nSCULPT_RUNNER_TOKEN=%s\n' "$token" > "$scratch/env"
: > "$scratch/empty.env"
export ENV_FILE="$scratch/empty.env" BACKUP_ENV_FILE="$scratch/empty.env" EVIDENCE_ENV_FILE="$scratch/empty.env"
compose=(docker compose -p "$project" --project-directory infra -f infra/docker-compose.prod.yml
  -f infra/docker/sculpt-it.compose.yml --env-file "$scratch/env")

cleanup() {
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  # The directory belongs to uid 10003 now; hand it back before removing it.
  docker run --rm --name "$project-chown-back" --network none --user 0 -v "$sockdir:/s" "$image" chown -R "$(id -u):$(id -g)" /s >/dev/null 2>&1 || true
  rm -rf "$sockdir" "$scratch"
}
trap cleanup EXIT

if [[ "${OC17_IT_SKIP_BUILD:-}" != 1 ]]; then
  echo "== build $image (linux/amd64)"
  docker build --platform linux/amd64 -t "$image" -f infra/docker/sculpt.Dockerfile infra
fi

echo "== socket directory $sockdir (uid 10003, gid $(id -g), 0750)"
docker run --rm --name "$project-chown" --network none --user 0 -v "$sockdir:/s" "$image" sh -c "chown 10003:$(id -g) /s && chmod 0750 /s"

echo "== start the sculpt service"
"${compose[@]}" up -d sculpt
container="$("${compose[@]}" ps -q sculpt)"
for _ in $(seq 1 60); do
  [[ -S "$sockdir/sculpt.sock" ]] && break
  sleep 0.5
done
[[ -S "$sockdir/sculpt.sock" ]] || { docker logs "$container"; echo "the sidecar did not listen" >&2; exit 1; }

echo "== the check"
SCULPT_CHECK_SOCKET="$sockdir/sculpt.sock" SCULPT_CHECK_TOKEN="$token" SCULPT_CHECK_CANARY="$canary" SCULPT_CHECK_CONTAINER="$container" \
  bash -c 'cd apps/worker && exec ./node_modules/.bin/vitest run --config vitest.sculpt-runner.config.ts'
echo "== the sidecar's log"
docker logs "$container" 2>&1 | tail -n 20
"${compose[@]}" down --volumes --remove-orphans >/dev/null

# 6. Production's own socket volume (no host directory): the worker's uid:gid (10001:10001, as in the api image) gets the
#    hello answer; the step uid (10031) cannot reach the socket. Both clients are throw-away containers of the same image.
echo "== production's socket volume"
printf 'services:\n  sculpt:\n    image: %s\n    pull_policy: never\n' "$image" > "$scratch/image.yml"
prod=(docker compose -p "$project" --project-directory infra -f infra/docker-compose.prod.yml -f "$scratch/image.yml" --env-file "$scratch/env")
"${prod[@]}" up -d --no-build --no-deps sculpt
for _ in $(seq 1 60); do
  docker logs "$("${prod[@]}" ps -q sculpt)" 2>&1 | grep -q listening && break
  sleep 0.5
done
hello='import os, socket, struct, sys
st = os.stat("/run/keyif-sculpt"); print("dir", st.st_uid, st.st_gid, oct(st.st_mode & 0o7777))
t = sys.argv[1].encode(); s = socket.socket(socket.AF_UNIX)
try:
    s.connect("/run/keyif-sculpt/sculpt.sock")
except OSError as e:
    print("refused", type(e).__name__); sys.exit(0)
s.sendall(struct.pack(">cI", b"H", len(t)) + t); print("answer", s.recv(1))'
for who in 10001:10001 10031:10031; do
  echo "-- as $who: $(docker run --rm --name "$project-client" --network none --read-only --user "$who" -v "${project}_sculpt-socket:/run/keyif-sculpt" "$image" python3 -I -c "$hello" "$token" | tr '\n' ' ')"
done
"${prod[@]}" down --volumes --remove-orphans >/dev/null

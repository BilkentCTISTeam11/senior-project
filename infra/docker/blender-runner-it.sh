#!/usr/bin/env bash
# OC-02 integration check of the Blender runner, opt-in, on a machine with Docker. Nothing touches a database, storage
# or the network beyond the image build.
#
#   infra/docker/blender-runner-it.sh            # build oc02-blender:it, run the check, remove the containers and volume
#   OC02_IT_SKIP_BUILD=1 infra/docker/blender-runner-it.sh
#
# 1. builds the Blender image for linux/amd64 (OC02_IT_IMAGE, default oc02-blender:it; the image is left for the caller);
# 2. starts the `blender` service of infra/docker-compose.prod.yml with its hardening (project oc02-it);
# 3. inside the runner container, while it waits: PID 1 is the runner, only a loopback interface, empty capability sets,
#    no_new_privs, a read-only root, the runner's environ closed to its own uid;
# 4. runs the worker's socket client (apps/worker/src/blender-runner/runner-link.ts) with plain Node in a container on the same
#    socket volume: infra/docker/blender-runner-it.mjs (conversions, analysis, repair v1 and v2, render, cancel, a detached
#    process, the memory limit); meanwhile the container's healthcheck must say connected.
# On an arm64 Mac the x64 image runs under emulation: times are emulated times.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
project=oc02-it
image="${OC02_IT_IMAGE:-oc02-blender:it}"
export OC02_IT_IMAGE="$image"
scratch="$(mktemp -d)"
# The production file interpolates these; none of the services that use them is started.
printf 'DOMAIN=it.invalid\nPOSTGRES_PASSWORD=unused\n' > "$scratch/env"
: > "$scratch/empty.env"
export ENV_FILE="$scratch/empty.env" BACKUP_ENV_FILE="$scratch/empty.env" EVIDENCE_ENV_FILE="$scratch/empty.env"
compose=(docker compose -p "$project" --project-directory infra -f infra/docker-compose.prod.yml
  -f infra/docker/blender-runner-it.compose.yml --env-file "$scratch/env")

cleanup() {
  "${compose[@]}" --profile it down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$scratch"
}
trap cleanup EXIT

t() { local s=$SECONDS; "$@"; echo "  ($((SECONDS - s)) s)"; }

if [[ "${OC02_IT_SKIP_BUILD:-}" != 1 ]]; then
  echo "== build $image (linux/amd64)"
  t docker build --platform linux/amd64 -t "$image" -f infra/docker/blender.Dockerfile infra/docker
fi

echo "== start the blender service"
t "${compose[@]}" up -d blender
container="$("${compose[@]}" ps -q blender)"

echo "== wait until the runner has started (its state file says waiting)"
for _ in $(seq 1 120); do
  docker exec "$container" test -f /tmp/keyif-runner.state 2>/dev/null && break
  sleep 1
done

echo "== hardening inside the runner container"
check='
import os, sys
fail = []
def status(pid):
    return dict(l.split(":\t", 1) for l in open("/proc/%s/status" % pid).read().splitlines() if ":\t" in l)
# A new network namespace also holds the kernel'"'"'s tunnel devices (gre0, sit0, ...), always down: what counts is that
# only loopback is up, has an address or a route.
ifaces = sorted(l.split(":")[0].strip() for l in open("/proc/net/dev").read().splitlines()[2:])
up = [i for i in ifaces if int(open("/sys/class/net/%s/flags" % i).read(), 16) & 1]
routes = open("/proc/net/route").read().splitlines()[1:]
v6 = sorted({l.split()[-1] for l in open("/proc/net/if_inet6").read().splitlines()})
print("interfaces", ifaces, "up", up, "ipv4 routes", len(routes), "ipv6 on", v6)
up == ["lo"] and not routes and v6 in ([], ["lo"]) or fail.append("interfaces")
s = status("self")
caps = {k: s[k].strip() for k in ("CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb")}
print("capabilities", caps); all(int(v, 16) == 0 for v in caps.values()) or fail.append("capabilities")
print("NoNewPrivs", s["NoNewPrivs"].strip()); s["NoNewPrivs"].strip() == "1" or fail.append("no_new_privs")
print("uid", os.getuid()); os.getuid() == 10002 or fail.append("uid")
for path in ("/probe", "/opt/keyif/probe", "/opt/keyif/blender-runner.py"):
    try:
        open(path, "a").close(); fail.append("writable " + path)
    except OSError as e:
        print("read-only", path, e.strerror)
cmd = open("/proc/1/cmdline", "rb").read().split(b"\0")
print("pid 1", cmd[:3]); b"/opt/keyif/blender-runner.py" in cmd or fail.append("pid 1 is not the runner")
try:
    open("/proc/1/environ", "rb").read(); fail.append("/proc/1/environ readable")
except OSError as e:
    print("/proc/1/environ", e.strerror)
mounts = [l.split() for l in open("/proc/mounts")]
root = [m for m in mounts if m[1] == "/"][0]
print("root mount", root[3].split(",")[0]); root[3].split(",")[0] == "ro" or fail.append("root not read-only")
if fail:
    print("FAILED:", fail); sys.exit(1)
print("hardening ok")
'
t docker exec "$container" /usr/local/bin/blender-python -I -c "$check"

echo "== jobs through the socket (plain Node client in a container)"
"${compose[@]}" --profile it run --rm -T it-node &
client=$!
healthy=no
for _ in $(seq 1 120); do
  if docker exec "$container" /usr/local/bin/blender-python -I /opt/keyif/blender-runner.py --health --work-root /tmp >/dev/null 2>&1; then
    healthy=yes; break
  fi
  sleep 1
done
echo "  healthcheck while the client is connected: $healthy"
status=0
wait "$client" || status=$?
echo "== runner log (tail)"
docker logs --tail 30 "$container" 2>&1 | sed 's/^/  /'
[[ "$healthy" == yes ]] || status=1
echo "== result: $([[ $status == 0 ]] && echo PASS || echo FAIL)"
exit "$status"

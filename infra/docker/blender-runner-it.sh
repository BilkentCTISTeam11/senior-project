#!/usr/bin/env bash
# OC-02 integration check of the Blender runner, opt-in, on a machine with Docker. Nothing touches a database, storage
# or the network beyond the image build.
#
#   infra/docker/blender-runner-it.sh            # build oc02-blender:it, run the check, remove the containers and volume
#   OC02_IT_SKIP_BUILD=1 infra/docker/blender-runner-it.sh
#
# 1. builds the Blender image for linux/amd64 (OC02_IT_IMAGE, default oc02-blender:it; the image is left for the caller);
# 2. starts the `blender` service of infra/docker-compose.prod.yml with its hardening (compose project OC02_IT_PROJECT,
#    default oc02-it) and a fixed test token;
# 3. inside the runner container, while it waits: PID 1 is the runner, only a loopback interface, empty capability sets,
#    no_new_privs, a read-only root, the runner's environ and memory closed to its own uid;
# 4. in a second container of the same image and flags: whether a restart of the container clears System V IPC objects,
#    /dev/shm and /dev/mqueue (what the runner relies on when it exits because it could not reclaim them);
# 5. runs the worker's socket client (apps/worker/src/blender-runner/runner-link.ts) with plain Node in a container on the same
#    socket volume: infra/docker/blender-runner-it.mjs (conversions, analysis, repair v1 and v2, render, cancel, a detached
#    process, a job that leaves kernel objects and a forged state directory behind, a hostile reconnect after a cancel,
#    the memory limit); meanwhile the runner's state file must say connected;
# 6. afterwards, from outside any job: no System V object, nothing in /dev/shm and /dev/mqueue, only the state file in /tmp.
# On an arm64 Mac the x64 image runs under emulation: times are emulated times.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
project="${OC02_IT_PROJECT:-oc02-it}"
image="${OC02_IT_IMAGE:-oc02-blender:it}"
export OC02_IT_IMAGE="$image"
scratch="$(mktemp -d)"
# The production file interpolates these; none of the services that use them is started.
# BLENDER_RUNNER_TOKEN: the fixed test value of blender-runner-it.compose.yml (never a real secret).
printf 'DOMAIN=it.invalid\nPOSTGRES_PASSWORD=unused\nBLENDER_RUNNER_TOKEN=oc02-it-only-token-0123456789abcdefghijklmnopqrstuvwxyz\nSCULPT_RUNNER_TOKEN=unused-by-this-check-0123456789abcdefghij\n' > "$scratch/env"
: > "$scratch/empty.env"
export ENV_FILE="$scratch/empty.env" BACKUP_ENV_FILE="$scratch/empty.env" EVIDENCE_ENV_FILE="$scratch/empty.env"
compose=(docker compose -p "$project" --project-directory infra -f infra/docker-compose.prod.yml
  -f infra/docker/blender-runner-it.compose.yml --env-file "$scratch/env")

probe="$project-ipc-probe"
cleanup() {
  docker rm -f "$probe" >/dev/null 2>&1 || true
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
for name in ("environ", "mem"):
    try:
        open("/proc/1/" + name, "rb").read(1); fail.append("/proc/1/%s readable" % name)
    except OSError as e:
        print("/proc/1/" + name, e.strerror)
mounts = [l.split() for l in open("/proc/mounts")]
root = [m for m in mounts if m[1] == "/"][0]
print("root mount", root[3].split(",")[0]); root[3].split(",")[0] == "ro" or fail.append("root not read-only")
if fail:
    print("FAILED:", fail); sys.exit(1)
print("hardening ok")
'
t docker exec "$container" /usr/local/bin/blender-python -I -c "$check"

echo "== does a restart of the container clear kernel objects (same image, same isolation flags, not the runner)"
ipc_make='
import ctypes, os
libc = ctypes.CDLL(None, use_errno=True)
libc.shmat.restype = ctypes.c_void_p
sid = libc.shmget(0x0c0ffee, ctypes.c_size_t(8 << 20), 0o1600)
ctypes.memset(libc.shmat(sid, None, 0), 1, 8 << 20)
print("made shm", sid, "sem", libc.semget(0x5e3, 1, 0o1600), "msg", libc.msgget(0x3e55, 0o1600))
open("/dev/shm/left", "w").write("x")
os.close(os.open("/dev/mqueue/left", os.O_CREAT | os.O_RDWR, 0o600))
'
ipc_list='
import json, os
rows = lambda name: len(open("/proc/sysvipc/" + name).read().splitlines()) - 1
print(json.dumps({"shm": rows("shm"), "sem": rows("sem"), "msg": rows("msg"),
                  "/dev/shm": sorted(os.listdir("/dev/shm")), "/dev/mqueue": sorted(os.listdir("/dev/mqueue"))}))
'
docker run -d --name "$probe" --platform linux/amd64 --pull never --user 10002:10002 --network none --read-only \
  --cap-drop ALL --security-opt no-new-privileges:true --ipc private --shm-size 256m \
  --tmpfs /tmp:size=64m,mode=1777,noexec,nosuid,nodev "$image" \
  /usr/local/bin/blender-python -I -c 'import time; time.sleep(900)' >/dev/null
docker exec "$probe" /usr/local/bin/blender-python -I -c "$ipc_make"
before="$(docker exec "$probe" /usr/local/bin/blender-python -I -c "$ipc_list")"
docker restart -t 1 "$probe" >/dev/null
after="$(docker exec "$probe" /usr/local/bin/blender-python -I -c "$ipc_list")"
docker rm -f "$probe" >/dev/null
echo "  before the restart: $before"
echo "  after the restart:  $after"
restart_clears=no
[[ "$before" == '{"shm": 1, "sem": 1, "msg": 1, "/dev/shm": ["left"], "/dev/mqueue": ["left"]}' \
  && "$after" == '{"shm": 0, "sem": 0, "msg": 0, "/dev/shm": [], "/dev/mqueue": []}' ]] && restart_clears=yes
echo "  a restart clears them: $restart_clears"

echo "== jobs through the socket (plain Node client in a container)"
"${compose[@]}" --profile it run --rm -T it-node &
client=$!
# The state file, read the way an operator would with no job of unknown origin running (the first job is our own):
# a process started with `docker exec` carries the container's environment, token included.
healthy=no
for _ in $(seq 1 120); do
  if docker exec "$container" /usr/local/bin/blender-python -I /opt/keyif/blender-runner.py --health --work-root /tmp >/dev/null 2>&1; then
    healthy=yes; break
  fi
  sleep 1
done
echo "  state file while the client is connected: $healthy"
status=0
wait "$client" || status=$?

echo "== what is left in the runner container after the jobs"
left='
import json, os, sys
rows = lambda name: open("/proc/sysvipc/" + name).read().splitlines()[1:]
seen = {"shm": rows("shm"), "sem": rows("sem"), "msg": rows("msg"), "/dev/shm": sorted(os.listdir("/dev/shm")),
        "/dev/mqueue": sorted(os.listdir("/dev/mqueue")), "/tmp": sorted(os.listdir("/tmp")),
        "state is a regular file": os.path.isfile("/tmp/keyif-runner.state") and not os.path.islink("/tmp/keyif-runner.state")}
print(json.dumps(seen))
clean = {"shm": [], "sem": [], "msg": [], "/dev/shm": [], "/dev/mqueue": [], "/tmp": ["keyif-runner.state"],
         "state is a regular file": True}
sys.exit(0 if seen == clean else 1)
'
clean=yes
docker exec "$container" /usr/local/bin/blender-python -I -c "$left" | sed 's/^/  /' || clean=no
echo "  clean: $clean"
restarts="$(docker inspect -f '{{.RestartCount}}' "$container")"
echo "  restarts of the runner container during the run: $restarts"

echo "== runner log (tail)"
docker logs --tail 30 "$container" 2>&1 | sed 's/^/  /'
[[ "$healthy" == yes && "$restart_clears" == yes && "$clean" == yes ]] || status=1
echo "== result: $([[ $status == 0 ]] && echo PASS || echo FAIL)"
exit "$status"

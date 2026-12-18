# OC-02 — Blender on the live server

Status: revision 2 (2026-11-13), **built**; an independent review of the code found three problems, fixed the same
day (see "Code review (2026-11-13) and fixes", which overrides the older text where they differ). Not deployed: the
deploy is the owner's, through the SSH pane, after a go. Revision 1 handed jobs to the Blender container as files on
a shared volume; a security review showed that one hostile upload could then own every later job and proposed a
socket instead. Umbrella: [OC-00-plan.md](OC-00-plan.md). Branch `feature/object-capture`. Owner (2026-11-13): this
window does the work (it is also catalog-v2 item 5, ClickUp `z8tj1hpghq`, which the catalog window leaves alone);
Blender must run in Docker on the live server.

## Goal

On the live composition (`infra/docker-compose.prod.yml` + `infra/docker-compose.tunnel.yml`) the worker can run
Blender: a phone's USDZ scan and an FBX upload are converted, scans are analysed and repaired, repair previews are
rendered, USDZ derivatives are made. Blender, which parses files that vendors upload, runs with no network, no
credentials and no way to reach the Docker daemon, and **a file that takes Blender over gets nothing beyond its own
job**: not the next job's input, not the worker's secrets, not a way to stay.

## Verified code (checked by the review on 2026-11-13; line numbers drift)

| Location | Today |
| --- | --- |
| `apps/worker/src/config.ts` 28–29, 38 | `BLENDER_MODE`: `docker`, `local` or `off` (default `off`); `BLENDER_DOCKER_IMAGE`; `WORKER_TMP_DIR`. |
| `apps/worker/src/convert.ts` `blenderWorkspace` (167–212) | The only way the worker runs Blender. One job at a time **per process** (`usdz-backfill.ts` run in the worker container is a second process). Writes input and script to a fresh directory, runs `blender --background --python-exit-code 1 --python convert.py -- <in> <out> …args` (`local`: 120 s; `docker`: `docker run --rm --network none …`, 180 s), prints `KEYIF_USDZ_SOURCE` lines from stdout, then `lstat`s and reads each output (regular file, size caps, magic bytes) and removes the directory. Those reads are safe only because nothing is writing any more. |
| `convert.ts` 55–59, 104–106, 224–225; `pipeline.ts` 177–180, 476–481; `db.ts` reconciliation | With `BLENDER_MODE=off`, FBX and USDZ are refused before Blender is tried. Any other failure inside `blenderWorkspace` is wrapped as a `ConversionError`, so the asset ends `REJECTED` without a retry; a repair child that meets `BLENDER_UNAVAILABLE` becomes `SKIPPED_BLENDER_UNAVAILABLE`, which reconciliation never retries. A plain `Error` instead ends `FAILED` and is retried (BullMQ, 2 attempts). |
| `infra/docker/blender.Dockerfile` | Debian slim with Blender **4.2.3** linux-x64, user `blender` (uid 10001), `/work`. No entrypoint: `docker` mode passes `blender …` as the command. |
| `infra/docker/api.Dockerfile` | The image of the API, the worker and the importer; user `app` (uid 10001). No Docker CLI, no Blender. |
| `infra/docker-compose.prod.yml` 102–118 | `worker`: `BLENDER_MODE: docker`, `BLENDER_DOCKER_IMAGE`, `/var/run/docker.sock`, the named volume `worker-tmp` at `/work`. Valkey has no password; the worker's environment holds every secret of the deployment. No log rotation on any service. |
| `infra/docker-compose.tunnel.yml` 40–48 | The live override: `BLENDER_MODE: 'off'`, volumes replaced by `worker-tmp:/work`. Images are built locally (`renoda/api`, `renoda/web`, `pull_policy: build`). `infra/deploy.sh` waits for the API's health and prunes only those two images. |
| Blender 5.2.2 (run by the review) | `blender-5.2.2-linux-x64.tar.xz` and its checksum file exist; the image builds for linux/amd64 (177 s under emulation on this Mac); all shared libraries resolve; the bundled Python is `/opt/blender/5.2/python/bin/python3.13` and runs standalone; `analyse.py` and `render.py` of this repository ran on a GLB with a read-only root, no capabilities, `HOME=/nonexistent`; the four operators the scripts use exist. Without `--factory-startup` a script planted in the user startup directory runs in the next Blender. |
| Development | The scripts and their Blender tests are run on a Mac with Blender 5.2.2 LTS. CI (self-hosted macOS) never runs Blender. |

## Design

### The boundary

| Option | What a file that takes Blender over gets | Verdict |
| --- | --- | --- |
| A. Sibling containers through the Docker socket | Nothing from Blender itself; but the worker holds the socket (root on the host), and the worker parses uploads too. A socket proxy cannot constrain what a created container mounts. | rejected |
| B. Blender inside the worker image | The worker's environment (every secret), its network (the database, an unauthenticated Valkey). | rejected |
| C1. A Blender container fed through files on a shared volume (revision 1) | Everything on the volume and, without a teardown, every later job. | rejected |
| **C2. A Blender container that connects to the worker over a Unix socket and gets one job at a time through it** | Its own job. | **chosen** |

### How a job runs (`BLENDER_MODE=runner`)

The worker **listens** on a Unix socket; the Blender container (the *runner*) **connects** to it and waits.

1. The worker binds `blender.sock` in a directory only it can write (below) at start, removing a stale one.
   It holds **one** runner connection. A connection is the runner only after its first frame, a hello carrying the
   shared secret `BLENDER_RUNNER_TOKEN`, checked out (added by the code review, below).
2. For a job the worker sends, as length-prefixed frames on that connection: a header
   `{ input: "model.usdz", outputs: ["model.glb"], args: [...], timeoutSeconds: 180, threads: 2 }`, the script, the
   input file.
3. The runner writes script and input into a fresh directory on **its own** tmpfs, runs
   `blender --background --factory-startup --threads <n> --python-exit-code 1 --python convert.py -- model.<ext>
   <first output> …args` with that directory as working directory and the environment `PATH`, `HOME=/nonexistent`,
   `TMPDIR`; it enforces the timeout itself, counted from Blender's start.
4. When Blender has exited (or was killed), the runner **kills every other process in the container**, reaps them,
   and only then reads the outputs: each opened without following links and without blocking, checked on the open
   handle (regular file, one link, within the size cap), read up to the cap. It sends back a header
   `{ exitCode, signal, timedOut, lines: [...], stderrTail, outputs: [{ name, size }] }` (`lines` are the
   `KEYIF_`-prefixed lines of stdout, at most 64 of at most 1 kB each) and the output bytes, then deletes the
   directory and empties its tmpfs.
5. The worker checks the outputs exactly as today (names, size caps, magic bytes), now on bytes it received: there
   is no shared file for anyone to swap.
6. **Cancel, and a dead worker, are the same thing:** the worker closes the connection; the runner kills the job,
   tears down as in 4, and reconnects. **A dead runner** is a closed connection too: the job fails at once.
7. Liveness is the connection. No heartbeat file, no clock comparison.

**What the runner accepts.** A header of at most 64 kB with exactly those fields; `input` and each of `outputs`
from fixed lists of plain file names (those `blenderWorkspace` allows); at most 8 `args`, each at most 131 071
bytes (Linux refuses a longer single argument; the other modes have the same limit today); `timeoutSeconds`
1–600; `threads` 1–16; a script of at most 1 MB; an input of at most 60 MiB (today's cap). Anything else closes the
connection.

**Who is who.** The worker is uid 10001; the runner and Blender are **uid 10002**. The socket lives in a small
tmpfs volume that only these two services mount, owned by 10001 with mode 0755; the socket file is made 0666 after
binding. So the runner side can connect but cannot remove or replace the socket, and nothing else is shared.

**Why a hijacked Blender stays inside its job:**
- it cannot outlive it: the runner is PID 1 of its container and, after every job, kills everything else
  (`kill(-1, SIGKILL)`), which also takes processes that left the process group;
- it cannot rewrite the runner: at start the runner marks itself non-dumpable (`prctl(PR_SET_DUMPABLE, 0)`), which
  closes `/proc/1/mem` and `/proc/1/environ` to its own uid; the runner's code is root-owned and read-only;
- it cannot pose as the runner: a connection is the runner only after it presented `BLENDER_RUNNER_TOKEN`, which
  Blender never sees (code review, below; "the worker keeps one connection and refuses a second" was not enough);
- it cannot reach files of another job: each job directory exists only during its job;
- it has no network, no secrets, a read-only root, no capabilities.
What it can do: spoil its own job's outputs (they are validated as any upload), use CPU and memory up to the
container's limits, and stop the container (the job fails and is retried).

**Safety of the runner program itself.** `kill(-1, …)` is only ever called when the process is PID 1 on Linux; in
any other situation (a developer's machine, a unit test) the runner kills only the process group it started. A
unit test asserts that the guard holds when the PID is not 1.

**Failures.** Blender's own verdict (non-zero exit, timeout, missing or malformed output) is a `ConversionError`,
as in the other modes. Everything about the plumbing — no runner connected within 30 s, the connection lost
mid-job, a frame the worker cannot read — is a new `BlenderInfrastructureError`, which is **not** a
`ConversionError`: `processAsset` then ends `FAILED` and BullMQ retries; a repair takes its existing
infrastructure path and is retried by reconciliation. `BLENDER_UNAVAILABLE` remains what `off` means.

**One submitter.** The worker process owns the socket. A second process in the worker container (the USDZ
backfill) cannot bind it and fails with a clear message in `runner` mode; say so in its usage text.

### The runner program and the image

- `infra/docker/blender-runner.py`: one file, standard library only, written for Python 3.9 or later, run by the
  Python inside Blender with `-I`. Root-owned in the image.
- `infra/docker/blender.Dockerfile`: Blender **5.2.2**, the tarball checked against the published SHA-256, the base
  image pinned by digest, a stable symlink to the bundled Python, a second user (uid 10002) for the runner. No
  `ENTRYPOINT` (the `docker` mode passes its own command); the compose service sets the runner as its command.
- The existing modes are untouched. `docker` mode stays in the code for a host with Docker; no composition in the
  repository uses it afterwards.

### Compose

`blender` service in `docker-compose.prod.yml`:
`build` (context `./docker`, the Dockerfile above), `platform: linux/amd64`, image
`ghcr.io/…/blender:${IMAGE_TAG:-latest}`; `user: "10002:10002"`; `network_mode: none`; `read_only: true`;
`tmpfs: /tmp` with a size (start at 1 GB: job files live there) and `noexec,nosuid,nodev`; `cap_drop: [ALL]`;
`security_opt: [no-new-privileges:true]` (Docker's default seccomp and AppArmor stay); `ipc: private`;
`pids_limit: 512`; `mem_limit` and `memswap_limit` (start at 4 GB) and `cpus` (start at 2), to be measured on the
server; `shm_size`; no `env_file`, no environment but `BLENDER_RUNNER_TOKEN`; the socket volume; `restart:
unless-stopped`; log rotation. No healthcheck (the code review removed it, below).

The socket volume: `driver_opts: { type: tmpfs, device: tmpfs, o: "size=1m,uid=10001,gid=10001,mode=0755,nodev,nosuid,noexec" }`
(a named local volume would take its ownership from whichever image mounts it first; the live `worker-tmp` is
root-owned for that reason).

`worker`: `BLENDER_MODE: runner`, the socket volume, **no Docker socket**, no `BLENDER_DOCKER_IMAGE`,
`depends_on: blender: service_started`. `docker-compose.tunnel.yml`: drop `BLENDER_MODE: 'off'` and its volume
override; build `renoda/blender:${IMAGE_TAG:-local}` locally like the others. `infra/deploy.sh`: prune the Blender
image too. `infra/docker-compose.prod.yml` also gets an env file that only the `api` service loads, for OC-05's
evidence key (`S3_EVIDENCE_*`).

### What does not change

The scripts, their arguments, the output checks, the 180 s limit, one job at a time, the error codes of Blender's
own failures, every caller of `blenderWorkspace`, and the modes `docker`, `local`, `off`.

## As built (2026-11-13)

- Worker: `apps/worker/src/blender-runner/runner-link.ts` (Node built-ins only), the `runner` branch in
  `convert.ts`, settings `BLENDER_SOCKET_PATH` and `BLENDER_THREADS`. The socket is bound when the worker starts.
  (The module is not under `src/blender/`: the lint rule there forbids sockets for the photo-model tooling.)
- Runner: `infra/docker/blender-runner.py`. Frames are one kind byte, a four-byte length and the payload; both
  sides check kind and length against the cap of the frame they expect before reading anything.
- The job header's cap is 64 kB plus room for eight full-size arguments (a repair report alone can approach
  64 kB); this bounds what the trusted worker sends. Every cap on what the worker reads is as specified.
- Compose: the `blender` service and the tmpfs socket volume as specified; the worker has no Docker socket; the
  `api` service has a 1 GB memory limit (a starting value) and an optional env file of its own for the capture
  evidence key (`infra/.env.evidence`, see `infra/.env.evidence.example`).
- Image: Blender 5.2.2, checked against the published SHA-256; builds for linux/amd64 in about 140 s under
  emulation on this Mac.

Run on this Mac, in containers, with the compose file's hardening (`infra/docker/blender-runner-it.sh`, 58 s, all
times emulated): no interface up but loopback, no capabilities, a read-only root, the runner is PID 1 and its
environment is unreadable; GLB → USDZ, USDZ → GLB, FBX → GLB, the AI-08 analysis and repair, an OC-07 v2 analysis and
repair, the six-view render (18 s), a cancel followed by a normal job, a job that leaves a detached process behind
(gone before the next job), a job above the memory limit (killed; the next job runs). The run found one real bug,
since fixed: right after a cancel the next job could pick up the connection that had just been closed.

Not verified: the live server (its architecture, real job times, the memory limits' values); Blender's `docker`
mode; anything on a kernel other than Docker Desktop's.

## Code review (2026-11-13) and fixes

An independent review ran attacks against the built code and reproduced three problems. All three are fixed; where
this section and the older text above differ, this section holds.

**1. A process left by a cancelled job could pose as the runner (blocker).** On a cancel the worker dropped the
connection and took the next connection as the runner. A child of the cancelled job, alive until the runner's
kill-all reached it (which CPU spinners delay), connected first, was handed the next vendor's job and answered with
forged bytes. *Fix:* a shared secret, `BLENDER_RUNNER_TOKEN` (32 to 256 characters, `openssl rand -hex 32`).
- Runner: takes it from its environment at start, refuses to start without it, and sends it as a hello frame (`H`),
  the first frame of every connection. Blender's environment is built from scratch and the runner is non-dumpable
  from its first statement (checked by reading the flag back), so `/proc/1/environ` and `mem` stay closed to a job.
- Worker (`runner-link.ts`): a new connection is pending. It is sent nothing and is not the runner until a hello
  with the right token arrives within 2 s (`helloTimeoutMs`); the comparison is `timingSafeEqual` over SHA-256
  digests. A wrong token, another first frame, a frame longer than 256 bytes (refused from its length), bytes after
  the hello or a missed deadline close the connection. At most 8 connections are pending; a further one is closed at
  once. Refusals are logged at most every ten seconds, never with what was sent. `config.ts` requires the token when
  `BLENDER_MODE=runner`; the message names the setting, never the value.
- A second authenticated connection replaces the held one only when no job is running on it (the runner keeps one
  connection, so the held one is stale). During a job the newcomer is closed and the runner asks again after its
  usual pause.
- Compose: the `blender` service gets this one variable through `environment:` with `${BLENDER_RUNNER_TOKEN:?…}`,
  and so does the worker, so both always carry one value. The production file is the only composition with the
  runner; the development and CI compositions have no `blender` service and need nothing.

**2. Kernel objects outlived their job (blocker).** `kill(-1)` frees no System V shared memory, semaphores or message
queues and no files in `/dev/shm` and `/dev/mqueue`. A job that left a large segment made the next, innocent job hit
the memory limit, and that job's asset was stored `REJECTED`. *Fix:* after the kill-all and before any output is
read, and again in every cleanup and at start, the runner removes every object listed in
`/proc/sysvipc/{shm,sem,msg}` (`IPC_RMID` through libc) and empties both mounts without following links. It reads
the lists again instead of trusting return values. If anything is left it logs what and exits with status 70;
`restart: unless-stopped` starts the container again, which brings a fresh IPC namespace and fresh mounts. The
worker sees a lost connection, an infrastructure error, and retries. `convert.ts` is unchanged: a job killed by its
own memory use is still rejected, as in local mode.

**3. The state file's name was exempt from the cleanup (major).** A job replaced `keyif-runner.state` with a
directory full of ballast; it survived every cleanup, the state could never be written again and nothing recycled
the container. *Fix:* no name is exempt. The cleanup removes every entry of the work root whatever its type, then
the runner writes the state afresh; if that write fails the runner exits with status 70. `--health` opens the file
without following a link, requires a regular file of at most 32 bytes and accepts only the three known states.

**Found while fixing: a Docker healthcheck would have handed the token to a job.** Docker starts a healthcheck (and
any `docker exec`) with the container's environment, token included, under the uid Blender runs as. Such a process
is dumpable from its `exec` until it says otherwise, and a job can read `/proc/<pid>/environ` in that window (shown
by running: a process started with `docker exec` had its environment read by another process of uid 10002). So the
`blender` service has **no healthcheck** any more, and nobody may `docker exec` into it while the worker is up.
Whether the runner is connected is in the worker's log: `Blender runner connected` is written only after the token
was checked. `--health` stays for the integration check and for use by hand when no job of unknown origin runs.
(A binary without read permission is non-dumpable from its `exec`, which would close the window; shown with a small
native program on this kernel. But the x64 image cannot start such a binary under Rosetta on the development Mac,
so it was not done.)

**Verified by running (2026-11-13, this Mac, emulated x64):**
- `pnpm --filter @keyif/worker test` (the new worker tests: after a cancel, connectors that get in first with no
  hello, a wrong token, half a hello or a forged reply receive no byte and the next job's result comes from the
  authenticated runner; deadline; pending cap; hello needed again after a reconnect; replacement rules), the
  runner's unit tests (41, with a fake `/proc/sysvipc` and a fake libc, temp directories for the two mounts, the
  state path as a directory, the child environment, start without a token), typecheck, eslint.
- Each new test was run against deliberately wrong code and failed: any token accepted, the first connection taken
  as the runner, no deadline, no pending cap, a held connection replaced during a job; the state file's name exempt,
  the token passed on to Blender, a start without a token, no hello, semaphores and queues not removed, return
  values trusted, mounts not emptied, `--health` following a link, a failed state write only logged.
- `infra/docker/blender-runner-it.sh`, PASS, 20 steps: a job leaves a 1 GiB System V segment, a semaphore, a queue,
  100 MiB in `/dev/shm`, an mqueue file and the state file's name and temporary name as directories with 100 MiB
  each (1 590 MiB charged to the container). The next job sees no object, both mounts empty, only the runner's own
  state file (regular, `busy`), 261 MiB charged, no token in its environment or arguments and `/proc/1` closed; a
  conversion after it succeeds. A cancelled job whose children connect in a loop (no hello, a wrong token, half a
  hello; with and without 440 CPU spinners) never gets the next job: three trials, the next job received its own
  bytes each time, and the worker refused about 357 000 connections in one trial. A restart of a container with the
  same image and isolation flags clears System V objects, `/dev/shm` and `/dev/mqueue` (private IPC namespace).
- The same integration check FAILS against the code as it was: with a runner that does not reclaim and keeps the
  exemption (the leak steps), and with a worker link that accepts any token (the reconnect steps).
- `docker compose -f infra/docker-compose.prod.yml -f infra/docker-compose.tunnel.yml config` with a throwaway env
  file parses; without `BLENDER_RUNNER_TOKEN` it stops with `set BLENDER_RUNNER_TOKEN (openssl rand -hex 32)`.

**Second look by the reviewer (2026-11-13), by running against the fixed code:**
- Finding 1 closed: the attack that had forged another job's output (children of a cancelled job connecting in a loop
  under 440 CPU spinners) ran 12 times; the honest job received its own bytes 12 times.
- Finding 2 closed: after a job that left a 700 MiB System V segment, a semaphore, a queue, 100 MiB in `/dev/shm` and
  an mqueue file, the next job saw none of it, memory was back at its baseline and two conversions succeeded; 2000
  segments were reclaimed as well.
- Finding 3 closed: a 150 MiB directory planted under the state file's name was gone for the next job.
- The token: a job under the runner's uid could not get it from `/proc/1` (environ, mem, fd, cmdline), by ptrace or
  `process_vm_readv`, from its own environment, from an inherited descriptor or from any readable file. The removed
  healthcheck was the one real channel, and the reviewer reproduced it: a process started by `docker exec` carried
  the token and a job read it from that process's `/proc/<pid>/environ`. Removing the healthcheck is right.
- One new finding, minor, fixed: `remove_tree` was recursive and worked on full paths, so a job that nested 2045
  directories in the work root made the cleanup raise `RecursionError` and the container restart (once per such
  upload; no wrong rejection, no data across jobs). It now walks the tree with one directory handle and relative
  names, without recursion and without any full path, so depth and path length no longer matter; a unit test builds a
  3000-level tree with a closed level and links that must not be followed. Runner unit tests: 42.

**Known limits:**
- Blender shares the runner's uid. A job can forge the state file while it runs (it is rewritten after every job)
  and, as before, stop the container. A separate uid for Blender would need capabilities the container
  deliberately lacks.
- The token is as safe as the two environments. `docker exec` into the `blender` container during a job of unknown
  origin exposes it (above); change the token after that. Anyone who can run `docker inspect` on the host sees it.
- A job can still connect to the worker's socket in a loop until it ends (hundreds of thousands of refused
  connections in ten seconds in the test). They get nothing, but the worker's process spends time refusing them.
  This was so before the fix too.
- The exit path of the runner (status 70 when something cannot be reclaimed) is covered by unit tests and by the
  restart check above, not by a job that really leaves something irremovable: no such job is known.
- Not verified: the live server, a kernel other than Docker Desktop's, native x86-64.

## Out of scope

- The config-free runner of the photo-model spike (`apps/worker/src/blender/runner.ts`): OC-10.
- GPU rendering; CI for the image (a follow-up: until then the image is tested by hand).
- A user-namespace remap of the Docker daemon (daemon-wide; it would disturb the live volumes).
- `S3_REVIEW_BUCKET` in production (an owner action; without it repairs run and their previews are skipped).
- Passing a report larger than one argument's limit (a known limit of every mode; today's reports are far below).

## Tests and checks

- **Runner unit tests** (`unittest`, with a fake `blender` executable; run by `pnpm --filter @keyif/worker test`
  through a small wrapper that skips with a clear message when no Python 3.9+ is on PATH): a good job and its
  frames; non-zero exit; timeout; cancel by closing the connection; each rule of "what the runner accepts"; an
  output that is a symlink, a FIFO, a directory, a hard link, larger than the cap, or growing; a flood on stdout
  and stderr; invalid UTF-8; a child that double-forks and keeps stdout open (the job still ends); two jobs in a
  row on one connection, the second seeing nothing of the first; reconnect after the worker side closes; and the
  PID-1 guard of `kill(-1)`.
- **Worker unit tests** for `runner` mode with a fake runner on a real Unix socket in a temp directory: the frames
  sent, the result checked as in the other modes, abort → the connection is closed, a second connection is
  refused, no runner within the wait → `BlenderInfrastructureError`, a lost connection mid-job likewise, hostile
  frames (oversized, wrong types, too many outputs) refused without unbounded memory. Pipeline tests: an
  infrastructure error ends an asset `FAILED` (retried), not `REJECTED`; a repair takes the infrastructure path.
  `convert.test.ts` passes unedited.
- **Integration, opt-in, in containers** (`infra/docker/blender-runner-it.sh`, on a machine with Docker): build
  the image; start the `blender` service with the compose file's hardening; run the worker's socket client in a
  Node container on the same socket volume (the client module has no dependency beyond Node, so no build of the
  API image is needed); run: FBX → GLB, USDZ → GLB, GLB → USDZ, the AI-08 analysis and repair on a fixture, one
  OC-07 v2 repair, the six-view render. Inside the runner container assert: no interface but loopback, an empty
  capability set, a read-only root. Also: a job that exceeds the memory limit fails cleanly and the next job runs;
  a job that leaves a detached process behind does not see the next job. On this Mac (arm64) the x64 image runs
  under emulation: report the times and say they are emulated.
- `docker compose -f infra/docker-compose.prod.yml -f infra/docker-compose.tunnel.yml config` parses with a dummy
  env file and shows no Docker socket on any service.
- `pnpm --filter @keyif/worker test`, `typecheck`, eslint.

## Deploy notes (for the owner; this item writes them into `docs/ops/deploy-ai-server.md` and corrects the stale
lines about Blender in `docs/ops/deploy.md`, `README.md` and `.env.example`)

1. `uname -m` on the server says `x86_64`.
2. `infra/deploy.sh <ref>` builds the Blender image too (a download of about 380 MB the first time).
3. Before the deploy: `BLENDER_RUNNER_TOKEN` (`openssl rand -hex 32`) is in `infra/.env.production`. After it:
   `c ps blender` is up, the worker log shows `Blender runner connected`; upload one FBX and one phone scan; the
   worker log shows the conversions.
4. `SCAN_REPAIR_VERSION` stays `v1` until the owner switches it.
5. Rollback: the previous tag brings back `BLENDER_MODE: 'off'` and removes the service.

## Risks

- A bug in the runner blocks every Blender job; the worker then fails them as infrastructure failures, which are
  retried and end `FAILED`, visibly, instead of rejecting vendors' files.
- Memory: a 60 MB scan in Blender can take gigabytes. With the limit the kernel kills the container's processes
  and the job fails cleanly; the limit's value is a guess until measured on the server. The job tmpfs counts as
  memory too.
- The teardown relies on the runner being PID 1 of its container; running the service with `init: true` would
  break it. The integration test asserts PID 1.
- `ptrace` protection differs by kernel; the design does not rely on it (non-dumpable plus the kill-all).

## First live deploy (2026-11-14)

Deployed with `473e6d4c` on the ai-server (x86-64), after a manual dump, a restore rehearsal and a migration
rehearsal on the restored copy. The Blender image was built on the host. After the deploy: the `blender` container
is up with 0 restarts, the worker logs `Blender runner socket listening` and `Blender runner connected` (written
only after the token check), and the runner logs `connected`. So the runner starts and authenticates on the live
kernel. Not yet verified there: a real conversion (an FBX upload and a phone scan through the vendor panel) and the
memory limits under a real job.

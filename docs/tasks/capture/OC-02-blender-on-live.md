# OC-02 — Blender on the live server

Status: spec, awaiting review (2026-11-13). Umbrella: [OC-00-plan.md](OC-00-plan.md). Branch
`feature/object-capture`. Owner (2026-11-13): this window does the work (it is also catalog-v2 item 5, ClickUp
`z8tj1hpghq`, which the catalog window therefore leaves alone); Blender must run in Docker on the live server.
The deploy itself is the owner's, through the SSH pane, after a go.

## Goal

On the live composition (`infra/docker-compose.prod.yml` + `infra/docker-compose.tunnel.yml`) the worker can run
Blender: a phone's USDZ scan and an FBX upload are converted, scans are analysed and repaired (v1 and v2), repair
previews are rendered, USDZ derivatives are made. Blender, which parses files that vendors upload, runs with no
network, no credentials and no way to reach the Docker daemon.

## Verified code (re-verify before building; line numbers drift)

| Location | Today |
| --- | --- |
| `apps/worker/src/config.ts` 28–29, 38 | `BLENDER_MODE`: `docker`, `local` or `off` (default `off`); `BLENDER_DOCKER_IMAGE`; `WORKER_TMP_DIR`. |
| `apps/worker/src/convert.ts` `blenderWorkspace` (≈167–215) | The only way the worker runs Blender (conversion, analysis, repair, previews, USDZ). One job at a time. It writes the input and a controlled script into a fresh directory under `WORKER_TMP_DIR`, runs `blender --background --python-exit-code 1 --python convert.py -- <in> <out> …args` (`local`: the binary on PATH, 120 s; `docker`: `docker run --rm --network none -v <dir>:/work <image> …`, 180 s, then `docker rm -f`), prints `KEYIF_USDZ_SOURCE` lines of its stdout, checks every output (regular file, size caps, magic bytes) and removes the directory. |
| `infra/docker/blender.Dockerfile` | Debian slim with Blender **4.2.3** for linux-x64, user `blender` (uid 10001), workdir `/work`. No entrypoint. |
| `infra/docker/api.Dockerfile` | The image of the API, the worker and the importer. User `app` (uid 10001). No Docker CLI, no Blender. |
| `infra/docker-compose.prod.yml` 101–117 | `worker`: `BLENDER_MODE: docker`, the image from the registry, `/var/run/docker.sock` and the named volume `worker-tmp` at `/work`. |
| `infra/docker-compose.tunnel.yml` 40–48 | The live override: `BLENDER_MODE: 'off'`, and the worker's volumes replaced by `worker-tmp:/work` only (no socket). |
| `docs/ops/deploy-ai-server.md` "Known limitations" | Says why: no Docker CLI in the image, and a sibling container cannot see a named volume by a host path. Its suggested fix is the Docker CLI, the host's docker group and a host bind mount. |
| Development | The Blender scripts of AI-08 and OC-07 and their Blender tests are run on a Mac with Blender **5.2.2 LTS**. Nothing in the repository runs them on the image's 4.2.3. |
| CI | No workflow builds or uses the Blender image. |

## Design

### The choice: a Blender runner container, not the Docker socket and not Blender inside the worker

| Option | What a hostile file that takes over Blender gets | Verdict |
| --- | --- | --- |
| A. Sibling containers through the Docker socket (today's design, the deploy note's fix) | Nothing from Blender itself (no network, one directory). But the **worker** holds the socket, which is root on the host, and the worker also parses uploads. | rejected |
| B. Blender installed in the worker image (`BLENDER_MODE=local`) | The worker's environment (database URL, storage keys: same user, readable through `/proc`), its network, the temp directory. | rejected |
| **C. A separate `blender` service that only runs jobs handed to it through a shared volume** | A container with no network, no secrets, a read-only root, and the job directory. | **chosen** |

### The runner

A new mode, `BLENDER_MODE=runner`. The existing three modes keep working unchanged.

**Protocol** (all inside `WORKER_TMP_DIR`, the same path `/work` in both containers; both run as uid 10001):

1. The worker makes `jobs/<uuid>/`, writes the input as `model.<ext>` and the script as `convert.py`, as today, then
   `job.json` (written as a temporary name and renamed, so it appears complete):
   `{ "version": 1, "input": "model.usdz", "output": "model.glb", "args": ["…"], "timeoutSeconds": 180 }`.
2. The runner (one loop, one job at a time) takes the oldest directory that has `job.json` and no `claimed`, creates
   `claimed` exclusively, validates the request (see below), runs Blender with the working directory set to the job
   directory and a minimal environment, and writes `result.json` (temporary name, then rename):
   `{ "exitCode": 0, "timedOut": false, "cancelled": false, "stdoutTail": "…" }` (the last 16 kB of stdout, because
   the worker reads `KEYIF_USDZ_SOURCE` lines from it).
3. The worker polls for `result.json` every 100 ms until its deadline; it then treats exit code, timeout and
   outputs exactly as the other modes do (same checks, same errors) and removes the directory.
4. To stop a job (abort signal, deadline) the worker creates `cancel` in the directory; the runner checks for it
   every 200 ms while Blender runs and kills the process group.
5. The runner touches `runner.alive` in `WORKER_TMP_DIR` every 5 s. A worker that finds it missing or older than
   30 s fails the job at once with `BLENDER_UNAVAILABLE` (today's code for a missing Blender), not after a timeout.
6. On start, and every 10 minutes, the runner removes job directories older than one hour (a worker that died).

**What the runner accepts.** `job.json` must be at most 64 kB of JSON with exactly the fields above; `input` and
`output` are file names from fixed lists (`model.glb|fbx|usdz` and the names `blenderWorkspace` allows), never a
path; `args` are at most 8 strings of at most 2 MB in total (a repair report is one argument); `timeoutSeconds` is
1–600. The command line is fixed: `blender --background --factory-startup --python-exit-code 1 --python
<dir>/convert.py -- <dir>/<input> <dir>/<output> …args`. The script is whatever the worker wrote: the worker is
trusted by the runner, the runner is not trusted by the worker (it validates every output, as today).

**The runner program** is one Python file using only the standard library, run by the Python that ships inside
Blender (no extra package in the image), as the image's entrypoint. It is in the repository at
`infra/docker/blender-runner.py` and has unit tests that run it with a fake `blender` executable.

**The container** (`blender` service in `docker-compose.prod.yml`): `network_mode: none`; `read_only: true` with a
`tmpfs` at `/tmp`; `cap_drop: [ALL]`; `security_opt: [no-new-privileges:true]`; `pids_limit`; memory and CPU limits
(start with 4 GB and 2 CPUs; measure on the server); no `env_file`, no environment beyond what the runner needs;
only the volume `worker-tmp` at `/work`; `restart: unless-stopped`; a healthcheck on `runner.alive`.

**The worker** loses the Docker socket in `docker-compose.prod.yml` and gets `BLENDER_MODE: runner`.
`docker-compose.tunnel.yml` drops its `BLENDER_MODE: 'off'` and builds the Blender image locally like the others.
`BLENDER_MODE=docker` stays in the code for whoever runs the worker on a host with Docker; nothing in the repository's
compositions uses it afterwards.

### Blender's version

The image moves from 4.2.3 to the version the scripts are developed and tested with (5.2.2 LTS today), pinned by
version and by the download's SHA-256. The acceptance below runs the scripts on that image; if a script fails on
it, the script is fixed, not the check skipped.

The image is linux-x64 only (Blender publishes no other Linux build). The live server must be x86-64: to be
confirmed by the owner with `uname -m` before the deploy.

### What does not change

The scripts, their arguments, the output checks, the timeouts' values (180 s for a container), the one-job-at-a-time
rule, the error codes, and every caller of `blenderWorkspace`.

## Out of scope

- The config-free runner of the photo-model spike (`apps/worker/src/blender/runner.ts`): OC-10 moves it onto this
  mode when the photo route becomes a product.
- GPU rendering. Blender runs on the CPU.
- CI for the Blender image (noted as a follow-up: without it the image is only tested by hand).
- `S3_REVIEW_BUCKET` in production (needed for repair previews; an owner action, already listed in OC-05's notes).

## Tests and checks

- Unit tests of `blender-runner.py` with a fake `blender` on PATH (Python's `unittest`, run from the worker's test
  script or a small wrapper so that `pnpm test` covers them): a good job; a non-zero exit; a timeout (the process
  group is killed); a cancel; a malformed `job.json` (each rule above); a symlink in place of `job.json` or of the
  script; two jobs in order; the stale-directory sweep; `runner.alive`.
- Worker unit tests for `runner` mode with a fake runner (a function that plays the protocol on a temp directory):
  the files written, the result read, cancel on abort, `BLENDER_UNAVAILABLE` on a stale `runner.alive`, cleanup on
  every path, the same output validation as the other modes. The existing `convert.test.ts` passes unedited.
- An opt-in integration test on a machine with Docker (`RUN_BLENDER_RUNNER_IT=1`): build the image, start the
  service with the compose file's hardening, point the worker's `WORKER_TMP_DIR` at the shared directory, and run:
  a GLB → USDZ conversion; the AI-08 repair fixtures (`repair.integration.test.ts` with `BLENDER_MODE=runner`); one
  OC-07 v2 repair. On this Mac (arm64) the x64 image runs under emulation: slow, but it proves the image, the
  version and the protocol. Report the times and say that they are emulated.
- `docker compose -f infra/docker-compose.prod.yml -f infra/docker-compose.tunnel.yml config` parses (with a dummy
  env file), and shows no Docker socket on any service.
- `pnpm --filter @keyif/worker test`, `typecheck`, eslint.

## Deploy notes (for the owner; written into `docs/ops/deploy-ai-server.md` by this item)

1. `uname -m` on the server says `x86_64`.
2. `infra/deploy.sh <ref>` builds the Blender image too (a download of about 350 MB the first time).
3. After the deploy: `c ps blender` is healthy; upload one FBX and one phone scan; the worker log shows the
   conversion, and no `BLENDER_UNAVAILABLE`.
4. `SCAN_REPAIR_VERSION` stays `v1` until the owner switches it.
5. Rollback: the previous tag brings back `BLENDER_MODE: 'off'`.

## Risks

- A bug in the runner blocks every Blender job. The worker fails fast on a stale `runner.alive`; an asset then ends
  as it does today when Blender is unavailable.
- Blender 5.2 on Linux under a read-only root and without a home directory may want a writable config path; the
  integration test is where that shows.
- Memory: a 60 MB scan in Blender can take gigabytes. With a limit the kernel kills Blender and the job fails
  cleanly; without one it can take the server down. The limit's value is a guess until measured there.
- The shared volume is the one place both sides write. The worker treats everything in it as untrusted, as today.

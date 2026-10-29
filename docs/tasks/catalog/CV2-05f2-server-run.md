# CV2-05f2 server run log (waves 1+2 pipeline, up to the pilot)

Run started 2026-10-29 from the pushed tree `integrate/catalog-next` at `8bd26d5` (PR #33). Spec: `CV2-05f-bulk-abo-pipeline.md` (3.6 order R0, R1a, R1b,
C calibration + policy commit, P pilot, then STOP; the driver D is not part of this task). No live write (R2, live DB) is part of this task.
Server access only through the owner's SSH pane (`renoda:catalog %31`) plus `scp` from the Mac into `~/catalog-assets/cv2-05f-incoming-v1/`.
Base directory for all runs: `~/catalog-assets/cv2-05f-20261029/` (not yet created: the run stopped at R1a). No personal data or secrets are recorded here.

## R0 (Mac)

- Tree: `/private/tmp/.../wt-next` = `origin/integrate/catalog-next` `8bd26d5`, clean.
- `shasum -a 256 -c tools/catalog-cv2/cv2-05f-tools.sha256`: the 10 B-owned entries are OK (build-cv2-05f-manifest.py, bulk-mount-defaults.json,
  cv2-05f-contracts.py, cv2-05f-screens.py, excluded-families.json, front-features.mjs, reason-codes.json, run-cv2-05a7.py, run-cv2-05f.py, sample-cv2-05f.py).
  The 6 A-owned entries (prepare.mjs, normalize-origin.mjs, decode-evidence.mjs, render-evidence.py, keyif-a01-runtime.json, build-a09-final-manifest.py) are not in the repo
  and are checked on the server (R1a), where they live.
- List digest `shasum -a 256 cv2-05f-tools.sha256` = `e66741c34911dd8baa4e6c147213694a3416e76593712ec29e155dc9bae438fb` (equals the digest in CV2-05f1-validation).
- Local input pins checked before copying: `abo-mapped.json` `0cfd7fb1154101e6a4500e1bae71fdafc9f657ea35c9741bd1f203b5f4492da6`, `abo-families.json`
  `9c937870a06b6b4514bc6a2fa18e71b3fb62a344c79cf74b2e5228de01e462ec`, `selection-r3.json` `7e78ed6c3c40a8099bcc819c6781084a37376637a0f4fd3210faaa17b05dc9fc`,
  `category-roles.json` `2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9`, policy template `cv2-05f-policy.json` `49357507f4390172d8c6d81e51b2c3ff5cc540c135e3a1e168b87a0db643daf1`.
- `scp -rq cv2-05f-incoming-v1 ulas@ai-server:catalog-assets/` (17 files: the 10 tools, the list, the policy template, the 4 JSON inputs, `HASHES.local`), then `r1a.sh` (read-only script) by scp.

## R1a (server, read-only)

Server facts: 16 cores, 29 GiB RAM (24 available), load average about 0.2 (idle), GPU 0 %, disk `/` 885 GiB with 186 GiB free (guard 80 GiB; budget 40-55 GiB), docker `blkio` probe printed no warning
(so `--blkio-weight` is expected to be supported; the runner decides itself), the live stack (`keyif-prod-*`) is up and was not touched, tmux sessions of other users untouched.

| check | result |
|---|---|
| uploaded files vs `HASHES.local` (`sha256sum -c`) | all OK |
| tools list digest on the server | `e66741c3...e438fb` OK |
| A tools at the 05a7 server paths | all six equal the pins (prepare `88f293c0...`, normalize-origin `bbb1d7fb...`, decode-evidence `db7e2ca4...`, render-evidence `2000ff64...`, runtime receipt `5a1d3857...`, build-a09 `f51e3819...`) |
| `~/seed-abo/out/manifest.jsonl` | sha256 `31294a825cbc2d0c080276c28e0030bad79b311dec568a5ef3f722c78e86c8b8`, 7,515 rows, 7,462 ok, 53 error (as the spec) |
| retry53 `run-01/results.jsonl` | sha256 `2ea5e260b1414e5f9d33407e0733aaf8d98fa24a806683222d132e279787ec59` (55 entries in the directory) |
| final-v1 | manifest `0ae2cb32...1f0f` and COMPLETED `acd6ee7d...379b` equal the pins |
| Blender image `sha256:4747ba54...e8b163` | present |
| **worker image `sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac`** | **MISSING: `docker image inspect` says "No such image"** |
| ABO original images / image-id to URL metadata (F13 discovery, `find` depth 2 under `~/seed-abo`) | nothing found (also `~/seed-abo/in` does not exist) |

### STOP 1: pinned worker image is not on the server

The spec says STOP on any mismatch against the pins. `docker images -a --no-trunc` (14 images) has no image with that id, nor a dangling one. The only `renoda/api` images present are three
live-deploy builds created today (`f63e42ff2bc5` 07:33Z, `0a42671919f9` 07:08Z, `7f7b5ede87c6` 05:57Z; ids `00209b12...`, `2331bae7...`, `bda129d2...`), so the 05a5/05a7/05a7d inspection image
(a hardened older deploy build, module `/app/worker/dist/glb.js` sha `0efd1ec8...b5a9`) was most likely removed by a deploy-time image cleanup. All six pinned A tools and `run-cv2-05a7.py` pin this image
id (`keyif-a01-runtime.json` carries `imageId`); `front-features.mjs` has the same PIN. M7's `glb.ts` change (sha `9743a3cb...`) means a current deploy image is not interchangeable with `0efd1ec8...`.
No container was started, no image was pulled or built, nothing was written outside `~/catalog-assets/cv2-05f-incoming-v1/`. The run stops here for an owner/architect decision.

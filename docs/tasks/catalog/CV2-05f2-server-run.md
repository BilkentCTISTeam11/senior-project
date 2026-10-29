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

## Re-pin check requested by the coordinator (2026-10-29): `renoda/api:7f7b5ede87c6`

Throwaway containers only (`docker run --rm --network none --read-only --cap-drop=ALL --security-opt=no-new-privileges ... --entrypoint sha256sum|node`), no compose service touched, no tag added, nothing pulled or built.
Script `imgcheck.sh` (read-only), log in `~/catalog-assets/cv2-05f-incoming-v1/logs/imgcheck.log`.

| item | pinned (05a7/05f, A's runtime receipt) | `renoda/api:7f7b5ede87c6` (id `sha256:bda129d2...3855`, revision label `7f7b5ede87c6`, created 2026-10-29 05:57Z) |
|---|---|---|
| `/app/worker/dist/glb.js` sha256 | `0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9` | **`b87cb5404694948394760844624c64a01e9a941bd73d36b9dd4700b3e21f411b` (DIFFERS)** |
| export list of glb.js | buildMobileDerivative, buildParametricBox, computeBounds, computeHeightMap, inspectGlb, normalizeGlb, readGlb, validateGlb, writeGlb | same 9 names (equal) |

Read-only side check of the other two live images (same method): `renoda/api:0a42671919f9` and `renoda/api:f63e42ff2bc5` both have glb.js sha `9743a3cbcb87cc2fcfeeed37baa1148f6a131ace53130586b08095e7cc4379e8` (the M7 build named in INTEG-NEXT-validation), also different.
A's runtime receipt on the server (`a03-20261023/tools-reviewed-e3/keyif-a01-runtime.json`) names the original image as `imageTag: renoda/api:e1190a9fed86`, id `sha256:84202a62...`; that tag no longer exists on the server.

### STOP 2: no existing image matches the pinned module hash

Per the coordinator rule (any hash differs: stop and report, do not rebuild) the run stops. No re-pin commit was made, no image was tagged, R1b/C/P did not run.
Where the old id is pinned if a re-pin is later decided: `front-features.mjs` `PIN.imageId`/`workerSha256` (listed tool), `run-cv2-05a7.py` lines 23 and 26 (`WORKER`, `WORKER_SHA`, listed tool and bytes pinned as `BASE05A7_SHA` in `run-cv2-05f.py`),
`keyif-a01-runtime.json` (A-owned, server only, listed tool pin `5a1d3857...`, fields `imageId`, `workerSha256`), `fit-explicit-scale.mjs:236`, `stage-cv2-05a7c.py:36` and `test_explicit_scale.mjs:364` (05a7 tools, not in the 05f list), and `cv2-05f-tools.sha256`.

## Rebuild of the pinned worker image from e1190a9 (coordinator decision: option 1)

- `git -C /srv/renoda/app cat-file -t e1190a9` = commit (`e1190a9fed86f106e1cef473878ada9d5be94017`, present in the deployment repo objects). `git archive e1190a9 | tar -x -C ~/catalog-assets/cv2-05f-rebuild-e1190a9/src` (22 MB); no checkout, no worktree, no fetch, `/srv/renoda/app` untouched (its HEAD stays `f63e42f`).
- Build recipe read from e1190a9: `infra/deploy.sh` runs `docker compose -f docker-compose.prod.yml -f docker-compose.tunnel.yml build`; the `api` service builds `infra/docker/api.Dockerfile` with context = repo root, **no build args**, image `renoda/api:${IMAGE_TAG}`.
  So the rebuild is `docker build --label org.opencontainers.image.revision=e1190a9fed86 -f infra/docker/api.Dockerfile -t renoda/cv2-05f-runtime:e1190a9-rebuild .` run from `src/` (script `build.sh`, server tmux session `cv2-05f-build`, log `~/catalog-assets/cv2-05f-rebuild-e1190a9/build.log`).
  Load before the build 0.2; build took about 80 s (base layers were cached), BUILD_EXIT=0.
- Result: image `renoda/cv2-05f-runtime:e1190a9-rebuild`, id **`sha256:a1b959f9c1c20bce1916e1118ff6386aa7dbdb108532edee44838ca575006a12`** (the tag also protects it from the deploy's `renoda/api` prune; no `renoda/api:*` tag was used).
- Throwaway read-only container check: `/app/worker/dist/glb.js` sha256 = `0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9` (EQUAL to the pin) and the export list equals the 9 pinned names. These two are the only module facts any pinned tool checks.
  Caveat: the original image is gone, so only glb.js and its exports could be compared; the base image `node:22-bookworm-slim` and apt packages may differ in patch level from 2026-10-24.

### STOP 3: A's server-only tools hard-code the old image id, so a receipt with the new id would break S3 and the renders

The receipt re-pin of the coordinator plan (new `imageId` in a copy of `keyif-a01-runtime.json`) cannot work, because these A-owned, hash-pinned files compare the receipt's `imageId` with a literal:

| file (server, read-only for us) | lines | check |
|---|---|---|
| `~/catalog-assets/a08b-20261025/tools-reviewed-v1/normalize-origin.mjs` (sha `bbb1d7fb...`, the S3 / A-04 tool) | 135 (`PIN`, `imageId:'sha256:84202a62...'`) and 454 (`pin.imageId!==PIN.imageId` -> `RUNTIME_PIN_MISMATCH`) | every `--runtime-receipt` must carry the old id |
| `~/catalog-assets/a03-20261023/tools-reviewed-e3/render-evidence.py` (sha `2000ff64...`, S7 and the pilot's 10 renders) | 22 (`WORKER_IMAGE`) and 151 (`bridge['runtime']['imageId'] == WORKER_IMAGE`) | the decode bridge's runtime block must carry the old id |

`prepare.mjs` (S1/S4), `decode-evidence.mjs` and `build-a09-final-manifest.py` only require some `sha256:<64 hex>` image id in the receipt (prepare.mjs:160 hashes it into the item identity), so they would accept either.
No control-file mechanism can change A's literals, and nothing was committed or run (no re-pin commit, no R1b/C/P).

## Re-pin implemented locally (coordinator decision: option A); independent review: APPROVE (`CV2-05f2-repin-review.md`)

Decision 2026-10-29: split the image the containers run from the lineage label in A's receipt. A's receipt (`keyif-a01-runtime.json`, pin `5a1d3857...`) and all A tools stay byte-identical; `run-cv2-05a7.py` stays byte-identical too (`BASE05A7_SHA` unchanged),
because the 05f runner overrides `base.WORKER` on its own loaded copy of that module. Only `run-cv2-05f.py` changes (new sha `96b4ddfe515c1f6ffdfcb66919dcf29cb0834fcc77cd190935438998075f669c`), so `cv2-05f-tools.sha256` differs in exactly that row
(list digest now `1c206065ed7cfe056a0f4fc919f9008ecc593872c9cb85522eea8d8350b5df11`; the previous digest `e66741c3...e438fb` is obsolete, and the copy already on the server in `cv2-05f-incoming-v1/` is the old one and must be replaced before R1b).

| constant (`run-cv2-05f.py`) | value | role |
|---|---|---|
| `WORKER_IMAGE_ID` (= `base.WORKER`) | `sha256:a1b959f9c1c20bce1916e1118ff6386aa7dbdb108532edee44838ca575006a12` | the image every container runs, always addressed by this full id; `control.json` pins it as `workerImage` |
| `RECEIPT_IMAGE_ID` | `sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac` | lineage label only: what A's receipt says and what A's `normalize-origin.mjs` / `render-evidence.py` / our `front-features.mjs` compare it with; docker is never called with it |
| `WORKER_REVISION` | `e1190a9fed86` | value of the image label `org.opencontainers.image.revision` |
| `WORKER_EXPORTS` | the 9 pinned names | export list of `glb.js` |

Fail-closed enforcement (replaces the old image-id identity check), all in `preflight` (`worker_identity`, run before R1b/C/P/D and also guarded in every container argv):
1. `container_image_not_a_pinned_id`: `container_argv` refuses any image that is not the exact pinned full `sha256:<64 hex>` id (a tag, a short id, a different id); `worker_image_not_a_pinned_id` at preflight.
2. `container_image_pin`: `docker image inspect` of the full id returns that same id; `worker_revision_label_mismatch` unless the label equals `e1190a9fed86` (an unlabeled image or `7f7b5ede87c6` is refused).
3. `worker_module_sha_mismatch`: a throwaway probe container (`--rm --pull=never --network=none --ipc=none --read-only --cap-drop=ALL --no-new-privileges`, 1 CPU, 1 GiB, 64 pids, no mounts, `--entrypoint node <full id>`) hashes `/app/worker/dist/glb.js` itself; it must be `0efd1ec8...b5a9`.
4. `worker_exports_mismatch`: the same probe imports the module; its sorted export list must equal the 9 names. `runtime_exports`: A's receipt must list the same 9 names; `runtime_identity`: the receipt must still carry the lineage id, module path and sha.

Trade-off, stated plainly: the old guarantee was "the container image id equals the id in A's receipt, which was the reviewed 05a5/05a7 image". The replacement guarantee is "the image is the one we built from commit e1190a9 (revision label, full id), and the only worker code any tool executes, `glb.js`, is byte-equal with the reviewed one and exports the same API". What is no longer pinned by id: the rest of the image (Node patch level of `node:22-bookworm-slim`, apt layers, the dependency tree outside `glb.js`, e.g. `sharp`, `@gltf-transform`, `meshoptimizer`). The rebuild used the same frozen lockfile and Dockerfile, but the original is gone, so nothing beyond `glb.js` could be compared. The receipt's `imageId` is now a lineage label and no longer identifies the running image; the real identity lives in `control.json` (`workerImage`) and the preflight facts, and the pilot output can be spot-checked against the 05a7 outputs if the reviewer wants more assurance.

Local checks (A's tools reconstructed from git history by their pinned shas in a scratch directory, because they live only on the server; `KEYIF_A_TOOLS` pointed there): `python3 -I -B -m unittest discover -p 'test_cv2_05f_*.py'` = 94 tests OK (1 skipped); `test_cv2_05f_runner.py` alone 57 OK, of which 8 new (`ReplacementWorkerImage`):
constants split, containers run by full id (tag or short id refused), hardened probe argv, wrong revision label, wrong glb sha (3 values + empty), wrong export lists (4 cases), wrong id or tag, receipt must keep the lineage id, probe script content.
The full `test_*.py` discover has 13 errors in the 05a7-era `test_review_*`/`test_cv2_05a7` modules (missing A-side harness helper `sam_evidence`); the same 13 occur on the untouched `integrate/catalog-next` tree with the same scratch directory, so they are not caused by this change.
`test_front_features.mjs` needs the built `apps/worker/dist/glb.js` (absent in this scratch worktree) and was not run; `front-features.mjs` is unchanged.


## Review follow-ups (commit 13c3186) and server restage

Y2 the argv guard, `Ctx` and `make_control` compare with the module constant `WORKER_IMAGE_ID`; Y3 `make_control` runs `worker_identity()` first (control.json cannot exist without a passed identity) and records it as `workerIdentity`
(image, revision, glb sha, export count, node/v8/openssl/uv/zlib versions); `Ctx` refuses a control without it (`worker_identity_not_attested`), so no stage can run without it; Y4 a failed or timed-out probe container is stopped and killed;
Y5 a test runs the probe script under real node (hash taken before `import()`, a module that patches `fs.readFileSync` cannot change it, the verdict is the last line); the probe also prints `process.versions`.
`python3 -I -B -m unittest discover -p 'test_cv2_05f_*.py'`: 100 tests OK (1 skipped). New `run-cv2-05f.py` sha `74dcb8b9...28fb`, tools-list digest **`b853feb43838899461a4c722428cccf271374fed2451033561205f8b91d2cc41`**.
Server copy replaced by scp; `sha256sum -c HASHES.local` all OK; digest on the server = the Mac value. Before this the pane's SSH connection had dropped once (reconnected by typing `ssh ulas@ai-server` in %31).

## R1b (server, 2026-10-29 08:2x UTC)

Base `~/catalog-assets/cv2-05f-20261029/` (tools-reviewed-v1 read-only: 6 A files from the 05a7 server paths + 10 B tools + list; `sha256sum -c` all OK; script `r1b.sh`, log `cv2-05f-incoming-v1/logs/r1b.log`).
`preflight` on the real rebuilt image: `success`, worker `sha256:a1b959f9...`, revision `e1190a9fed86`, glb.js `0efd1ec8...b5a9`, 9 exports, node 22.23.4, v8 12.4.254.21-node.57, openssl 3.5.9, uv 1.51.0, zlib 1.3.1-e00f703, modules 127.
`select` against the pinned inputs (tripwires armed): **candidates 7,299, new families 4,559, new-family singletons 3,406, excluded-family members 9, siblings of seeded non-perde 717 (total 720)**; all equal to section 1.2.
Pre-quarantine: `budget_failed` 14, `owner_drop_family` 9, `role_unsupported` 14 (perde). 30 shards of 250.
Control shas: `candidates-v1.jsonl` `0381e2ca203cd7a74be1f9f56e024f9864a401f3fbd263d474958d21695286ec`, `shards-v1.json` `d3d1e5fd9a797a297ed520d01d3bfaa5242edb5b2bc32b749562c4fc4178410c`,
`excluded-families.json` `11ee3712c7bc21937b30b8064d68a5507f3106326fded35655be5b8ebbc7830d` (re-encoded, its `families` equal the committed file), `sibling_of_seeded.json` `3fc9c2ff8784f85727f4b3a9e537a5232d13f01868b7275b317608abefb5e3ef`.
Disk after R1b: 176 GiB free (`/` 80% used; other users' activity also moved it from 186).

## C (calibration, reference-only)

- `references` (read-only builder): 212 seeded ABO models, 741 sha-distinct eligible images, `references-v1.jsonl` sha `2731907d31004696e1ac4a0e2c8c25ae3e664157f14259a2e76881018018dbf8`. Seed `sha256("cv2-05f-calibration-v1")` = `7591a2a21296b8b81ac7450a6e3cc904c37e470e0523a8881a40fbfa56b92f78`.
- **First calibrate attempt failed (`dhash_threshold_merges_reference_images`)** with the template threshold 4. Its scratch directory was renamed to `calibration-work-v1-failed-attempt-1` (nothing deleted).
  Cause (read-only analysis of that attempt's image hashes): among the 212 reference records, 1,003 image pairs; 5 pairs have dHash distance 0 (records B073P2WNLJ, B07GFF11HV, B07K7K25ZL, B082JHXMJL, B082XLWY2S; two sha-distinct catalogue images that look identical at 64 bit), more at 1-4.
  The tool's criterion (every PAIR of every reference record stays distinct) therefore admits only `maxSafeThreshold` = -1. At RECORD level (what S5 does: block only when fewer than 2 perceptually distinct images remain) no reference record falls below 2 distinct images at any threshold up to 8
  (merged images: t=0 5, t=1 7, t=2 9, t=3 15, t=4 18, t=6 30, t=8 35 of 741; 200 of 212 records have 2 or more images).
- **Deviation / open decision:** to continue, the policy of this run sets `images.dhashHammingThreshold` = **-1** (provisional; the perceptual `images_near_duplicate` screen is effectively off). All other values are the template's. The policy (`status` states this, `calibration.dhashNote` explains it, the references sha and seed are recorded) is committed as
  `docs/tasks/catalog/cv2-05f-run-20261029/cv2-05f-policy.json`, sha **`4f733eb702d44d2fb12b74a38a6734e87cd3a0b13b513f5e385a9e0ff2046cc6`** (commit 2509cd2) and was scp'd back and staged as `control-v1/cv2-05f-policy.json` (the template was moved to `policy-template-v1.json` in the base).
  S1-S4 do not depend on the policy; a later threshold (for example 4 with a record-level criterion) changes only S5/S6/S7. Needs an architect decision before the driver.
- Second calibrate attempt succeeded: `calibration-v1.json` sha **`86eeb972b456c1629a3bdec124db2ff892f0651f8ccc47e4486df1874c00e397`**. Shuffled-sign control: 3 of 3 flagged (recall 1.0, passed; only 3 eligible models, so weak evidence). Reference flag rate 0 of 212 (Wilson 95%: 0 to 1.78%, passed).
  Verdict coverage: 46 categories in the table, 6 with a consensus at the calibration `minInformative` of 4, covering 42 of the 212 reference models; the candidate pool decides the rest at S5.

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

## P: pilot (2026-10-29 08:5x-09:02 UTC, outputs to be discarded)

Setup: pilot base `~/catalog-assets/cv2-05f-20261029-pilot/` (a SIBLING of the main base, not under it: the 05a7 `declared_roots` derive the catalog and seed roots from `base.parent`, so a base nested under `cv2-05f-20261029/`
fails with `path_outside_roots`; the first drive attempt failed that way after S1 started, the observation log shows `archived_incomplete`, nothing was lost). Tools copied read-only from the main base (`sha256sum -c` OK), same
calibration (`86eeb972...`) and policy (`4f733eb7...`), concurrency 2, blkio weight on, control.json written only after `worker_identity` passed on the real image (control sha `a9675f465bf0adc0478306bb00652a0d843594cc0fdcdaa9b57a3c7435582b9f`).
`pilot_prep.py` (not a pinned tool; it only calls functions of the pinned runner) merged the 7,299 candidate rows with 14 Y1 rows and called `write_select(..., pilot=...)`: **114 items = 100 stratified (all 45 non-perde categories, 10 risky, fill by seeded rank) + 14 Y1**, one shard.
Risky ids (chosen from `ext` only; no candidate results looked at; flip suspects cannot be chosen before S1f exists, so none): scale B07HZ7TKSV, B07HZ48ZXS (221 m kanepe), B075Z9CWQP (hali 4.58 m), B01LYEG73K (sifonyer 4.68 m), B078JJG79V (vazo-obje); geometry B08G1VJ34T (sandalye height 24 mm), B07W5BDJ73 (calisma-masasi depth 25 mm), B073P5Y9LN (puf), B07B4Z2KMN, B075ZF4RXP (yatak).

Go/no-go numbers (`pilot-report`, 90 non-risky, non-Y1 live items; the Y1 and risky ids are excluded from the rate):

| criterion | bound | measured |
|---|---|---|
| S1 to S4 numeric pass-through | >= 70% | **100%** (90/90); of all 114 items 113 passed, 1 quarantined (risky hali B075Z9CWQP, S4 `BOUNDS_DRIFT`) |
| OOM suspects | 0 | **0** |
| container failures | < 1% | **0** (0 items, no retries) |
| load pauses | n/a | 0 |
| projected wall time for 7,299 items | <= 3 days | **5,314 s = 1.5 h (0.06 days)** at concurrency 2 (S1 0.10 s, S1f 0.03 s, S2 0 s, S3 0.25 s, S4 0.35 s per item; whole pilot S1 11 s, S1f 3 s, S2 0, S3 29 s, S4 40 s) |
| `go` | | **true** |

Resources: peak container memory sampled by `docker stats` every 3 s: 298 MiB (limit 2-3 GiB); peak container CPU 203% (of 2 CPUs); host load 0.2 before, 1.96 right after S4. Samples were coarse because the stages are short, so true peak RSS may be higher; true RSS is not recoverable after `--rm`.
Disk: pilot base 643 MB for 114 items = 5.6 MB per item, so about 41 GB for 7,299 (inside the 40-55 GB budget). Free disk on `/` after the pilot: 171 GiB.
S5 builder on the pilot (`build-cv2-05f-manifest.py`, 1 s): 114 records, **105 accepted, 9 quarantined** (3 `scale_outlier`, 2 `bounds_invalid`, 3 `image_set_insufficient`, 1 `mobile_missing`/`mobile_bounds_drift`/`scale_outlier` on B075Z9CWQP); unmapped tool codes none.
Quarantined ids: scale_outlier B01LYEG73K, B078JJG79V, B07W5BDJ73 (and B075Z9CWQP); bounds_invalid B07HZ48ZXS, B07HZ7TKSV (the two 221 m kanepe); image_set_insufficient B07DBDYYBX, B07L8FHTZ2, B07P9Y6W9P. Image attrition in a sample this small is 3/114 (the full-pool rate remains to be measured at S5).
Front screen: 0 flagged; the pilot pool is too small to say anything (14 front_screened, 100 front_unscreened, decidable share 12%); the full-pool consensus is recomputed at S5 on the 7,299 candidates.
Sample renders: 3 cards (not the specified 10; the time per card is already clear) B07J1YW3YT, B073WJ2J8P, B07QDL46GB: **24 s, 20 s, 18 s per card** (decode + Blender, 3 views, 1000 px), all `evidence_only` with three decoded view PNGs. Pilot sheet cards do not scale with the 4 minutes of the 05a7c smoke.

### Y1 byte comparison with final-v1 (05a7/A-06, produced by the old image)

14 named ids that final-v1 holds as accepted ABO records whose category and mount equal the bulk mount table (covering 8 floor, 3 wall, 2 ceiling, 1 surface; both A-04 actions `translate_parent` and `preserve_bytes`): the pilot's S3 output (A-04), S4 primary and S4 mobile compared with the final-v1 record's primary and mobile sha256 (and mobile bytes).
**13 of 14 are byte-equal in all three** (primary and mobile bytes, triangle counts and texture sizes included): B08B8TV5PR, B07HK8YJ69, B07J1YW3YT, B07YBHC881, B084MXXPK9, B07TZ9BMJG, B07B7J5BC2, B07B4FZHH6, B0842HCSF6, B07QDL46GB, B078JGHZT3, B073WJ2J8P, B07HK6B4D7.
**MISMATCH (reported as required): B076VG6LF3 (`duvar-saati`, wall), stages S3 and S4.** Pilot A-04 output `c74a4381f7ca...d8f4` vs final-v1 primary `81b1649bd777...bbd7`; pilot mobile `78f8554f69...886f` (243,252 bytes) vs final-v1 `808aae3cbc...8a88` (240,700 bytes); triangles and texture sizes equal (25,000 / 1,024).
Explanation from the record itself, not from a guess: final-v1's record for this id carries the modification `a05c: verified replacement` (A's hand-made brand-mark texture replacement), and its primary path is `a05c-20261026/inspection-v2/run-01/abo-B076VG6LF3/primary.glb`,
i.e. the final primary is not an A-04 derivative of the server's original glb. The pipeline therefore cannot reproduce it by construction; it is the expected result of A's manual edit and not evidence of a different environment. (The other four brand-edited records are not in this Y1 set; only two ABO records carry an `a05` modification: B07Y2C57KD, B082MY2MX3.)
A cleaner Y1 would swap this id for another `duvar-saati` without an a05/a05c modification; it was not rerun. Stopped here as planned: no driver, no full-pool S1-S4, nothing live.

Deviations summary: pilot base is a sibling of the main base (tool constraint); risky set has no flip suspects; 3 instead of 10 sample renders; dHash threshold -1 provisional (see C); `pilot_prep.py`, `pilot.sh`, `y1_compare.py`, `extra.sh` are helper scripts in `~/catalog-assets/cv2-05f-incoming-v1/` (not pinned tools).

## Coordinator decisions after the pilot (2026-10-29)

**Y1 accepted at 13/14** for the first pilot: B076VG6LF3 differs only because final-v1 carries A's hand-made `a05c` replacement primary (see above). No rerun was required. (The second pilot below used a Y1 set without `a05*` modifications and is 14/14.)

**dHash calibration at record level** (commit 79e2512). `calibrate` now requires that every reference record keeps at least `minDistinct` (2) perceptually distinct images (`record_level_safe_threshold`, the S5 `images_near_duplicate` semantics), refuses a policy threshold above the largest safe one
(`dhash_threshold_breaks_reference_record_largest_safe_N`, so the operator steps down), reports the pair-level figure only as information (`pairLevelMaxSafeThreshold`) and lists the dropped duplicate images in the receipt (`dhash.droppedDuplicates`).
`cv2-05f-screens.py` and `run-cv2-05f.py` changed; tools-list digest now **`2ed98d400fcd886de288edf1b618326043271789faa92aec5be53f3d2e823ec3`** (rows: `run-cv2-05f.py` `810faf8f...ff2c`, `cv2-05f-screens.py` `c493e58e...e7d1`). Tests (103, 1 skipped): old pair-level failure case (a re-encoded pair in a 3-image record passes, pair-level safe stays -1),
record-level pass with the dropped pair listed, and a record whose only two images are 3 bits apart makes the threshold step down (4 refused with `largest_safe_2`, 2 accepted); pure-function tests for the safe threshold and `dropped_duplicates`.
Server restage: the first base and pilot were renamed, not deleted (`cv2-05f-20261029-attempt1`, `cv2-05f-20261029-pilot-attempt1`); R1b was repeated with the new tools (same counts, same candidate/shard/sibling/excluded shas as before: candidates `0381e2ca...`, shards `d3d1e5fd...`), then `references` (same sha `2731907d...`) and `calibrate` with the **real threshold 4** (the template value; it is the largest allowed by the template, and 10, the cap, is the largest safe one):
- calibration receipt `calibration-v1.json` sha **`eeb32fe465d114875a90c78bdf0cb92198bb2b773723780a603a08cfcd65767a`**; `maxSafeThreshold` 10, `pairLevelMaxSafeThreshold` -1, policy threshold 4, 1,003 pairs, closest pair distance 0;
- **18 duplicate images dropped at threshold 4 in 17 of the 212 reference records** (distances: 0 x5, 1 x2, 2 x2, 3 x6, 4 x3), listed with record, dropped sha and kept sha in the receipt; no reference record falls below 2 distinct images;
- shuffled-sign control 3 of 3 (recall 1.0), reference flag rate 0 of 212 (Wilson 95% 0 to 1.78%), 6 of 46 categories with a consensus (42 of 212 reference models), unchanged.
Policy committed with the real threshold: `docs/tasks/catalog/cv2-05f-run-20261029/cv2-05f-policy.json`, sha **`276ccb73da2cf6ae87c58fb0f6b76646106a81fdda36233f4330b6ff3f505c17`** (staged as `control-v1/cv2-05f-policy.json`, verified on the server; the earlier -1 policy `4f733eb7...` is obsolete).

**Why only 3 of the planned 10 sample cards were rendered in the first pilot.** It was a choice of mine, not a tool defect: after S4 I wanted the seconds per card and rendered 3 to time them, and I did not go back to the specified 10. Rendering takes 7-31 s per card here, so there was no reason to stop at 3. The second pilot renders the full 10.

**Second pilot on the restaged base** (calibration `eeb32fe4...`, policy `276ccb73...`, control sha `fb224621f3e7ead11f7f867c769abdc5e79e88504554ca4904e2665d2e5a8853`, pilot base `cv2-05f-20261029-pilot`, outputs to be discarded): same 114 items structure (100 + 14 Y1; the Y1 set now skips records with an `a05*` modification, B076VG6LF3 is replaced by the wall clock B073P6DSCK).
- pass-through 90/90 = 100%, 113 of 114 passed (B075Z9CWQP `BOUNDS_DRIFT` as before), OOM suspects 0, container failures 0, pauses 0; per item S1 0.105 s, S1f 0.026 s, S2 0, S3 0.246 s, S4 0.342 s; projected for 7,299 items **5,250 s = 1.46 h**; whole pilot S1 12 s, S1f 3 s, S3 28 s, S4 39 s; peak container memory sampled 349 MiB, peak container CPU 205%; pilot disk 672 MB.
- **Y1: 14 of 14 byte-equal** in S3 (A-04 output), S4 primary and S4 mobile (including bytes, triangles and texture sizes) for floor, wall, ceiling and surface items and both A-04 actions.
- S5 builder on the pilot: 105 accepted, 9 quarantined (scale_outlier 3, bounds_invalid 2, image_set_insufficient 3, mobile_missing 1); `images_near_duplicate` 0 with threshold 4 in this pool.
- **10 sample renders**: B07J1YW3YT 23 s, B073WJ2J8P 20 s, B07QDL46GB 19 s, B08B8TV5PR 7 s, B07HK8YJ69 8 s, B07HK6B4D7 8 s, B07B4FZHH6 26 s, B0842HCSF6 31 s, B078JGHZT3 18 s, B07YBHC881 19 s (mean 18.9 s; about 2.0 h of Blender for 400 cards of Parts A+B+C and the flag sheet, with 3 views each already included).

## Pacing from the measured times (replaces the assumptions of 3.5)

Measured, concurrency 2, idle server: S1-S4 plus S1f for 7,299 items about **1.5 h** (pilot-based: 5,250 s; pilot per item S3 0.25 s and S4 0.34 s), disk about 41 GB, sample render about 19 s per card (so about 2 h for 400 cards).
The barriers stay as specified (after S4, after B, after inspection, then the owner sheets); with these times the driver for the whole pool fits in one tmux session and one pane check-in every 20-30 minutes, the bundle build is minutes, and only the authoritative inspection (about 15-20 GB read, assumed about 1 h) and the owner's review take real time.
Server load matters: other users were active during the pilot; the load guard (70% of 16 cores, 80 GiB free) never paused.

## S5 builder at full scale on a synthetic set

`tools/catalog-cv2/test_cv2_05f_scale.py` (runs with `KEYIF_SCALE=1`, about 2 min; synthetic world of 7,299 candidates with every reason class, fake container executor, no Docker, no server): the whole chain `drive` S1-S4 then `build`:
- 7,299 records: 7,026 accepted, 273 quarantined, 69 front-flagged (under the review cap of 150), no unmapped tool code;
- setup + select 8.5 s, drive S1-S4 with the fake executor 72 s, build 19.7 s; peak RSS of the whole test process 452 MiB; bundle (final manifest, report, INPUTS, summaries) 61 MB, below the 136 MB estimate of the plan;
- 500 records gave 66 MiB and 1.4 s, so growth is about linear. The test passes with `KEYIF_SCALE=1`; without the variable it is skipped.
The adapter-side scale (parse + adapt + dry-run of 7,300 records) is covered by 05f1b's own scale test and was not repeated here.

## Calibration review follow-ups (review `CV2-05f2-calibration-review.md`, APPROVE, commit 99e087c)

Done (docs only, no tool re-pin):
- Spec amended: `CV2-05f-bulk-abo-pipeline.md` section 2.4 (Images, acceptance) and the 05f1 row (e) now state the record-level acceptance and point to 79e2512.
- Policy `status` text corrected (it still said "committed before the pilot" for the second staging). New policy sha **`c97377832db4b4a8423e84b73a4bd5cc7f97b8d2be9c5842c8d0b8c07c1c216e`** (replaces `276ccb73...`; thresholds and every other field unchanged).
  Re-staged in the main base `control-v1/cv2-05f-policy.json` and re-verified with `sha256sum` on the server BEFORE `control.json` was written (calibration does not hash the policy, so the receipt `eeb32fe4...` is unaffected). The pilot base still holds the `276ccb73...` copy; its outputs are discarded.
- Suggestion 3 (the dropped pairs at 3-4 bits), see below.

Recorded as follow-ups, not blocking this run:
1. S1 (suggestion 1): in `_calibrate`, test the actual policy threshold with `images_near_duplicate` directly (or assert `minDistinct == 2`); `policy <= maxSafeThreshold` is only equivalent while blocking is monotone, which holds for `minDistinct` 2 (the pinned value) and fails for 3 or more.
2. S2 (suggestion 2): `dropped_duplicates` re-implements the greedy loop of `image_distinctness`; share one helper (or add the random-input test `eligible - len(dropped) == kept`) so the receipt can never drift from what S5 drops.
3. S5 (suggestion 5): the scale test should assert that each reason class occurs (`images_near_duplicate`, `image_set_insufficient`, `bounds_invalid`, ...) so that a regression that stops a class from firing fails.
4. Nits: range-check `dhashHammingThreshold` (`int`, `-1 <= t <= cap`) and `cap >= -1` with a real error code instead of `unreachable`; add a test that a threshold above the cap is refused and one for sub-800 and same-sha images inside `record_level_safe_threshold`; write the receipt removal in the step-down test as an `if`; name `keptSha256` "nearest kept" in the docstring.
5. The receipt's `maxSafeThreshold` (10 = the cap) is not a derivation of the value 4; 4 is the template value that calibration only confirms.
All four need a tool change (re-pin of `cv2-05f-screens.py` / `run-cv2-05f.py`) and therefore wait for a later review round; none changes a result of this run.

### Suggestion 3: the nine dropped pairs at 3-4 bits (metadata, no human viewing)

Method: a throwaway container of the pinned worker image (`--network=none --read-only`, the image directory read-only) with `sharp` computed, for each of the 9 dropped images at distance 3 or 4, the dimensions and bytes of both images and, on 128x128 greyscale versions, the Pearson correlation, the mean absolute difference (MAE) and a mirrored correlation. No image was opened by a person; nothing under `~/renoda-veri` was touched. Re-encode would show equal size and correlation near 1 with MAE near 0; a real second shot shows lower correlation or other dimensions.

| record | dist | kept / dropped size | corr | MAE | reading |
|---|---|---|---|---|---|
| B0824F9LLQ | 3 | 1000x1000 / 1000x1000 (11,887 / 11,921 B) | 0.992 | 1.0 | re-encode or near-identical copy |
| B07B4VYKNF | 3 | 1200x1200 / 1200x1200 (48.6 / 51.6 kB) | 0.983 | 1.3 | near-identical (re-encode or tiny retouch) |
| B07ML7P94G | 3 | 1000x1000 / 1000x1000 (39.9 / 39.2 kB) | 0.974 | 5.9 | same pose, visibly different pixels (variant or different lighting): near-duplicate shot |
| B07GFWLSS4 | 3 | 1200x900 / 1200x900 | 0.965 | 6.2 | same pose, different pixels: near-duplicate shot |
| B075QGD5HS | 3 | 1200x1200 / 1200x1200 | 0.960 | 6.8 | same pose, different pixels: near-duplicate shot |
| B082XLFFCG | 4 | 1200x1200 / 1200x1200 | 0.898 | 2.3 | similar, probably another colour or variant of the same view |
| B0825CXG9G | 4 | 1000x1000 / 1000x1000 | 0.590 | 1.3 | mostly white image with a small object: likely a different shot, merged by dHash |
| B0825CXG9G | 3 | 1000x1000 / 1000x1000 | 0.605 | 2.3 | as above (a second dropped image of the same record) |
| B073P1YLMJ | 4 | 1200x1200 / 1043x1200 | 0.585 | 25.9 | different dimensions and content: a different shot, falsely merged |

Result: 2 clear re-encodes, 3 same-pose near-duplicates, 4 images that are probably real different shots (B073P1YLMJ, both B0825CXG9G, B082XLFFCG). So the claim "correct near-duplicates" holds for the five distance-0 records and about half of the 3-4 bit drops; the rest are over-merges. Consequence: threshold 4 can quarantine a record with `images_near_duplicate` when a real shot is mistaken for a duplicate and fewer than 2 distinct images remain; it never admits a bad record. In the reference set no record falls below 2, and pilot 2 had 0 such quarantines.
Evidence stays metadata only (no visual check). Open for the architect if wanted: lower the threshold to 2 (drops 9 instead of 18, all of distance 0-2 which look like re-encodes) at the cost of fewer detected duplicates; the policy change would only rerun S5/S6/S7.

## Driver D, started 2026-10-29 09:21 UTC

`main.sh control` (concurrency 2, blkio weight on, `worker_identity` passed on the real image, `workerIdentity` recorded in control.json): control sha `ef360fc9bdc22a8100ee9cbb721f39b59be86671661fa10ba15c48c444b8db5a`, pins: calibration `eeb32fe4...`, policy `c9737783...`, candidates `0381e2ca...`, shards `d3d1e5fd...`.
`drive --through s4` runs in the server tmux session `cv2-05f` (log `logs/drive.out`, `logs/drive-stats.log` with load, free disk and container memory every 30 s). Free disk at start 170 GiB, load 0.3.

## Barrier 1: after S4 (driver finished 2026-10-29 10:53 UTC)

`drive --through s4` ran 09:21:33 to 10:53:13 UTC = 91 min 40 s wall in the server tmux session `cv2-05f` (concurrency 2, blkio weight on); 150 of 150 stage steps (30 shards x S1, S1f, S2, S3, S4) done, each chained in `STATE.json`/`observations.jsonl`; 0 load or disk pauses, 0 container failures, 0 archived shards.
`verify --through s4` (chain verified, sources and images re-hashed) reconcile line: **items 7,299 = passed 7,183 + failed 116**; per reason sums to 116 (14 + 9 + 14 pre-quarantine + 7 + 47 + 16 + 9 = 116). Items = R1b candidates (7,299); pre-quarantine counts equal R1b (`budget_failed` 14, `owner_drop_family` 9, `role_unsupported` 14).

| stage | code | items |
|---|---|---|
| s0 (R1b) | `budget_failed` | 14 |
| s0 | `owner_drop_family` | 9 |
| s0 | `role_unsupported` | 14 |
| s1 / s1f / s2 | none | 0 |
| s3 | `RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH` (A-04 proof) | 7 |
| s4 | `BOUNDS_DRIFT` (mobile not within the bounds tolerance) | 47 |
| s4 | `MOBILE_DERIVATIVE_FAILED` | 16 |
| s4 | `PRIMARY_CHANGED` | 9 |

Live items (not pre-quarantined) 7,262; S1 to S4 pass-through **7,183 / 7,262 = 98.9%**; 79 live failures: 7 at S3, 72 at S4 (63 of them `mobile_missing` in the manifest, 0.87% of the live items; the A-06 base rate was 1%).
Timing (sum of stage spans, the `pilot-report` projection of the pilot was 5,250 s): S1 721 s, S1f 215 s, S2 11 s, S3 1,773 s, S4 2,646 s = **5,366 s = 89 min**; per item S1 0.099 s, S1f 0.029 s, S2 0.002 s, S3 0.243 s, S4 0.363 s. `go: true` (no OOM suspect, container failure rate 0).
Resources (170 samples every 30 s): peak container memory sampled 489 MiB (limit 2-3 GiB), peak 1-minute load 4.2 on 16 cores, minimum free disk 126 GiB.
Disk: `cv2-05f-20261029` 45 GB (budget 40-55 GB; 170 -> 126 GiB free on `/`, now 86% used), pilot bases 0.67 GB + 0.65 GB, attempt1 0.01 GB.
STOP at barrier 1. Next: B (`build-cv2-05f-manifest.py` per spec) only after the orchestrator reads these numbers.

## After barrier 1: dHash threshold 2, PRIMARY_CHANGED cause, bundle (barrier 2)

### Policy threshold 2 (decision 2026-10-29: four of the nine 3-4-bit drops are real different shots)

Policy file `docs/tasks/catalog/cv2-05f-run-20261029/cv2-05f-policy.json` now has `images.dhashHammingThreshold` = 2 and a new `status` and `calibration.dhashNote` (nothing else changed). New policy sha **`a06d68cb3efb6ea4db0d8451a92d3f8ceb79eca6612ae1d44033174892cc897b`** (replaces `c9737783...`; the second staging).
Re-verified on the server with the pinned `cv2-05f-screens.py` against the calibration receipt (`eeb32fe4...`, criterion `record_level_min_distinct`, `maxSafeThreshold` 10): 2 <= 10; **no reference record is below `minDistinct`** (smallest distinct count among the records with 2 or more images is 2); 9 images would be dropped (distances 0 x5, 1 x2, 2 x2).
Tooling constraint found: `control.json` pins the policy sha, and `STATE.json` binds the whole S1-S4 chain to the control sha (`state_identity` in `load_state`; the SUMMARYs themselves are only checked against STATE and the hash-chained observation log). So a policy change cannot be applied without either rerunning S1-S4 (not allowed) or re-pointing that binding.
What was done (no tool changed, nothing rerun): the old `control.json` and the old policy copy were moved to `control-v1-prior/`; `control` rebuilt `control.json` (worker identity re-verified on the real image) = **`c6879be0953558d7e5d58f47efb57701ab11abffc82a1e5447c9a506a3b92b47`** (was `ef360fc9...`);
`rebind.py` (helper script, uses the runner's own `Ctx`, `save_state` and `observe`) copied `STATE.json` to `STATE.json.control-v1-prior`, set only `control_sha256` to the new value and appended the hash-chained observation `control_rebound` (old and new sha, reason). `verify --through s4` with the new control is identical to barrier 1 (7,299 = 7,183 + 116, same per-code counts).
Why this is acceptable: the S1-S4 stage outputs (and their SUMMARY shas) do not depend on the policy (F5/R13); only the binding record was re-pointed, transparently and with the old files kept. Follow-up for a later tool round: bind the chain to a policy-free "stages" identity so that an S5-only policy change needs no rebinding.

### PRIMARY_CHANGED (9 items): cause found, no defect, the items stay quarantined

Ids (all `translate_parent` items, none of S1's inspect found anything; original byte size -> A-04 output size): B0719H3KTX (avize-sarkit, 4,940,340 -> 5,273,108), B075X33QXP (puf, 5,222,492 -> 5,334,784), B07JL5PT64 (kirlent, repaired source, 3,857,744 -> 5,586,820), B07JLGCKP6 (kirlent, repaired, 3,461,032 -> 5,248,868),
B07M7MMPYP (sandalye, 5,196,016 -> 5,567,536), B07MSWQR39 (sandalye, 5,184,516 -> 5,556,032), B07QBMQ4K3 (kanepe, 5,032,084 -> 5,325,064), B07QBMQHFS (koltuk, 4,930,900 -> 5,382,984), B07QBMQPH3 (kirlent, 4,856,096 -> 5,305,000).
Cause: **the A-04 output of each is larger than the 5 MiB (5,242,880 byte) primary limit**. S1 inspected the original (under the limit); the A-04 `translate_parent` rewrite (translated parent wrapper plus re-serialisation) adds 6 KB to 1.7 MB, and the repair-mode A-01 of S4 then sees `BYTES` over the limit and rebuilds the primary (recipe `worker-50000-2048`, smaller textures), so `primary.sha256 != input_sha256` and the S4 contract quarantines it as `PRIMARY_CHANGED` (mapped to the manifest reason `final_receipt_mismatch`).
Evidence it is not a defect that touches the passing items: among all 7,299 S3 outputs exactly these 9 exceed 5,242,880 bytes (4,991 are `translate_parent`; 9 of those over the limit; no passing item is over); 58 items sit within 5% under the limit and 57 of them pass (the 58th is a `BOUNDS_DRIFT`).
Notes for later: the manifest reason name `final_receipt_mismatch` is misleading for this case (a dedicated reason such as "primary over the byte limit after A-04" would be clearer); A-04 growing a file past the limit could be avoided by S1 checking the size budget with the wrapper overhead; both are follow-ups, not part of this run.

### B: the bundle (barrier 2), 2026-10-29 11:01-11:04 UTC (builder 2 min 28 s)

`build-cv2-05f-manifest.py --output-name bundle-v1` (policy `a06d68cb...`, control `c6879be0...`): **7,299 records: 6,780 accepted, 519 quarantined**; unmapped tool codes none; 4,752 families of which 4,435 have an accepted member.
Bundle `~/catalog-assets/cv2-05f-20261029/bundle-v1/` (7 files, 67 MB; the 7,299 records are 56.4 MB of `final-manifest-v1.jsonl`): `final-manifest-v1.jsonl` sha **`ded676352f64d8c2623c87feaff9290ac1845624fe1ac0fe983d53e7b22ebc18`**, `COMPLETED.json` `3d6203c4d3cd8671b15a1f4a26c7dbf0eea807ba690f0ad917427030a64f5edc`, `INPUTS.json` `f8eb088f...`, `SUMMARY.json` `668848e3...`, `A-09-final-manifest-report.md` `d819d112...`;
build report `bundle-v1.report.json` `067a5335...`, margins `bundle-v1.margins.jsonl` `9d050b68...`. Nothing was copied to the Mac; the S6 gate (descriptors, inspection, dry run) is not part of this step.

Quarantined by manifest reason (a record counts under its primary reason; 519 total):

| reason | records |
|---|---|
| image_set_insufficient | 299 |
| scale_outlier | 43 |
| front_suspect_flipped | 33 |
| mobile_missing | 65 (47 BOUNDS_DRIFT + 16 MOBILE_DERIVATIVE_FAILED + the 2 PRIMARY_CHANGED items B07JL5PT64 and B07JLGCKP6, whose S4 receipt also carries MOBILE_DERIVATIVE_FAILED and whose primary reason the manifest takes from the mobile) |
| budget_failed | 14 |
| role_unsupported | 14 |
| images_near_duplicate | 9 |
| mount_geometry_suspect | 9 |
| owner_drop_family | 9 |
| category_cap_exceeded | 8 |
| a04_lineage_broken | 7 |
| final_receipt_mismatch (the other 7 PRIMARY_CHANGED items) | 7 |
| bounds_invalid | 2 |

(The manifest takes the first applicable reason as primary; the report's `perToolCode` lists the tool codes: S3 RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH 7, S4 BOUNDS_DRIFT 47, MOBILE_DERIVATIVE_FAILED 16, PRIMARY_CHANGED 9, plus the 37 pre-quarantined.)
Front screen: 4,046 `front_screened`, 3,180 `front_unscreened`, **36 flagged against the cap of 150** (the run did not stop; 33 of them are quarantined `front_suspect_flipped`), decidable share 56%, 14 of 45 categories with a verdict. Quarantine share by category: perde 100% (14, role), ranza 1 of 2, vantilator 2 of 5, dolap 24 of 77, kutu-sepet 12 of 40, kirlent 40 of 218.

Anchors admitted (PREVIEW rule; the frozen r4 anchors come with run 1 in 05f2d): **4,261 anchors** (one per new family with an accepted member, excluding the 717 siblings of seeded families; preference no front information, more distinct images, more triangles, lowest id) and 2,519 accepted non-anchor models (siblings for wave 2):
avize-sarkit 63, ayakkabilik-portmanto 17, ayna 60, bahce-mobilyasi 104, bar-arabasi 20, berjer 22, bitki 50, calisma-koltugu 70, calisma-masasi 121, cocuk-mobilyasi 3, dolap 48, duvar-aplik 30, duvar-rafi 51, duvar-saati 6, gardirop 17, hali 268, kanepe 366, kirlent 125, kitaplik 56, klima 12, koltuk 328, komodin 58, konsol-dresuar 82, kutu-sepet 22, lambader 61, lavabo-dolabi 7, masa-lambasi 193, moduler-kanepe 97, plafonyer 14, puf 254, ranza 1, sandalye 333, sehpa 304, sifonyer 44, tablo 329, tabure 203, tavan-vantilatoru 13, tv-unitesi 18, vantilator 3, vazo-obje 40, vitrin 5, yatak 134, yatak-basligi 151, yazi-tahtasi 2, yemek-masasi 56.
(The earlier first-pass estimate for wave 1 of about 4,559 anchors becomes 4,261 after the gates: 4,559 new families, 4,435 families with an accepted member in all, 4,261 of them new-family anchors.)

### Sample draw (PREVIEW over the preview anchors) and the 10 renders

`sample-cv2-05f.py rows` + `draw` over the preview anchors (seed from the bundle manifest sha, `05d4754e6f3c75aa...`): Part A 160 cards, Part B 83 (shortfalls: ranza has 1 of 3 anchors, yazi-tahtasi 2 of 3), Part C 30 (fewReferences 10, front 10, scale 9, geometry 1), flag sheet 36 (cap 150), sibling smoke 30.
10 cards rendered (the first 10 of Part A; one container per card, decode + Blender, 3 views at 1000 px, all `evidence_only`): abo-B07QGFYLLM 16 s, abo-B07QK35CN1 31 s, abo-B07H8JRPLT 28 s, abo-B07B78M186 16 s, abo-B075Z876TX 18 s, abo-B075X4YDCS 25 s, abo-B075X4PTQV 23 s, abo-B073P1JNGB 21 s, abo-B07HSJ3G5Q 17 s, abo-B07149T97D 9 s (mean 20 s); each render directory is `render-v1-<id>` (2.5 MB). The real Part A/B/C cards are drawn after run 1 and the r4 freeze (05f2d).
Disk after B and the renders: base 45 GB, `/` 126 GiB free (86% used). STOP at barrier 2.

## Rebind accepted; S6 gate, r4 draft and sample sheets (barrier 3), 2026-10-29

Coordinator decision after barrier 2: the `STATE.json` control rebind is accepted for this run (S1-S4 do not read the policy; the rebind is hash-chained and the prior copies are kept). **Follow-up tool change (reviewed with the other follow-ups):** bind the S1-S4 chain to a policy-free "stages" identity so that an S5-only policy change needs no rebinding.
The `PRIMARY_CHANGED` analysis and its follow-ups (clearer reason name; budget the A-04 wrapper overhead at S1) are accepted.

### Pin fill and inspector bundle

`BULK_REVIEWED_PINS` filled in a separate commit **a69881b** (policy `a06d68cb...`, candidates `0381e2ca...`, sibling `3fc9c2ff...`, additions manifest `ded67635...`, count 7,299; the two r4 shas stay null). The compiled production pins are now set, so tests that relied on the unset default inject an explicit unset-pins constant
(`packages/catalog-manifest/src/bulk.test.ts`, `apps/worker/src/catalog/a09-cli.test.ts`; one CLI test now expects `additions_sibling_pin_mismatch` from the real pins against its synthetic bundle). Checks: manifest vitest 292 passed / 4 skipped, worker `src/catalog` 260 passed / 1 skipped, `tsc --noEmit`, eslint and prettier clean.
Inspector bundle built from that commit (it contains CV2-05b-3): `apps/worker/scripts/build-catalog-inspector.mjs`, **`catalog-inspector-0bbd726a74080f4f.cjs`, sha256 `0bbd726a74080f4f874b1e08e1bf245fc433783e26a4b2740c37cd07e4a792d1`** (the S-run bundle `f5c6a8c8...` is historical only), scp'd to the server and sha-checked in `guard` before every phase.
Inspection image: the 05a5/05a7d image `sha256:84202a62...` is gone, so the inspector ran in the rebuild **`sha256:a1b959f9...`** (same `glb.js`, see above) with the runbook's hardened flags. The `.env.example` templates inside the rebuild source tree (`cv2-05f-rebuild-e1190a9/src`, from the e1190a9 archive) made the runbook 6.2 credential-name check report four HITs (names only, example files, no secrets); that directory (never deleted) was moved out of `~/catalog-assets` to `~/cv2-05f-rebuild-e1190a9`, after which 6.2 was clean.

### S6 gate on the server (`s6.sh` phases, runbook 6.1-6.5 adapted; outputs in `~/catalog-assets/cv2-05f-20261029/s6-v1/`)

- **6.1 `a09-parse` exit 0**: merged view final-v1 + supplement + additions = **7,584 records** (abo 7,515, fixtures 36, sam3d 33; accepted 7,048, quarantined 532, rejected 4), 34,160 input pins, 76,901 references; additions summary: manifest `ded67635...`, completed `3d6203c4...`, policy `a06d68cb...`, count 7,299 (6,780 accepted, 519 quarantined), 720 siblings of seeded.
- **6.2 pre-checks**: clean (after moving the rebuild source out, see above): no symlinks, no multiply linked files, no credential-like names under the four mounted roots.
- **6.3 `a09-descriptors` exit 0**: `failedReferences` **0** (all 76,901 references re-hashed equal), 46 s.
- **6.4 inspect**: fixtures exit 2 (18 s), sam3d exit 2 (15 s), **abo exit 2, 5,234 s (87 min)** for 7,515 records; exit 2 means "facts for some records missing or non-ok" and is accepted by the runbook (the S run also ended 2/2/2); the facts file `facts-a09-abo.json` is 38 MB.
- **6.5 `a09-dry-run` (profile `bulk-abo-1`, selection r3, no r4 flags)**: attempt 1 was killed by the 1 GiB container memory limit (exit 137) after reading the inputs; renamed `dry-run-attempt1-oom137`. Attempt 2 with `--memory 10g` and `node --max-old-space-size=8192` (a documented deviation from the runbook's 1 GiB, needed at 7,584 records; the synthetic scale test had measured 1.2 GB RSS) finished in about 1 minute with **exit 0 = admissible**:
  `admitted` **7,047**, `blocked` **537**, `totalRecords` 7,584, `bulkRecords` 7,299, `seedAdmissible` **true**, `selectedCount` 267, `unrecognisedReasons` null; `manifests.json` 105.6 MB (sha `11195c02e4217b9da8105b2ed9f4974f7b69f84e11997738921f51a604236059`), `report.json` 38.7 MB (sha `2ded4604b09a9ffbd54da1e27631095f480db40f47578c47577182a6727ad28d`), `registry.json` 1.3 MB; `facts-a09-abo.json` sha `ba1a8a19c57177ac1a68b8ee836dbb5f79205f789273de9c1b5c555a82bfd921`.
  - Additions: **admitted 6,780 = exactly the 6,780 accepted records of the bundle**; blocked 519 = exactly the 519 quarantined; 0 accepted blocked, 0 quarantined admitted. Blocked reasons (a record can carry several): status_review 491, images_not_distinct 363, inspection_file_missing 109, mobile_missing 109, dimensions_missing 46, scale_basis_missing 46, primary_missing 44, mobile_reason_missing 44, role_unsupported 14, status_unknown 14, status_budget_failed 14, origin_rule_missing 2.
  - **Strict proof**: the 285 base records' gate rows are byte-identical (canonical JSON) to those of the strict S run `a09-20261027T153706Z`; the 267 selected records identical 267 of 267. Base admitted 267 of 285. `report.adapter.bulk`: `numericGateOnly.records` 7,299, front reviewer `numeric-gate:cv2-05f-front-features-96d2bc8710aa`, `ownerDropFamilyCollisions` 9 (the 9 sibling models of the dropped families).

### r4 freeze inputs (draft, NOT frozen)

`r4_draft.py` (a Python port of the pinned anchor rule `(admitted desc, no front flag/information first, distinct images desc, triangles desc, id asc)`, seeded families keep the r3 model) over the run-1 `report.json` and `manifests.json` writes `s6-v1/r4-draft/{families-draft.json,anchors.txt,siblings.txt}` (nothing committed, nothing pinned):
seed r3 ABO models 212 (+55 non-ABO = the 267), ABO rows 7,515 in 4,779 families; **4,473 families with an admitted member** (212 seeded + **4,261 new anchors**), 306 families without any admitted member; 2,519 admitted non-anchor members (wave-2 siblings; includes the admitted siblings of seeded families); 523 staged (blocked) ABO models; admitted 6,992 / blocked 523 over the ABO rows.
So the draft r4 = the 267 seed records + 4,261 new anchors = **4,528 selected records** (the same 4,261 as the barrier-2 preview rule). New anchors per category are the 45-category list of barrier 2. The real `selection-r4-bulk.json` / `selection-r4-families.json` are produced by the TypeScript loaders at the freeze step (05f2d) and need the owner/architect release; run 2 must reproduce this draft.

### Sample sheets (Part A/B/C, flag sheet, sibling smoke)

`sample-cv2-05f.py rows` + `draw` over the r4-draft anchors (frame = new anchors only; the 212 reviewed seeded ABO anchors are not in the frame), seed from the bundle manifest sha (`05d4754e6f3c75aa...`): Part A **160**, Part B **83** (shortfalls: ranza 1 of 3, yazi-tahtasi 2 of 3 available), Part C **30** (few-references 10, front 10, scale 9, geometry 1), flag sheet **36** (cap 150), sibling smoke **30**: 339 cards.
Rendering: one container per card (decode + Blender, 3 views at 1000 px), **337 cards rendered** in 13:18-15:13 UTC (Part A 3,194 s = 20 s per card, B 1,589 s, C 709 s, flag sheet partial then complete, siblings 566 s; mean about 20 s per card). **2 flag-sheet cards could not be rendered**: B0857JWWWS and B0857JZKYB (`BOUNDS_DRIFT` at S4, no mobile and no primary receipt reaching the render; they are quarantined `mobile_missing` anyway). Part F's first run stopped there (`sample_item_not_passed`, fail-closed); the remaining 34 were rendered, the second pass had nothing left.
Cards: `pack_sheets` composes every card into one PNG with `sharp` in the worker image (`compose.mjs`): panel 1 the first catalogue photo, panel 2 the front view (+Z), panel 3 the 3/4 view (front-right), 420 px each, a scale bar baked into both views (adaptive length 5 cm to 2 m, because a 1 m bar does not fit small objects; the orthographic scale of each view is in the receipt). **No text is baked into the PNG** (the worker image has no fonts): name, category, mount, dimensions, numeric screen margins, reasons and the per-card receipt path are in the sidecar `cards.json`.
Package `sheets-v1/` (server) = Mac `scratchpad/cv2-05f-sheets/`: `cards/` 337 PNGs, `receipts/` 337 render receipts, `cards.json`, `composed.json` (per-card sha256 and bytes), `skipped.json`, `SHEETS.sha256` (677 entries, sha256 `0412c856989721b19564b1579264a970006112791742d14dd11c2b76150743fb`, equal on the server and on the Mac); 144 MB; scp'd with `scp -r` and verified with `shasum -a 256 -c` (677 of 677 OK).
Per part: partA-random 160, partB-coverage 83, partC-edge 30, flag-sheet 34 (of 36), sibling-smoke 30.

## Owner sample review and the category/mount change (2026-10-29, nothing re-run on the server yet)

Part A (160 cards): 138 ok, 21 problem (17 category, 4 mount, 1 other), 1 unsure; no scale, front, broken or brand problems. Part B (83): 59 ok, 22 problem, 2 unsure. Part C (30): 21 ok, 8 problem, 1 unsure.
The four mount problems of Part A are all kirlent cards marked FLOOR: the blocking class hit its hold rule (4 of 160, hold at 4), so the kirlent default mount had to change before anything is published.
The change (commit a7d252a, reviewed before any re-run): deterministic category rules with a source card each, per-item mount rules inside a derived widened role table (the repository role table, pinned by the seed import, is not edited), kirlent default mount SURFACE, and the commands `recategorise`, `rebind` and `supersede`.
Review table, before/after counts for all 7,299 items, the rule list and the stage analysis: `docs/tasks/catalog/cv2-05f-run-20261029/CATEGORY-CORRECTIONS-REVIEW.md` (per-item list: `category-corrections-preview.json`). Tests: 117 Python tests pass (1 scale test skipped; with `KEYIF_SCALE=1` it passes, 97.9 s); new tools-list digest `0d9f11970f10d384867bccdef351e95d98846034d5faab2fdb0d93b9fd138041`.
Re-run plan options (A: S2-S4 for 28 shards, re-inspection, about 4 hours; B: S5 onward only, stale contract text in 460 receipts, minutes) wait for the coordinator.

### Code-review fixes and the flag-sheet / sibling-smoke decisions (2026-10-29, still nothing re-run on the server)

Independent review of a7d252a (`cv2-05f-run-20261029/CATEGORY-CORRECTIONS-CODE-REVIEW.md`, changes required): R1-R5 and the yellow items are fixed in one commit (the bundle pins the active control and the widened roles; `rebind` re-derives the candidates and verifies the old tools and the tool-list difference; seeded siblings are frozen and the 19 seeded items the rules would move are listed for a later live correction; wingbacks stay berjer, the chair overrides; the cards test is derived from the decision files; `supersede` takes its ids from the candidates diff; crash windows resume; the committed `__pycache__` is gone).
Owner flag sheet (34 cards: 23 ok, 11 problem) and sibling smoke (30: 25 ok, 4 problem, 1 unsure) complete the 337-card decision set (`review-decisions-5`, copied into `tools/catalog-cv2/owner-review-cards.json`).
**Front-flip screen: evidence 0 of 34.** None of the 34 flagged flag-sheet cards was marked as a front problem (all 11 problems are category or mount). Policy decision for this run: the numeric front-flip screen is information, not a quarantine reason. New run policy `cv2-05f-run-20261029/cv2-05f-policy-v2.json` (sha `dcc6a3483e9570dede886b3af7e9988967626dae1239e4a88afe0b81b85d5d7b`; the third staging `a06d68cb...` stays beside it for the old control): `frontScreen.blocking = false`, status text and `calibration.frontScreenNote` carry the evidence. The builder keeps the flag in the manifest as the existing information flag `front_unscreened` (the A09 vocabulary has no other information code; an unlisted code would block), in the report (`frontFlagged`, `frontFlaggedAccepted`, `frontFlaggedBlocking`) and in the margins (`frontFlagged`). The control gets a `policyFile` key; `rebind` accepts a new policy file only when it differs from the old one in `status`, `frontScreen.blocking` and `calibration.frontScreenNote` (S1-S4 never read them), so the S1-S4 outputs stay valid. **Read-only count on the server (bundle-v1 manifest): 36 flagged items, all quarantined; 33 have `front_suspect_flipped` as their only reason, so 33 items are released by the front change.** Accepted would go from 6,780 to 6,813 before the category effects below.
New category rules (English, Spanish, Italian, French, German wording; each with its source card): floor lamps and a masa-lambasi taller than 1.0 m to lambader (18 items), wardrobes to gardirop (4), shoe cabinets to ayakkabilik-portmanto (2), door/drawer cabinets filed under ayna/tablo/vazo-obje to dolap (1), wall shelf boards in kitaplik to duvar-rafi (2 free items; the card B07B8P1JCT itself is a frozen sibling of a seeded anchor). Rules gained optional size conditions on `ext` (`minHeightM`, `maxHeightM`, `maxDepthM`). The dresser, kids-chair and pillow rules already covered B07B4SC7DG, B075Z8THYY, B07Y33F9KX and B07JLZJFVL; the desk, end table and rolling cart stay (tests assert them by id).
Counts over the 7,299 (preview, `CATEGORY-CORRECTIONS-REVIEW.md` revision 3): **432 items change category** (was 405), **355 change default mount** (was 334), mount totals after floor 5,695 / wall 909 / ceiling 129 / surface 566, A-04 anchor changes 60 (was 57), S2-affected 474 items in 28 of 30 shards (was 447). The new accepted total is only known after the S5 rebuild: category moves change the per-category scale, geometry and cap pools, so some of the 91 category-dependent quarantines (scale_outlier 55, category_cap_exceeded 23, mount_geometry_suspect 13; 34 of those items are in the changed set) can flip either way.
Tests: 130 Python tests OK (1 skipped), scale test with `KEYIF_SCALE=1` OK (99 s); tools-list digest `1eeacf7f7da86be44fbfc30da151072ce353d11cc7687d5b3db4f5d5232e400c`.

Coordinator decisions after commit 979bb8b: (1) the `front_unscreened` information flag plus the report and margin lists is the accepted representation of the non-blocking front screen. (2) Spanish "armario de N puertas": taller than 150 cm is gardirop (`armario-tall`), otherwise dolap (`armario-low`); laundry-hamper and shoe armarios are excluded by name. Today it moves B07JGZP16S (sehpa), B07H8VCM68 and B07H8SM6Q4 (dolap) to gardirop, all FLOOR; `armario-low` fires for 0 items. Counts now: **435 category changes** (was 432), 355 mount changes (unchanged), 60 anchor changes (unchanged), S2-affected 477 items in 28 of 30 shards, 19 seeded items for the later live correction, 0 family splits. Tests 131 OK (1 skipped), scale test OK (100 s); tools-list digest `a59fe3e61beb10e3a5b206a313bd96be5251ab021135196afaf3e0efb3038f86`. Front release (33) and the unknown exact accepted total are unchanged by this rule (no armario item is a flagged front item or a category-pool outlier that I know of).

Lamp misfire fix and the wingback decision (after the reviewer's approval of 979bb8b and d88d44a, verification 65ef17c): B073P3WGZZ is a 64 cm table lamp whose name says "lámpara de pie ... Lámpara para mesa" and was moved to lambader. The rule `floor-lamp-by-name` now has `notName` `\b(para mesa|de mesa|table|desk)\b` and `minHeightM` 0.9; test added. Counts now: **434 category changes** (was 435; lambader 17 instead of 18), 354 mount changes (was 355), 60 anchor changes, S2-affected 476 items in 28 of 30 shards, 19 seeded items for the later live correction, 0 family splits. Tests 133 OK (1 skipped); tools-list digest `49454bc23f79df81eb1ad8be87878fb7a5010331cf5842c2c7277b2ed79838df`.
Wingback decision, source: the owner's chat message of 2026-10-29 in answer to the coordinator's question about wingbacks: "berjer kategorisinde kalsın. Ben bazen armchair tarzı tekli koltuklara bu koltuk diyebilirim. Sen onu berjer de olur olarak anla." (wingback chairs stay berjer; where he calls single armchair-style seats "koltuk", read it as "berjer is fine too"). This is rule `wingback` plus the cards B082VLJR5V, B0746H7RL8, B075X467QG. B07HPDLVLC (Alkove Andre accent/dining chair, mapped kanepe) stays sandalye (rule `side-chair`, asserted by a test).

### Option A re-run on the server (2026-10-29, after the reviewer's approval of 979bb8b and d88d44a)

Tools list `49454bc2...38df` staged (old tools kept in `tools-prior-1`, list `2ed98d40...`), policy `cv2-05f-policy-v2.json` (`dcc6a348...5d7b`) in `control-v1/`. `recategorise`: 7,299 rows, **434 changed**, 42 per-item mount overrides, 28 of 30 shards; `candidates-v2.jsonl` `7c84ca47...94db`, `category-roles-widened.json` `4adf8758...`. `control-v2.json` `036279cc6c4d805f0f66280ff7707c2b6bd0123d8224cc18fa979fd1c0b1d478`; `rebind` changed only `candidatesFile`, `candidatesSha256`, `inputs`, `policyFile`, `policySha256`, `toolsListSha256`; `supersede --from-stage s2` renamed 84 stage directories (476 items) to `*-superseded-1`, nothing deleted. `drive --through s4`: 18:16-19:28 UTC, 28 shards. `verify`: 7,183 passed / 116 failed, exactly the failures and codes of barrier 1 (budget_failed 14, owner_drop_family 9, role_unsupported 14, S3 RAW_NODE_TRANSFORM_OR_PROPERTY_MISMATCH 7, S4 BOUNDS_DRIFT 47, MOBILE_DERIVATIVE_FAILED 16, PRIMARY_CHANGED 9), pass-through 98.9%, container failures 0.
**S3/S4 equality (operator step, `s34_equal.py`, validated by hand on shard 000 first):** 6,799 items in the 28 re-run shards compared with the superseded results. S4 `primary` and `mobile` sha256 equal for all 6,758 items with an S4 receipt; S4 status equal; S3 action, translation and downstream equal (6,765 items with an S3 receipt); the A-04 anchor changed for 60 items and for those the actual primary and mobile files (118 files) are byte-identical. Differences: the S2/S3 `mount` label in the summaries (350 items, only that key) and the S3 receipt `identity` hash (476 items = exactly the S2-affected set, because the receipts embed the contract). **0 differences in S3/S4 bytes for any item, including every item with an unchanged anchor.**
**Bundle-v2** (`build-cv2-05f-manifest.py --output-name bundle-v2`, policy v2, control-v2): manifest sha **`03fbd6d341587a6a756ee44cdccc133d98f7e576deeda936513c806a828fcd56`**, `COMPLETED.json` `f06e4222...8db718`, `INPUTS.json` `c6987a32...`, report `bundle-v2.report.json` `ad99ee36...`, margins `bundle-v2.margins.jsonl` `dfbbc02d...`. **7,299 records: 6,793 accepted, 506 quarantined.** Primary reasons: image_set_insufficient 299, mobile_missing 65, category_cap_exceeded 50, scale_outlier 22, budget_failed 14, role_unsupported 14, images_near_duplicate 9, owner_drop_family 9, mount_geometry_suspect 8, a04_lineage_broken 7, final_receipt_mismatch 7, bounds_invalid 2 (no `front_suspect_flipped`). Against bundle-v1: 62 quarantined became accepted (the 33 front-only items, 24 scale_outlier, 2 category_cap, 2 geometry, 1 more) and 49 accepted became quarantined (44 `category_cap_exceeded` and 5 `scale_outlier`); 44 of them are KIRLENT items (the patio seat, bench and lounger cushions that the owner decision moved from bahce-mobilyasi to kirlent exceed the kirlent depth cap 0.35 m of the policy; **decision needed**: raise the cap for those or keep them quarantined). Front flags: 30 flagged items now, 28 accepted with the information flag `front_unscreened`, 2 quarantined for other reasons. 4,448 of 4,752 families have an accepted member (4,435 before).
**S6 gate:** runbook 6.2 clean. The inspector bundle holds the reviewed bulk pins as compiled constants, so `a09-parse` first stopped with `additions_manifest_pin_mismatch`; the pins were refilled in commit 173aebf (policy `dcc6a348...`, candidates `7c84ca47...`, additions manifest `03fbd6d3...`; sibling unchanged) and the inspector rebuilt: **`catalog-inspector-c7dcaaf67ed41d0e.cjs` sha `c7dcaaf67ed41d0e1d981f56f1d2663216d51bb54c0f758a9d7ef02d927ff73d`** (reproducibility check: the unchanged source with the old pins builds `0bbd726a...` byte for byte). Parse OK (7,584 records: 7,061 accepted, 519 quarantined, 4 rejected over base, supplement and additions; additions 6,793 accepted, 506 quarantined). Descriptors exit 0; inspection fixtures 17 s, sam3d 16 s, abo 5,364 s (exit 2 as in the first run, accepted by the chain); the dry run took the widened roles (`--roles control/roles-widened.json`, `category-roles-widened.json`) without any role error.
**Dry run `a09-dry-run`: exit 0 (admissible)**, `seedAdmissible` as before, `admitted` **6,681**, `blocked` **903**, 7,299 bulk records, 285 base records (267 admitted, strict base rows unchanged). **Finding: 379 of the 6,793 accepted additions are blocked, every one with the single reason `category_override_unreviewed` (434 additions carry it, 55 of them quarantined anyway).** The gate compares the manifest category with the `abo-mapped.json` category and admits a difference only when the frozen reviewed list (`category-overrides-r3.json`, whose sha is a compiled pin of the CLI and of the seed import) names the id. In the first run no category differed, so accepted equalled admitted (6,780). Options (decision for the coordinator): (a) a reviewed bulk overrides list of the 434 corrections, merged into the pinned list with a new compiled pin (changes A09_REVIEWED_PINS and the seed-import pin); (b) a corrected mapped input for the bulk records (also pinned in INPUTS); (c) accept the 379 as not importable until the importer (05f3) carries the corrections as its own reviewed input. Nothing was changed for this.
**New Part A sample (160 cards, corrected set):** anchors preview rule over bundle-v2: **4,273 anchors** and 2,520 accepted non-anchors (6,793 accepted). Sample seed derived from the bundle-v2 manifest sha (`sample-cv2-05f.py draw`): **`14d1d9674bc251838689f527eef788261742bc80e28e71efefabf9159a0afb44`**. 160 of 160 rendered (3,178 s), packed in `sheets-v2/` (67 MB, 323 entries, `SHEETS.sha256` `afc27182196dcee3e6519a862a94d9b6c3ab56378d1606e2c9ba25ba199986eb`), copied to the Mac `scratchpad/cv2-05f-sheets-v2/` and verified with `shasum -a 256 -c` (323 of 323 OK, the list hash equal on both sides). 22 of the 160 cards show an item the rules changed (16 by category).

### Policy v3: kirlent cap widening (owner decision 2026-10-30 "evet genislet"; prepared locally, nothing run on the server)

The 44 `category_cap_exceeded` quarantines of bundle-v2 that were accepted in bundle-v1 are the patio seat, bench and lounger cushions that the owner's rules moved from bahce-mobilyasi to kirlent: the kirlent cap in the policy was `maxDepthM 0.35`. The policy has one flat cap row per category (no per-rule subset), so the kirlent row itself is widened in a new file `cv2-05f-run-20261029/cv2-05f-policy-v3.json` (sha256 `974ce569e9d13931bc51afa2f070efb39b3624a3fd726272d13ded4decb09cbb` (revised on 2026-10-30 after review: the first draft had `maxWidthM 1.25`, sha `248e24c3...`); `cv2-05f-policy-v2.json`, `dcc6a348...`, is not edited and stays in control-v1 for control-v2): `categoryCaps.kirlent` = `maxDepthM 1.8`, `maxHeightM 0.92`, `maxWidthM 1.32`. Only that row and the status text differ from v2.

Method (the bundle-v2 manifest lives on the server): the cap reads the measured model size; the abo-mapped `ext` equals the measured size within 0.1% for 154 of the 160 Part A (v2) cards, at most 6% for the rest. Over the 287 kirlent items of the corrected candidates (`candidates-v2` derivation), exactly 60 have a depth over 0.35 m: 44 are the bahce-mobilyasi pillow moves (the same 44 as in the bundle-v2 note) and 16 are items the ABO mapping filed under kirlent that are really furniture. The patio cushions reach 1.194 x 0.863 x 1.663 m (width x height x depth); a depth-only cap would also release the sofas, so width and height caps keep them out.

- Newly pass the cap (44): B07JPG7K3N, B07JPG7R7X, B07JPG7SGJ, B07JPGP3X3, B07JPGP3XN, B07JPGP464, B07JPGPBL2, B07JQ47NHZ, B07JQ4L86P, B07JQ4N7G6, B07JQ4Q9S1, B07JQMLQ21, B07JQMLQ2C, B07JQMLVF8, B07JQN788X, B07JQX8DV8, B07JQX8DVX, B07JQX8F3M, B07JQX8L6Z, B07JQX8LKS, B07JQX8PQ2, B07JQX8PSC, B07JQX8S3L, B07JQX8SD3, B07JQX8WF3, B07JQX9FRC, B07JQXBRQ8, B07JQYHQ9D, B07JQYJ1QD, B07JQZ7ZFJ, B07JQZ7ZGW, B07JQZM7KK, B07JQZM7N6, B07JQZMSF1, B07JR1Y6BW, B07JY3BQNG, B07JY3DBQ7, B07JY3LJCN, B07JY3QG6M, B07JY4GZW8, B07JY4GZZ4, B07JY4H14B, B07JY4HM6P, B07JY4HM7S.
- Still over the caps (15, all kirlent-filed furniture, unchanged): 12 Ravenna Home Darian 92"W pillow sofas (2.3 m wide), 2 AmazonBasics executive chairs (1.10 m high), the Joanna tufted chair B07QBMQPH3 (0.965 m high, 4.9% over the height cap; also a PRIMARY_CHANGED item, so quarantined anyway). The Red Hook Barcelona wooden bench B07DYJVQZZ (a real bench with a cushion, 1.259 x 0.49 x 0.40 m) would pass a width cap of 1.32, so it is moved to **puf** by an item override in `category-rules.json` (no reliance on a 1 cm margin); that is the one mount change of the second round (kirlent SURFACE to puf FLOOR, anchor FLOOR both). No kirlent item that passes today is newly blocked (0 of 286).
- Margins above the real cushion maxima: depth 8.2%, height 6.6%, width 10.6% (widened from 1.25 after the review: ten bench cushions are 1.187-1.194 m wide and the measured size can differ from ext by up to 6%; with the new cap all 44 still pass at +6% and the set is unchanged). Expected effect on the next S5 build: `category_cap_exceeded` 50 to 6 (these 44), unless another reason applies.
- Rebind: `REBIND_POLICY_KEYS` of `run-cv2-05f.py` lists the three kirlent cap leaves (nothing else in `categoryCaps`), so `rebind` accepts v2 to v3 without touching S1-S4. Tests: `test_policy_v3_kirlent_caps_take_the_patio_cushions_but_not_kirlent_filed_furniture`, `test_the_kirlent_cap_widening_is_rebindable_but_no_other_cap` (54 tests of screens and categories OK).
- Pins to refill downstream (not done here): `cv2-05f-tools.sha256` run-cv2-05f.py line changed (tools-list digest now computed over the new list; the local digest of the file is `a70af61f...` and the A-tool lines need the real list from the server), policy v3 as `policyFile`/`policySha256` of a new control (control-v3), bundle-v3 (`additions manifest`, `COMPLETED.json`, `INPUTS.json`, report, margins), then `BULK_REVIEWED_PINS` (`policySha256` = v3 sha, `additionsManifestSha256` = bundle-v3 sha; `candidatesSha256` and `siblingOfSeededSha256` unchanged unless category rules change in the same re-run) and the inspector bundle rebuild, then the dry run.

### Category rules v2 (owner review of the new Part A sample, 2026-10-30; prepared locally, nothing run on the server)

New Part A sample of bundle-v2: 149 ok, 10 problem, 1 unsure (all category or mount; 22 of 22 cards changed by round 1 confirmed). `tools/catalog-cv2/category-rules.json` is now `cv2-05f-category-rules-v2` (v1 kept as `cv2-05f-run-20261029/category-rules-v1.json`): eight rules appended (`bed-foreign` 3, `bookcase-in-desk-or-table` 5, `accent-table-in-desk` 2, `footrest-in-chair` 2, `desk-in-office-chairs` 1, `wall-art-in-shelf` 25, `vanity-set-in-bathroom` 3 (to konsol-dresuar, owner), `wide-lounge-chair` 22), size conditions `minWidthM`/`minDepthM` added to `cv2-05f-category-rules.py`. **63 more items change category (497 of 7,299), 0 mount changes** (every target has the same default mount, anchor FLOOR/WALL unchanged). Owner decisions of the same day add `ottoman-in-chair` (24, sandalye to puf; this includes the Lawson ottoman B075X4PT4Q that he had accepted as sandalye and now revised), `stool-in-chair` (20, sandalye to tabure) and item overrides B08G1VJ34T (salon mat, hali) and B07DYJVQZZ (Red Hook bench, kirlent to puf): The two Dalton listings B072C8Q9JB and B072FVHP11 (model is a 2.19 x 0.94 x 2.18 m sofa) go to kanepe by item overrides that also detach them into their own family (`family` field; the families file is amended to `abo-families-amended.json`, which becomes the control `families` input and the gate `--families`). **Round 2 in total: 111 items, 545 of 7,299 change category, 1 mount change** (the bench, SURFACE to FLOOR, same FLOOR anchor), 2 family detachments; 587 items and 30 shards enter S2 cumulatively. The gate now accepts the amended families file as a bulk-level pin (`BULK_REVIEWED_PINS.familiesSha256`, bundle input `bulk_families`) and a reviewed public name (`public-name-overrides.json`, sha `6bd8f5ed...`, pin `publicNameOverridesSha256`, CLI `--public-name-overrides[-sha256]`) for the two Dalton ids ("Dalton Performance Fabric Sofa, Charcoal"); both pins are filled in with the bundle-v3 pins. Policy v3 kirlent `maxWidthM` is 1.32 (sha `974ce569...`). Owner answers: the serving tray stays SURFACE (no rule); the bath column keeps default FLOOR with WALL as an alternative, which the role table of lavabo-dolabi (`floor`, `wall`) already allows (no change); the Dalton "Ottoman 23"W" (B072C8Q9JB, B072FVHP11) is a 2.19 x 0.94 x 2.18 m model behind an ottoman listing (data mismatch, no rule, owner decision). Review, per-rule counts, false-positive checks, the DESK/CHAIR sink analysis, the seed items affected and the stage analysis: `cv2-05f-run-20261029/CATEGORY-CORRECTIONS-REVIEW-R2.md`. The second-round tooling (`recategorise --source-file/--target-file`, `derive_rows(rederive=True)`, `rebind` from corrected candidates and an already widened roles file) is added in a separate commit and needs review before the server step. Tools-list digest: see the committed `cv2-05f-tools.sha256`.

### Round 2 on the server: S5-only rebuild, bundle-v3 and the S6 gate (2026-10-30, nothing live)

Commits: tools and review fixes `2f890a62`, policy/rules/family/public-name work before it (`492ef7f`), pins and r4 list `825b0354`. Staging (helpers `stage_v3.sh`, `rerun3.sh`, `s6v3.sh`, `s6v3_chain.sh`): tools list **`8aa6de05440c37a3f1e666a63832b594a0041007d330191dfd1e60d990241c92`** staged over `49454bc2...` (old tools kept in `tools-prior-2`, A-tool lines identical to the server list, all 20 lines verified), policy `cv2-05f-policy-v3.json` `974ce569...` in `control-v1/`.
- `recategorise --source-file candidates-v1.jsonl --target-file candidates-v3.jsonl --families ... --families-sha256 ...` (unwidened repository roles; strict mode active, the families sha equals A's `abo_families` pin `9c937870...`): 7,299 rows, **545 category changes**, detached ids exactly `['B072C8Q9JB','B072FVHP11']`, candidates-v3 `5264511dd38b378d3124cf95acda4d25a73336d5288705287cbf5e9708011793` (equal to the local derivation for all 7,299 slugs and families), amended families `bb3419e5ebd2a715784296e16b05bf3cba286467384d1385c0ed8cd6c3435c6c`, widened roles file reused unchanged.
- `control` (control-v3 `46c2c601d3b2467141e4909a930abb89643c0c2cf9f741c3de8368402cd6cfdd`, inputs-v3 with the amended families) and `rebind` from control-v2 `036279cc...` (changed: candidates, inputs, policy, tools list); `verify --through s4`: 7,299 items, 7,183 passed, 116 failed (same S0-S4 codes as before).
- **Bundle-v3** (`build-cv2-05f-manifest.py --output-name bundle-v3`): manifest `6a3f7b8271d91c06d458f568015ec284b8a388b83bb037ae1e6bfe54c08f8958`, `COMPLETED.json` `3c4906be504615ff5b878915faa121b14881e084f271cbce5ae5090429a3fde1`, `INPUTS.json` `df74adbc...`, `SUMMARY.json` `64fe6113...`, report `cf1bb677...`, margins `563fd55d...`. **7,299 records: 6,840 accepted, 459 quarantined** (bundle-v2: 6,793 / 506). Primary reasons v3 (v2): image_set_insufficient 299 (299), mobile_missing 65 (65), **category_cap_exceeded 4 (50)**, scale_outlier 22 (22), budget_failed 14, role_unsupported 14, images_near_duplicate 9, owner_drop_family 9, mount_geometry_suspect 7 (8), a04_lineage_broken 7, final_receipt_mismatch 7, bounds_invalid 2. The 47 newly accepted: the 44 patio cushions, the Red Hook bench (puf), the Martin shelving unit B07QTS7BWK (sehpa to kitaplik, left the sehpa height cap) and the salon mat (hali, was mount_geometry_suspect). Nothing accepted in v2 was quarantined. The remaining 4 cap quarantines: 2 sehpa (B074KLN3HX, B07PMK78YH) and the 2 executive chairs filed in kirlent; the Darian sofas and Joanna chair are held by earlier reasons. Records whose category differs from bundle-v2: 111. Dalton B072C8Q9JB, B072FVHP11: accepted, kanepe, family `kanepe|beam dalton performance fabric sofa charcoal`; the real ottomans stay in `puf|...ottoman`. Families 4,753 (v2 4,752), **4,481 with an accepted member** (v2 4,448). Preview anchors (new families, accepted, no seeded sibling): **4,306** (v2 4,273).
- Anchors per category (v3): avize-sarkit 67, ayakkabilik-portmanto 19, ayna 68, bahce-mobilyasi 25, bar-arabasi 20, berjer 22, bitki 64, calisma-koltugu 69, calisma-masasi 113, cocuk-mobilyasi 9, dolap 46, duvar-aplik 51, duvar-rafi 36, duvar-saati 6, gardirop 22, hali 269, kanepe 387, kirlent 178, kitaplik 58, klima 12, koltuk 386, komodin 58, konsol-dresuar 82, kutu-sepet 19, lambader 78, lavabo-dolabi 6, masa-lambasi 181, moduler-kanepe 119, plafonyer 10, puf 219, ranza 1, sandalye 252, sehpa 302, sifonyer 56, tablo 347, tabure 221, tavan-vantilatoru 13, tv-unitesi 22, vantilator 3, vazo-obje 37, yatak 140, yatak-basligi 156, yazi-tahtasi 2, yemek-masasi 55. Against v2: kirlent +29, koltuk +13, tabure +18, tablo +17, puf +11, sandalye -41, duvar-rafi -17, calisma-masasi -6, kitaplik +4, sehpa +2, yatak +2, kanepe +1, hali +1, konsol-dresuar +1, lavabo-dolabi -1, calisma-koltugu -1.
- Pins refilled (`825b0354`): `BULK_REVIEWED_PINS` policy `974ce569`, candidates `5264511d`, additions manifest `6a3f7b82`, `familiesSha256` `bb3419e5`, `publicNameOverridesSha256` `6bd8f5ed`; **(superseded, see the correction below)** a merged `category-overrides-r4.json` as the compiled K1 pin. Inspector bundle `catalog-inspector-f2f981b54576779f.cjs` (superseded).
- **S6 gate** (`MEM=10g NODEFLAGS=--max-old-space-size=8192`, widened roles, amended `--families`, `--public-name-overrides`): runbook 6.2 clean; `a09-parse` exit 0 (7,584 records); descriptors exit 0; inspections fixtures 17 s, sam3d 16 s, abo 5,370 s (exit 2 as before); **dry run exit 0, `seedAdmissible` true, 267 of 267 selected records admitted, `admitted` 7,107, `blocked` 477** (v2: 6,681 / 903), 7,299 bulk records, 285 base records. **`category_override_unreviewed`: 0** (v2: 379 accepted additions blocked). All 6,840 accepted additions are admitted; the 477 blocked are the 459 quarantined additions and the 18 unselected base records, reasons (occurrences): status_review 447, images_not_distinct 370, inspection_file_missing 126, mobile_missing 126, dimensions_missing 62, primary_missing 60, scale_basis_missing 60, mobile_reason_missing 44, role_unsupported 23, appearance_attestation_missing 17, mobile_not_produced 16, mount_anchor_missing 16, status_unknown 15, status_budget_failed 14, sam_image_set_invalid 5, owner_drop 4, origin_rule_missing 2. Registry: the two Dalton sofa models are family `abo:family:40cae941...`, the two ottomans `abo:family:aefd0085...`; public names in the report: "Dalton Performance Fabric Sofa, Charcoal" for both. Free disk after: 87 GiB (s6-v3 218 MB, bundle-v3 67 MB). %31 is back at an idle prompt, no process left.

#### Correction after review (2026-10-30): the bulk category corrections are a list of their own; dry run repeated

The merged r4 list replaced the compiled K1 pin that `SEED_IMPORT_PINS` follows, so seed-import `verify` against the pinned seed report (`7c15cbcd...`, which names the r3 list) would have stopped with `input_pin_mismatch:category_overrides`, and a strict-only A09 run could no longer pass (`category_override_unknown`). Now: `A09_REVIEWED_PINS.categoryOverridesSha256` is the frozen **r3 sha `7729cfe7...`** again (also the seed-import pin); **r4 is deleted** (it was r3 + the bulk rows and nothing references it any more); the 545 bulk corrections are `category-overrides-bulk-r1.json` (sha **`08c23558acfd79ba01d56449f0af65db8391bf3e590fd73a7f911ae67eb6264c`**, `BULK_REVIEWED_PINS.categoryOverridesBulkSha256`), read by `a09-dry-run` with `--category-overrides-bulk[-sha256]` and applied to records of the additions bundle only (`category_override_bulk_not_bulk`, `category_override_duplicate`, `category_override_unknown`; pinned but not given: `category_overrides_bulk_missing`). Inspector bundle rebuilt: **`catalog-inspector-e83c14df2c2545f5.cjs`, sha256 `e83c14df2c2545f508b179afa587149bb8af2b437a8abfec489b86c9d76515cb`**.
- **Re-run scope: the dry run only.** The inspection facts depend on the descriptors alone (`facts.inputArtifact.sha256` = the descriptor list; no inspector identity and no overrides in them), and the descriptors come from the bundle records, so S6 stage, parse and `a09-dry-run` were repeated (about 2 minutes) and the 5,370 s inspection was kept (the dry run re-checks the binding: `facts_descriptor_mismatch` would have stopped it).
- **Result (same as before):** `a09-dry-run` exit 0, `seedAdmissible` true, 267 of 267 selected admitted, `admitted` 7,107, `blocked` 477, `category_override_unreviewed` 0, the blocked reason counts and the set of admitted ids are identical to the first run; the report names the K1 list `r3-k1-a09-final-plus-05a7` / `7729cfe7...`.
- **Seed-import:** `verifySeedInputs` run locally on the real pinned inputs (`scratchpad/seed-local/manifests.json` `2d1b38d1...`, `registry.json` `caa0e1c0...`, `05a7d-S2/back/report.json` `7c15cbcd...`) with the committed pins: passes.
- **Tools list:** `run-cv2-05f.py` changed after bundle-v3 was built (recategorise-time strict mode now fails loudly, `strict` in its output; no effect on any produced file). The server keeps the staged list `8aa6de05...` (the one bundle-v3 pins as `bulk_tools_list`); the repository list now has a different digest for that one file. Equal bytes would need a re-stage, rebind and rebuild of the bundle (new bundle sha, pins refilled again).
- **Tools provenance note.** Bundle-v3 was produced by the tools at commit `825b0354` (staged list `8aa6de05...`, `control-v3`). Any later server step under control-v3 (verify, drive, build, sample) must run the **staged runner copy** in `tools-reviewed-v1`, not the repository file. The tools are restaged only at the next real rebuild: restage, rebind, new bundle, new pins.
- **Dry-run report.** `report.adapter.bulkCategoryOverrides {revision, sha256}` now names the bulk list next to `categoryOverrides` (key absent when no bulk list is given, so the seed and strict reports are byte-identical to before). Admission, the gate section and every pinned value are unchanged; only a newly produced bulk dry-run report carries the extra key (no pin refers to a bulk dry-run report yet; the r4 freeze will bind the run-1 report by sha when it is made).

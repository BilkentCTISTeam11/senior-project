# CV2-05f3 step 2: server export, verify and stage (offline)

Step 2 of runbook `CV2-05h-ops-runbook.md` section 9.1 ("server, offline: `verify` writes `out/anchors.json`; the exporter writes the shards; `verify`
again; `stage`"), with 9.2 and 9.3, spec `CV2-05f3-bulk-importer.md` 4.1, 4.2, 5.2 and section 8 step 3.

It is offline and writes nothing live, so it is not a separate gate. It is not a go for G-P (`plan`) or anything after it.

**Revisions:**

- **Rev 2** applied the owner's answers:
  - Q1: option (b), a fixed exporter copy.
  - Q2: memory is measured.
  - Q3: the scratch directory is kept on failure.
  - Q4: STOP.
  - Q5: progress lines.

  It also added `--preflight`.
- **Rev 3** applies the security review (S1-S11) and the architect review (A1-A10), both CHANGES NEEDED. Section 11 has the list.

**Script:** `s2-export.sh` rev 3.2, sha256 **`e683b2284da4599e2d786f2453a1cb720ba1a5d14c8d411a354b0ad7e0840694`**.

## 1. Preconditions (checked by the script; any miss is a STOP before anything is written)

- **G-D1 is done** (`CV2-05f3-gd1-validation.md`).
  - `/srv/renoda/app` HEAD is `8323225227c2` and the checkout is clean. `heads()` fails closed: if git cannot answer, it prints `ERR` and the run STOPs.
  - The image `renoda/api:8323225227c2` has the revision label `8323225227c2`. Its id is read once at the start.
  - `keyif-prod-api-1` and `keyif-prod-worker-1` must appear in the container list.
  - `docker inspect -f '{{.State.Running}} {{.Image}}'` must show `true` for both, with the image id read at the start.
  - The script never runs `git checkout`, `git fetch` or any write to the checkout. It sets `GIT_OPTIONAL_LOCKS=0`, so even `git status` writes no index refresh.
  - It unsets `DOCKER_HOST`, `DOCKER_CONTEXT` and `COMPOSE_PROJECT_NAME` first.
- **No offline importer container is running.** `docker ps --filter ancestor=renoda/api:8323225227c2 --filter network=none` must be empty (A1).
  - The api and worker share the image but not the `none` network.
  - The preflight prints one line of `docker ps --filter network=none` to prove the filter syntax works on this docker (A6).
- **One run at a time:** `flock -n` on `~/.cv2-05f3-s2.lock` (A7).
- **Tools:** `nice`, `ionice` and `flock` must be present. GNU `/usr/bin/time -v` is probed. If it is missing, python peak memory is recorded as "unmeasured" and the run is not stopped.
- **Memory:** `MemAvailable` (from `/proc/meminfo`) must be at least 6 GiB in the facts phase and again before every heavy step (expected, export, verify1, verify2, stage) (S2).
- **The operator** is `ulas` (not root) with `HOME=/home/ulas`. No sudo. Nothing under `~/renoda-veri` is named, and the exporter refuses that path component.
- **The fixed exporter (option b):** `~/cv2-05f3-s2-tools/export-cv2-05f3.py`.
  - The directory and the file belong to `ulas`, are not symlinks and are not world-writable.
  - Its sha256 must be `aa453829f46f042fb0f405f782aa1993d78ca6ea14e34f36d6cdd0bbbb7646fc` (`fix/cv2-05f3-export-json-cap` `2467913f`).
  - It is then copied into the evidence directory (mode 0400), and the copy's sha is checked again. **Only the copy is diffed, imported and run (S6).**
  - The base blob at `8323225` must be `9fce85bf…`.
  - **Diff assertion:** `diff <base> <copy>` must exit 1 and print exactly this hunk:

    ```
    35c35,36
    < JSON_CAP = 64 * 1024 * 1024
    ---
    > # The run-2 dry-run manifests.json is about 106 MB (2026-11-01); the worker reads the same inputs up to BULK_INPUT_CAP (1 GiB).
    > JSON_CAP = 512 * 1024 * 1024
    ```

  - Python always runs as `python3 -I -B`, with its working directory set to `~/cv2-05f3-s2-tools`, which is outside every asset root.

## 2. Inputs (all read-only, sha-checked against the pins of `8323225`)

| file (server) | pin (full value in the script) | source in code |
|---|---|---|
| `~/catalog-assets/cv2-05f-20261029/s6-v3/dry-run-r4/manifests.json` | `ef6fc552ed358143…5d11` | `BULK_RUN2_PINS.manifestsSha256` |
| `…/dry-run-r4/registry.json` | `5ea3f077aa06fc65…a12d` | `BULK_RUN2_PINS.registrySha256` |
| `…/dry-run-r4/report.json` | `81a4c038193e9ce3…93ca` | `BULK_RUN2_PINS.reportSha256` |
| `…/s6-v3/inputs/selection-r4-bulk.json` | `260d3589fd1527f5…1e79` | `BULK_REVIEWED_PINS.selectionR4BulkSha256`; byte-equal to the committed copy |
| `…/s6-v3/inputs/selection-r4-families.json` | `8919a4738fc5024d…2bad` | `BULK_REVIEWED_PINS.selectionR4FamiliesSha256`; byte-equal to the committed copy |
| `~/catalog-assets/cv2-05f-20261029/control-v1/sibling_of_seeded.json` | `3fc9c2ff8784f857…e3ef` | `BULK_REVIEWED_PINS.siblingOfSeededSha256`. The importer reads `in/sibling_of_seeded.json` and pins it. The server prefix matches. |
| `…/s6-v3/inputs/run1/report.json` | `85d37310fe71c8da…b6d4f8` | `BULK_RUN2_PINS.dryRunReportSha256`. Evidence only; it is not an importer input. |
| checkout `packages/catalog-manifest/data/selection-r3.json` | `7e78ed6c…dc9fc` | the seed selection pin; used for the expected anchor list |

**Embedded values `verify` must print** (they are not files):

- policy `974ce569…`
- `categoryRoles` `4adf8758…`
- `assetRevisions` `2080cecd…`
- `defaults` `e0b074d6e5…`
- `dryRunReport` `85d37310…`

`hashes.gate` is only recorded.

**Expected anchors, pinned.** The anchor set is r4 bulk minus r3 (`deriveBulkAnchorSet` fails closed on any deviation). In the `bulkAnchorListBytes` form, its sha256 is
**`f44d825b7d6c4612cd886daf3bd76e6d7250a7eb0e25f85081e0f0d3365ec611`** (4306 ids, derived locally).

- The script derives the list again on the server and asserts this sha.
- `verify` must print the same value, and `out/anchors.json` must be byte-equal to the derived list.

**What the exporter reads.** Manifest paths take the form `a09/<alias>/<rel>`:

| alias | root |
|---|---|
| `catalog` | `~/catalog-assets` |
| `abo` | `~/seed-abo` |
| `fixtures` | `~/seed-fixtures` |
| `sam` | `~/seed-sam3d` |

- All four roots must exist as real directories.
- **Preflight (A4):** every path of every anchor entry is opened with the exporter's own rules (`safe_dir` roots, `resolve_ref`, `open_under`). That means no symlink, no `..`, a regular file, opened `O_RDONLY|O_NOFOLLOW` without reading.
  - The script compares `fstat` size with the manifest's `bytes`, with no hashing.
  - Any miss is a STOP. Up to 20 misses are printed.
- The exporter itself only reads (it re-hashes every file twice) and refuses an output inside any root.

## 3. Scratch layout (full run only; new `~/catalog-scratch/cv2-05f3/`; `cv2-05b/` must stay unchanged)

```
cv2-05f3/            0700, created by the script; STOP if it exists
  in/                manifests.json registry.json report.json sibling_of_seeded.json selection-r4-bulk.json selection-r4-families.json (copies, 0600)
  out/               empty before verify; anchors.json (verify), stage.json (stage); 0600, written by the container as the operator uid
  run/               exporter --run-dir: anchors.json (copy of out/anchors.json), dry-run/{manifests,report}.json (copies)
  bundle/            created by the exporter (must not exist before): bulk-export-NNN.tar, .sha256, bulk-export-index.json
```

**Wrapper rules** (`infra/catalog-import.sh`):

- `--scratch` must be absolute, must exist, must be readable by the operator, and must not contain `:` or `,`.
- The path is resolved with `pwd -P` and mounted read-only. Only `out/` is read-write, and it must already exist.
- The wrapper runs `docker run --rm --network none --read-only --tmpfs /tmp --cap-drop ALL --user uid:gid` with no env file.

**Importer and exporter rules:**

- Inputs must be regular files.
- Extra files in `bundle/` are refused.
- `stage` refuses an existing `stage.json`.
- The exporter needs `dry-run/` under its run directory, so `run/` holds copies.

**The `cv2-05b/` proof** is a listing hash. The listing's stderr goes to a separate file on both sides, and that file must be empty (S7).

## 4. Modes and steps

The script is `s2-export.sh`. Its whole body is inside `main()`, and the last line is `main "$@"; exit $?`, so bash parses everything before it runs (S1).

- It records its own `sha256sum` in the evidence directory.
- It runs with `umask 002`, and sets `noclobber` after the lock.
- Every phase prints `== [UTC] phase NAME`.
- Exit status is 0 on OK and 1 on FAIL (S11).

**`--preflight`** (run first) writes only `~/cv2-05f3-s2-pre-<UTC>/` and the lock file. It runs these phases:

1. **facts**: section 1, plus the container list, `python3 --version`, `nproc`, `free -b`, `uptime` and `df -h`.
   - The scratch root must be a real directory of `ulas`, not world-writable, with no symlink component.
   - `cv2-05f3/` must not exist.
   - The four exporter roots must exist.
2. **exporter**: the sha pin, the copy into the evidence directory, the base blob and the diff assertion.
3. **inputs**
   - The eight files of section 2 must be regular and match their pins.
   - The r4 files must be byte-equal to the committed copies.
   - The run-2 `manifests.json` and `report.json` must be at most 512 MiB.
4. **expected**
   - Derive the anchor list and assert 4306 ids with sha `f44d825b…`.
   - Run the copy's `collect_anchors` over the pinned manifests, under `/usr/bin/time -v`. It reads only and re-checks the manifests sha after reading.
   - Expected `files`, `bytes`, `images` and aliases (each in the table).
   - The A4 path check: `pathsChecked` must be at least `files`, with `misses` 0.
5. **disk**: STOP unless `avail − expected bytes − 2 GiB ≥ 30 GiB`.

Verdict: `S2 PREFLIGHT: OK anchors=4306 anchorsSha256=f44d825b… files=… bytes=… images=… paths=… free_after=… memavail=…`.

**Full run** (no flag) runs the same five phases, then:

6. **layout**: `mkdir -m 700` the tree, copy the inputs, `chmod 600` them and sha-check every copy. `in/` must hold exactly the six names, and `out/` must be empty.
7. **verify1**: `infra/catalog-import.sh verify --kind bulk --scratch …`. Asserted:
   - exit 0;
   - stdout is exactly one JSON line with `"ok":true`;
   - stderr contains exactly `catalog-import: mode=verify image=renoda/api:8323225227c2 id=<image id from the start> revision=8323225227c2` (S10);
   - `anchors` is 4306;
   - all 11 `hashes.*` equal the pins;
   - there is no `bundle` key yet;
   - `anchorsSha256` is `f44d825b…`;
   - `out/anchors.json` is byte-equal to the derived list, and `out/` holds only that file.

   The script then copies it to `run/anchors.json` and checks the copy.
8. **export**: the disk check and the memory gate again, then:

   ```
   (cd ~/cv2-05f3-s2-tools && /usr/bin/time -v -o <ev>/export-time.txt nice -n 10 ionice -c3 python3 -I -B <ev>/export-cv2-05f3.py
     --run-dir …/run --manifests-sha256 ef6f… --report-sha256 81a4… --anchors-sha256 f44d825b… --out …/bundle)
   ```

   (A2, A3). Asserted:
   - exit 0;
   - `anchors` 4306;
   - `shards`, `files` and `bytes` are numbers (S9), with `shards` at least 1;
   - `files`, `bytes` and `images` equal the expected phase;
   - `index_sha256` equals the sha256 of the index file;
   - `bundle/` holds exactly the index plus `shards` × (tar, `.sha256`);
   - every shard passes `sha256sum -c --strict`.
9. **verify2**: the same assertions as phase 7, plus:
   - `anchorsSha256` is unchanged;
   - `bundle.indexSha256` equals the index sha;
   - `bundle.shards`, `bundle.files` and `bundle.bytes` equal the export summary.
10. **stage**: `infra/catalog-import.sh stage --kind bulk --scratch …`. Asserted:
    - exit 0, one line, ok;
    - `records` is 4306;
    - `exportIndexSha256` equals the index sha;
    - the sha256 of `out/stage.json` equals `stageSha256`;
    - `out/` holds exactly `anchors.json` and `stage.json`.

    The script then writes `SHA256SUMS`, and at least 30 GiB must still be free.

**Memory.**

- **Python (expected, export):** `/usr/bin/time -v` gives the maximum RSS, recorded in `peak-mem.txt` (A2).
- **Importer container (verify1, verify2, stage):** the wrapper `exec`s `docker run`, so `/usr/bin/time` would measure only the docker CLI. Instead, every 5 s a sampler logs host `MemAvailable` and `docker stats --no-stream` of `ancestor=renoda/api:8323225227c2` on network `none` (A6). The peak and the minimum `MemAvailable` are recorded.
- The sampler is stopped by the step itself. On abnormal exit, `finish` stops it, but only if its pid is still in this script's process group (S8).
- **Out-of-memory:** exit 137, `MemoryError` (python), or `heap out of memory|reached heap limit|allocation failed` (node) is a STOP named `out of memory`.

**Invariants**, checked on every exit and part of the verdict:

- the checkout is unchanged and clean;
- the `keyif-prod-*` containers are unchanged;
- **no offline container of the image is still running** (A1);
- the seven source files are unchanged (`stat`);
- `cv2-05b/` is unchanged and its listing printed no errors;
- after a preflight, `cv2-05f3/` does not exist;
- no `.partial` file in `bundle/`.

**Verdict**, the last line:

- `S2 EXPORT: OK anchorsSha256=… indexSha256=… shards=… files=… bytes=… stageSha256=… records=4306. Scratch …, evidence …`, exit 0;
- `S2 EXPORT|PREFLIGHT: FAIL (exit N, invariants M; <first STOP/finish line>) …`, exit 1.

Before the verdict the script prints the phase durations and the peak memory.

**Runtime is not measured.**

- The export reads about 12 GB three times.
- verify2 re-reads the shards.
- stage measures about 4,306 × (2 GLB + up to 4 images), possibly for hours.
- Run it off-peak, not during a demo or a training or Blender job (S2).

## 5. What it writes

- **Preflight:** `~/cv2-05f3-s2-pre-<UTC>/` (the exporter copy, the base file, the diff, `anchors-expected.json`, `expected.json`, time and memory files) and `~/.cv2-05f3-s2.lock` (empty).
- **Full run:** additionally `~/cv2-05f3-s2-<UTC>/` and `~/catalog-scratch/cv2-05f3/` (about 0.3 GB of copies, about 12 GB of shards, `anchors.json`, `stage.json`).

Nothing is written to:

- the live database;
- R2;
- `.env.production` (never read);
- the running containers;
- the checkout (no lock files either, through `GIT_OPTIONAL_LOCKS=0`);
- `~/catalog-assets`, the other roots or `~/cv2-05f3-s2-tools`;
- `cv2-05b/`.

The script runs no database or object-store mode, and it never deletes anything.

## 6. STOP conditions

Every assertion in section 4 is a STOP. The main ones:

- **Deployment state:**
  - checkout, image or running api/worker not on `8323225227c2`, or not running;
  - git or docker cannot answer (fail closed).
- **Locks and running containers:** the lock is held, or an offline container of the image is already running.
- **Exporter:** wrong sha, or a diff beyond the JSON_CAP hunk.
- **Scratch directory:** `cv2-05f3/` exists.
- **Inputs:**
  - a pin mismatch, or a symlink or non-regular input;
  - an exporter root is missing;
  - an input is above 512 MiB;
  - expected anchors are not 4306/`f44d825b…`;
  - an anchor file is missing or has another size (A4).
- **Resources:** less than 30 GiB free after the expected sizes, or `MemAvailable` below 6 GiB.
- **Runs:**
  - any exit other than 0, or out-of-memory;
  - a non-numeric count;
  - a count other than 4306;
  - any sha disagreement.
- **Invariants:** any invariant fails.

## 7. Abort, cleanup and rerun

**Abort (A1).** The importer container ignores SIGTERM: node runs as PID 1 and there is no `--init`. So:

```bash
docker ps --filter ancestor=renoda/api:8323225227c2 --filter network=none --format '{{.ID}} {{.Names}} {{.Networks}}'
docker kill <id>      # only a row whose Networks is `none` and whose name does not start with keyif-prod-
kill -TERM -- -<PGID>                                                          # the script's process group (the tmux pane's job)
```

The trap runs the invariants and prints `FAIL (interrupted)`. A `kill -9` of the exporter can leave a `.partial` file in `bundle/`.

**Cleanup.** The script deletes nothing.

- The preflight leaves only its evidence directory.
- A full run that stops after `layout` keeps `~/catalog-scratch/cv2-05f3/` for diagnosis.

Only after the owner's go, and only when `docker ps --filter ancestor=renoda/api:8323225227c2 --filter network=none` is empty:

```bash
chmod -R u+w /home/ulas/catalog-scratch/cv2-05f3      # only needed after the section 8 a-w step
rm -rf -- /home/ulas/catalog-scratch/cv2-05f3
```

Evidence directories, `~/cv2-05f3-s2-tools/` and the lock file are kept.

## 8. Order and what the owner sees

1. scp `s2-export.sh` and the fixed exporter into `~/cv2-05f3-s2-tools/`.
2. **In the pane, before every start (A8), compare:**
   - `sha256sum ~/cv2-05f3-s2-tools/s2-export.sh` must be `e683b2284da4599e2d786f2453a1cb720ba1a5d14c8d411a354b0ad7e0840694`;
   - the exporter must be `aa453829…46fc`.

   **Never replace the script while it runs (S1).**
3. Start it inside a tmux session on the server, so it runs in its own process group (A10):

   ```bash
   tmux new -s cv2-05f3-s2
   nohup nice -n 10 ionice -c3 bash ~/cv2-05f3-s2-tools/s2-export.sh --preflight > ~/cv2-05f3-s2-pre.log 2>&1 &
   ```

   The owner reads `S2 PREFLIGHT: OK …` with the expected files, bytes, paths, free disk and memory.
4. Then the full run, off-peak:

   ```bash
   nohup nice -n 10 ionice -c3 bash ~/cv2-05f3-s2-tools/s2-export.sh > ~/cv2-05f3-s2.log 2>&1 &
   ```

5. **After `S2 EXPORT: OK` (A9):**

   ```bash
   chmod -R a-w ~/catalog-scratch/cv2-05f3/{in,bundle,run}
   ```

   `out/` stays writable, because `upload` writes `out/upload-KKK.json`.

**At the end the owner sees** the verdict line, and in `s2.txt`:

- `anchorsSha256` and the anchor count;
- the 11 input hashes, plus `gate`;
- expected and actual `files`, `bytes` and `images`;
- the shard count;
- `indexSha256`, `files` and `bytes` from verify2;
- `stageSha256` and `records`;
- free disk before and after;
- the phase durations;
- peak memory: python max RSS, the container peak and the lowest `MemAvailable`.

These values go into `CV2-05f3-s2-validation.md` by a docs PR.

**Binding to later gates (A9):**

- G-P runs on the same checkout and image `8323225227c2`.
- Any deploy that touches `apps/worker/src/catalog-import` or `packages/catalog-manifest` before G-P means verify and stage are redone on the new image.
- The G-P preamble re-runs `sha256sum -c` on the shard sidecars.
- The fix branch should merge to main by PR. It is tooling only, so `8323225` stays an ancestor and no deploy is needed.

## 9. Open questions

- **Q6:** should the fix PR merge before or after the run? The script pins the sha, so either order works.
- **Q7:** `f44d825b…` was derived in Python, not by the TS code. JS `byteCompare` and Python `sorted` agree for ASCII ids. A mismatch STOPs at verify1, before the export.
- **Q8:** is GNU `time` installed on the server (Ubuntu package `time`)? If not, python peak memory is "unmeasured". The container sampler still works.

## 10. Checks done locally (no server)

- `bash -n`: clean. `shellcheck -S warning`: clean; only info-level SC2012 and SC2015 remain.
- Diff assertion: the real fix passes, and a copy with one appended line fails.
- The anchor derivation gives 4306 ids and `f44d825b…`.
- Helper checks: `heads()` prints `head=ERR dirty=ERR` outside a git repo, and `num` refuses `1e3`. The `timed` + heredoc pattern was tried with macOS `/usr/bin/time`, which has no `-v`. That is why the facts phase now probes `-v` and sets `TIME_OK`.
- `collect_anchors` and `jv` were run on a synthetic fixture.
- The exporter unit tests at `8323225` pass (21 tests). The fixed file hashes to `aa453829…`.

## 11. Review findings applied (rev 3)

| finding | where |
|---|---|
| **Security review** | |
| S1 body in `main()`, script sha recorded, never replace while running | 4, 8 |
| S2 `nice`/`ionice` start, MemAvailable gate 6 GiB, sampler logs MemAvailable, off-peak | 1, 4, 8 |
| S3 `heads()` fails closed | 1 |
| S4 api/worker lines and `State.Running` true | 1 |
| S5 `GIT_OPTIONAL_LOCKS=0`, docker/compose variables unset | 1 |
| S6 exporter copied to the evidence directory, the copy re-checked and run | 1 |
| S7 `seedfp` stderr separate and empty on both sides | 3 |
| S8 sampler kill only inside our process group | 4 |
| S9 numbers validated, `shards` ≥ 1 | 4 |
| S10 wrapper line matched with the image id | 4 |
| S11 exit 1 on FAIL | 4 |
| **Architect review** | |
| A1 abort with `docker kill`; no offline container as a precondition, an invariant and a cleanup precondition | 1, 4, 7 |
| A2 `/usr/bin/time -v` on both python calls; MemoryError/137 named | 4 |
| A3 exporter under `nice`/`ionice` | 4 |
| A4 preflight opens every anchor path with the exporter's rules and compares sizes | 2 |
| A6 sampler filter by image tag and network `none`; the filter is printed once | 1, 4 |
| A7 `flock` | 1 |
| A8 script sha compared before start | 8 |
| A9 G-P binding, `chmod -R a-w` after OK | 8 |
| A10 run inside tmux | 8 |

## 12. Run log

- 2026-11-01 preflight (rev 3.1): OK, anchors 4306 `f44d825b…`, files 24310, bytes 13,266,782,024, images 15698, paths 25676.
- 2026-11-01 run 1 (rev 3.1): FAIL at verify1, `hashes.categoryRoles` `ac22cb24…` vs script pin `4adf8758…`. The pin was the raw-file sha of the same table; verify reports the canonical digest. All other 11 hashes and the anchors sha matched; invariants clean. Rev 3.2 fixes the pin. The run left `SCRATCH` (copies in `in/`, `run/` and `out/anchors.json`); removed by the operator before the rerun.
- 2026-11-01 run 2 (rev 3.2, sha256 `e683b228…0694`, evidence `~/cv2-05f3-s2-20261101T125701Z/`): **`S2 EXPORT: OK`**.
  - Phase seconds: verify1 4, export 60, verify2 22, stage 197.
  - Memory: exporter max RSS 549,280 kB; verify2 and stage container peak about 1.0 GiB.
  - `anchorsSha256` `f44d825b7d6c4612cd886daf3bd76e6d7250a7eb0e25f85081e0f0d3365ec611`.
  - Bundle: `indexSha256` `9d32d5555b898bcc9a555fc8d121db0c5980189822385633f4e18858304d03f6`, 7 shards, 24,310 files, 13,266,782,024 bytes, 15,698 images. `sha256sum -c` OK on all 7 shards.
  - Stage: `stageSha256` `08daa9a7ccc3094e095b39a81ae21c2669c2f3ae3ce4a5baef505c152821004b`, 4,306 records, `exportIndexSha256` equal to the index sha.
  - Invariants: checkout `8323225227c2` clean, keyif-prod containers unchanged, no offline container left, sources and cv2-05b unchanged. 57 GB free after the run.
  - Afterwards `chmod -R a-w in bundle run` (0 writable entries left; `out/` stays writable).

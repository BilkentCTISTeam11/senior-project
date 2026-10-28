# CV2-05f1 independent code and operational-safety review (bulk ABO pipeline tools)

Date 2026-10-28. Branch `feature/catalog-v2-next`, uncommitted tree. Reviewer: independent Code Reviewer agent. Review only: nothing was edited or
committed, no network, Docker, DB, server or tmux was used. Another agent's `apps/web` WIP, `CV2-03-assets-handoff.md` and `docs/tasks/catalog/assets/` were ignored.

Reviewed: every new file under `tools/catalog-cv2/` (`run-cv2-05f.py`, `front-features.mjs`, `cv2-05f-contracts.py`, `cv2-05f-screens.py`, `build-cv2-05f-manifest.py`,
`sample-cv2-05f.py`, the five JSON files, `cv2-05f-tools.sha256`, the fixture, the tests and `e2e-cv2-05f-adapter.mts`) against `CV2-05f-bulk-abo-pipeline.md`
(row 05f1, F2, F3, F4, F8, F9, F13, F17, F19), `CV2-05f-architect-review.md`, `CV2-05f1b-validation.md` / `-review.md`, and `CV2-05f1-validation.md`.
A's pinned `prepare.mjs` and `normalize-origin.mjs` (read only, via `KEYIF_A_TOOLS`) were read to check the fake executor's receipt shapes.

## Verdict: CHANGES REQUIRED

The structure is sound and the safety design follows the spec closely: the container code of the pinned 05a7 runner is reused by sha, the hardening flags and the
kill path are untouched, every host-side write goes to a new exclusive directory, nothing touches `~/renoda-veri`, nothing uses sudo or the network, and the STATE and
observation chain really catches a tampered SUMMARY or an edited log. The shape of the S5 bundle matches the committed 05f1b adapter (the end-to-end test runs the
real worker CLI against it and passes). One finding (1) makes step C of the owner runbook fail on the real reference set, and several operational gaps
(3, 4, 6, 7, 8) should be closed before the pilot on the ai-server. None needs a design change.

## Checks I ran (local, read only)

| check | result |
|---|---|
| `KEYIF_A_TOOLS=<keyif-mobile-m8>/tools/catalog-assets python3 -I -B -m unittest discover` in `tools/catalog-cv2` | Ran 185 tests, OK (includes `AdapterEndToEnd`, run with `-v`: ok, not skipped) |
| same without `KEYIF_A_TOOLS` | errors (KeyError at import), as the existing 05a7 tests do; the validation doc says "skip", it is an error (nit 17) |
| `node --test test_front_features.mjs` | 7 pass, 0 fail |
| `shasum -c` of the ten B entries of `cv2-05f-tools.sha256`; digest of the list | all OK; `1f3acbe2…88a1` as stated |
| exact binomial recomputation (n=160/260/100) | bounds 1.85/2.93/3.88/4.77 %, 3.49 % (4 of 260); P(X>=3) 4.7/21.6/62.3/86.1 %; soft P(X>=35) 1.3/30.5/84.2 %: all as in the spec (see finding 13 for what they mean) |
| reference models per category from `selection-r3.json` + `abo-mapped.json` | 212 models; per-category counts 9, 9, 9, 8, 8, 8, 6, 6 ...; **no category has 10** |
| grep of the new tools for `sudo`, network libraries, `rm`/`rmtree`/`unlink`/`rename` outside the stage archive, `renoda-veri` | none (only `docker`, `docker info`, the shard `rename`, host `node` in a test-only helper) |
| real `prepare.mjs` / `normalize-origin.mjs` receipt keys vs the runner and the fake executor | match (`status`, `reasons`, `primary.stats.bounds/size`, `mobile.stats.triangleCount/maxTextureSize`, `mobile.bytes`, `action`, `translation`, `terminal`, `reason`) |

## What is good

- F17 done properly: `run-cv2-05a7.py` is executed from its pinned bytes, interface-checked, and the three differences (name prefix, computed watchdog, F8 flags) are one small
  `adapt_argv` that inserts the new flags after `--pids-limit=128`; the argv-equality test is the guard. Thread-local `_CALL` correctly carries the timeout into the S3 pool.
- Watchdog `max(180, 60 x ceil(items/concurrency))`, S3 at 180 s, 8 MiB cap, kill path `docker stop --time 5` then `docker kill` with the adapted name: all verified in code and tests.
- Tools list is an exact file-set check (no extra file, no missing file, runner self-hash, A pins equal the 05a7 pins), re-run before and after every container.
- Sources are mounted read only, only the new `work` directory is writable, `safe()` rejects `renoda-veri`, symlinks, `..` and commas in any path, mount roots are confined.
- `drive` verifies the whole chain first and again per stage; a stage directory without a SUMMARY is moved whole to `*-failed-attempt-N` and never trusted; a complete shard is never re-run.
- Synthetic A-04 evidence is exactly the spec's: a single reviewer pattern, `view_receipt_sha256` = sha of the S1f row, validated by the pinned `contractReason` bytes inside a container,
  and the 05f1b schema refuses that reviewer in any other form.
- Pure policy screens are separated from tool stages (R13), screens are deterministic, and the sample draw is a pure function of the bundle sha.
- Fail-closed defaults: unknown tool code -> `evidence_invalid` + counted; unknown status -> not passed; unknown category in the mount table -> stop; policy pins re-hashed around each stage.

## Findings

Severity: **High** = the run cannot proceed or silently weakens a gate; **Medium** = operational or evidential gap that should be fixed before the server pilot;
**Low** = report quality, wording or hardening; **Nit** = optional.

### 1. HIGH: step C (`calibrate`) cannot succeed on the real 212 references, and the front-screen acceptance would be vacuous even if it did

`cv2-05f-policy.json:17` (`minInformative: 10`), `cv2-05f-screens.py:131`, `cv2-05f-screens.py:183`, `run-cv2-05f.py:913-915`, deviation 5 of the validation doc.

`calibrate` builds the consensus table from the references only (`consensus_table([], references, policy)`), then calls `shuffled_sign_control(references, [], ...)`. A category gets a
consensus sign only with at least `minInformative` = 10 informative models. The reference set has at most 9 models in any category (computed above: 9, 9, 9, 8, 8, 8, 6, 6, ...), so no
category can reach consensus, `eligible` is empty and `need(eligible, 'control_no_eligible_models')` aborts the command with exit 1. If it did run, the reference flag rate would be 0 by
construction (no category with a verdict). The test `test_calibration_writes_reference_only_receipt` hides this: it uses 12 references in one category.

Why it matters: spec §2.3.5 acceptance (b) and (c) are the only evidence that the rule works before the pilot; `minInformative` is the implementer's own addition (deviation 5).

Fix: keep `minInformative` for S5 (where the candidate pool makes it irrelevant for all but the rarest categories) but add a separate `calibrationMinInformative` (about 4, with the 85 % share still
requiring unanimity for n <= 6) used only by `calibrate`; or have `calibrate` take the consensus table from the references plus the S1f rows of the *reference-free* candidate pool at S5 and run the control
there as an extra acceptance line. Add a test with the real shape (about 46 categories, 3 to 9 references each, one pair of categories with n = 9) and assert that the control finds eligible models and
that the report prints how many categories had a verdict. Answer to open question 2: the 85 % share is fine; `minInformative` 10 is not acceptable for calibration.

### 2. MEDIUM: the dHash calibration counts byte-identical and sub-minimum images and can abort step C

`run-cv2-05f.py:910-918`, `cv2-05f-screens.py` `max_safe_dhash_threshold` / `image_distinctness`.

`distance_sets` is every pair of every reference image. A pair with the same sha256 (distance 0) gives `min(distances) - 1 = -1`, so `need(threshold <= safe_threshold)` fails with
`dhash_threshold_merges_reference_images`. The gate only needs 2 distinct images, so a reference record may legitimately carry a duplicate. The same applies to images below the 800 px edge.
`image_distinctness` (S5) dedupes by sha and filters short edges first; the calibration must do the same.

Fix: build the distance sets from the sha-distinct, short-edge-eligible images only (reuse `image_distinctness`'s filter), and print how many pairs and which record gave the minimum.

### 3. MEDIUM: one deterministic container failure in S3 (or S1f/S2) halts the whole run, with no per-item isolation

`run-cv2-05f.py:508-526` (`stage_s3.one`), `run_c` at 309-317, `main` at 1010.

`prepare.mjs` converts child crashes into per-item statuses, but S3 runs one container per item. If that container times out, is OOM-killed or exits non-zero (a pathological GLB, a worker crash), `run_container`
raises `container_timeout` / `container_failed`; the exception leaves `pool.map`, the shard is incomplete and the process exits 1. On resume the shard is archived and re-run, and the same item fails
the same way, forever. The only escape is editing the pinned candidates, which invalidates the control. The spec (§2, "an item that ends quarantined is an outcome") and R7 expect such items to quarantine. With
7,299 heterogeneous third-party files a poison item is likely.

Fix: in `one(cid)` catch `ValueError` whose message starts `container_timeout` or `container_failed`, retry once, then return a quarantined outcome with a fixed code (for example `CONTAINER_FAILED`, add it to
`reason-codes.json` and the vocabulary test) and the stderr tail in the receipt. Keep integrity errors (`hash_mismatch`, `tools_*`, `receipt identity`) fatal. Same treatment for an S1f row crash, which
`front-features.mjs` already isolates per row but a container kill does not. Add a test: one item whose container always fails must end quarantined and the shard must complete.

### 4. MEDIUM: no single-instance lock; a second `drive` renames a shard that is still running

`run-cv2-05f.py:332-346` (`prepare_stage_dir`), `drive` at 596-610.

There is no lock file. If the owner reconnects and starts `drive` while the first one is running (or while containers of a killed run still run), the second process sees a stage directory without a SUMMARY,
treats it as an incomplete attempt and renames it to `*-failed-attempt-N` under the running containers' feet, then starts the same stage again. Nothing is lost on the originals, but both runs write
`STATE.json` and the observation chain concurrently (the in-process lock does not cover two processes) and the chain can break.

Fix: take `fcntl.flock(LOCK_EX | LOCK_NB)` on `$B/drive.lock` for every command that writes (`drive`, `s1`..`s4`, `render-sample`, `calibrate`), and refuse to start when `docker ps --filter name=cv2-05f- -q`
is not empty. Add a test that a second context cannot acquire the lock.

### 5. MEDIUM: the bulk change notice is not accurate for CC BY 4.0 ("indicate if changes were made")

`cv2-05f-policy.json:5`, `build-cv2-05f-manifest.py:185-188`, licence at 183 and 230.

The notice says "origin translation (A-04), mobile derivative (A-01) and texture re-encoding **only**". The 212 seeded records say "origin translation; optimisation; mobile derivative; see modifications".
Every `~/seed-abo/out/glb` primary is the output of the earlier seed-abo conversion (the manifest carries `reduced`, `trianglesBefore`, `texturePxBefore`, `bytesBefore`), and the 35 repaired items
come from A's retry53 A-01 simplification. None of that appears in `modifications` (only the A-04 receipt does) and the notice's "only" is wrong for them. F12 says the credit view must never over-claim.

Fix: put "optimisation (triangle and texture reduction)" back into the notice, drop "only", and add a `modifications` entry for the repair receipt of `source_class: repaired` items. The policy text is still a template,
so this costs nothing now. 05f4's licence check should read this text.

### 6. MEDIUM: F19 is only partly implemented, and the validation doc says more than the code does

`run-cv2-05f.py:320-325`, called only at 428 (after S1), 575 (after S4) and in `verify` (875).

`rehash_sources` re-hashes only candidates' primary files, only after S1 and S4, never before a stage, and never the catalogue images (they are verified only by `front-features.mjs` before use and by the builder at S5).
The validation doc states "the candidates' source files after every batch stage". After S1f, S2 and S3 no source is re-hashed (S3 re-hashes the S1 copy through `run_container`, not the original).
The control files and the tools are handled correctly.

Fix: call `rehash_sources` (primaries and images, for the shard's active ids) in `run_stage` before and after every stage; it is 250 items x about 2.5 MB per shard-stage. Correct the sentence in the
validation doc if it stays as is.

### 7. LOW/MEDIUM: crash windows leave the run permanently stuck without a repair path

`run-cv2-05f.py:376-386` (`finish_stage`), `212-217` (`observe`), `336-337` (`prepare_stage_dir`).

`SUMMARY.json` is written with an exclusive non-atomic open; `observe` then appends, then `save_state` runs. A crash (disk full, SIGKILL, power) between these leaves either a partial or a complete SUMMARY
with no STATE entry; the next run stops with `stage_complete` forever. A crash during the append leaves a partial last log line, which fails `strict()` and makes every later command fail
(`observations_chain_broken` or a JSON error). Both fail closed, which is right, but there is no documented recovery and the box is shared.

Fix: write SUMMARY to a temp name and `link`/rename it (as `front-features.mjs` already does); on start, if a complete SUMMARY exists, a matching `stage_done` observation exists and STATE lacks the entry, adopt it
(re-verify the sha and the identity); ignore only a single trailing partial log line (drop it into a `.torn` file, never delete). Alternatively document the manual recovery in the runbook. Add a test for each window.

### 8. MEDIUM: nothing produces the inputs of `sample-cv2-05f.py draw`

`sample-cv2-05f.py:56-80` (`part_b` needs `category`, `mount`; `part_c` needs `margins.front/scale/geometry` and `refCount`), runbook step 8 in the validation doc.

`draw` expects `--rows` (admitted anchors with category, mount, margins, reference counts), `--siblings` and `--flagged`, but no tool writes them: the build report holds per-category counts, not rows, and
no code defines "margin to the flag threshold", "within 10 % of the outlier limit" or "refCount". Without this the Part C edge panel cannot be built the way the spec describes, and a hand-made rows file
would defeat the "no hand-picking" rule. Also `part_b` silently stops when a constraint cannot be met (for example fewer than 30 admitted `tablo`); the draw result should report each shortfall.

Fix: add a pure `sample-rows` step (in the builder or in `sample-cv2-05f.py`) that derives the rows from the run-2 report and the S1f/screen facts, writes them with a sha, and report
`shortfalls` in `draw`. It may be deferred to 05f2d, but the validation doc must then list it as an open item (it is not in the open questions).

### 9. LOW: INPUTS.json omits several pins that spec §4.3 lists

`build-cv2-05f-manifest.py:274-285`.

The bundle pins the policy, candidates, sibling list, flag decisions, shared base pins and the per-record artifacts. Missing from spec §4.3: `shards-v1.json`, `excluded-families.json`,
`calibration-v1.json`, `bulk-mount-defaults.json`, `reason-codes.json`, `cv2-05f-tools.sha256`, the worker image/module pin and the S1/S1f/S3/S4 SUMMARY shas. The calibration is bound indirectly through the
reviewer string and the S1f receipts, but the mount table, reason mapping and tool list are not recorded anywhere in the bundle. This affects provenance only.

Fix: add them as extra `bulk_*` pins (the adapter treats kinds as free strings, as the doc notes for `bulk_flag_decisions`), at least the tools-list digest, calibration, mount defaults and S4 SUMMARY shas.

### 10. LOW: one bad image or one unknown slug aborts the whole bundle instead of quarantining the item

`build-cv2-05f-manifest.py:226-228` (`raise a.GateError('hash_mismatch')`), `build-cv2-05f-manifest.py:~150` (`anchor_for` raises `category_missing_from_mount_defaults`).

Spec §1.2: a changed file "quarantines with `file_missing` / `hash_mismatch`; the run does not stop for one item". At S5 a hash mismatch of a catalogue image stops the whole build (arguably the safer choice for tampering,
but inconsistent with the stated rule); a slug missing from `bulk-mount-defaults.json` stops the build, so the `category_not_canonical_leaf` branch is unreachable. All 46 slugs are present today, so this is latent.

Fix: decide and document; I recommend keeping the abort for hash mismatches (tamper signal) and saying so in the spec, and catching the missing-category case to produce `category_not_canonical_leaf`.

### 11. LOW: report granularity loses what the owner will want to see

`run-cv2-05f.py:566-567` (S4 always records `MOBILE_DERIVATIVE_FAILED`), `build-cv2-05f-manifest.py:179-182` (`mobileMissingReason` can never be `BOUNDS_DRIFT`), `build-cv2-05f-manifest.py:313-328` (report),
`build-cv2-05f-manifest.py:115` (flagged list).

- The report counts only the mapped primary reason. `a04_lineage_broken` lumps expected item-level rejections (`UNSUPPORTED_EXTENSION`, `NONSTATIC_MODEL`, R7) with real integrity failures (`INCOMPLETE_RECEIPT`, `*_MISMATCH`);
  `mobile_missing` lumps `BOUNDS_DRIFT`, `MOBILE_VALIDATION` and failures. Add `perToolCode` (raw code counts per stage) and the mobile warning reasons to the report.
- `front['flagged']` includes items that failed S3/S4 and so do not carry `front_suspect_flipped`; the flag sheet and `frontFlagged` should be restricted to items that reach the screen (`has_primary`).

### 12. LOW: disk estimate and guard behaviour

`run-cv2-05f.py:296-306`.

- The real `prepare.mjs` (line 129) writes `primary.glb` for every item in inspect mode too, so S1 holds a full copy of every primary (about 11 GB for 7,299 items), whereas the spec says "S1/S1f = receipts only"
  (total estimate 40-45 GB). Still far below 225 GB, but update the estimate before the pilot.
- `guard` pauses with no ceiling and logs a line every 30 s while the disk or load condition lasts (about 2,900 lines per day); the load average also contains the runner's own containers. Add a maximum pause after which the
  run stops with a clear reason (and a lower log rate), so an unattended `tmux` session cannot sit silently for days.

### 13. LOW: the decision-rule wording does not match the implemented rule

`sample-cv2-05f.py:150-160`, `cv2-05f-policy.json` (`blockingHold: 3`), spec §5.

`decide` holds a blocking class at 4 or more in Part A and sends exactly 3 to the second draw (hold only if the combined count is 5 or more of 260). That matches the spec's procedure, but the policy key
`blockingHold: 3` reads as "hold at 3", and the documented "false-hold" figures (4.7 / 21.6 / 62.3 / 86.1 % at true rates of 0.5 / 1 / 2 / 3 %) are P(X >= 3), the probability of a hold *or a second draw*. The actual
hold probability of the implemented two-stage rule is about 1.2 / 11.4 / 53.2 / 83.2 % (computed). Nothing is wrong statistically; the numbers presented to the owner should say "hold or second draw". Also
`decision['category_review']` does not clear `publish`, so a caller can publish a category the spec says is held on its own; return those categories as `held_categories`.

### 14. LOW (information): the dHash screen catches re-encodes and resizes, not crops

`front-features.mjs` (`dhash`), `cv2-05f-policy.json` (`dhashHammingThreshold: 4`).

A 9 x 8 difference hash shifts completely under a crop, so two crops of one photo (the case F13 names) stay far apart; and on white-background product photos different angles of one product can sit close.
With the threshold capped by "all reference pairs stay distinct", power is low. This is acceptable as specified, but the report should state that `images_near_duplicate` is a re-encode/resize screen so nobody reads a zero count as "no crops".

### 15. LOW: sibling modules are loaded from the runner's directory, unverified

`run-cv2-05f.py:52-56`, `74-75`.

`cv2-05f-contracts.py` and `cv2-05f-screens.py` are imported from `HERE` at import time. `check_tools_list` later verifies the staged copies and the runner's own hash, but not that `HERE` is the staged
directory. If the runner is started from another directory (the runbook is ambiguous), the code that runs may differ from the pinned copies. Add `need(HERE == ctx.tools)` in `BaseCtx`, or hash the two siblings at import, and say in the runbook that every command runs as `$B/tools-reviewed-v1/<tool>`.

### 16. NIT: smaller items

- Tests error instead of skipping without `KEYIF_A_TOOLS`, unlike what the validation doc says; consistent with 05a7 but the sentence should change.
- `front_verdicts` docstring mentions `symmetricAbsC`, which does not exist (the 0.05 `minAbsC` is used); the spec's 0.03 symmetric band is therefore not implemented, with no effect on verdicts.
- `limits.outputCapBytes` in the policy is not cross-checked against `OUTPUT_CAP`; a tie in the consensus table resolves to `+1` (harmless, a tie cannot reach 85 %).
- `second_draw` rebuilds `set(excluded_ids)` per element (`sample-cv2-05f.py:87`); trivial at this size.
- `discover(...)` takes `base_dir` and never uses it.
- A single S4 container may carry about 250 bind mounts (`stage_s4` collects one parent per item); not tested against real Docker. The pilot should measure container start time for S4.

## Focus-area answers

1. **Server safety.** No `~/renoda-veri` access (path-part and symlink checks in `safe`, no directory walks, `discover` globs only inside `~/seed-abo` and `~/seed-abo/in`), no sudo, no network (`--network=none`, no
   network code), no unlock of any container. Isolation: `--network=none --ipc=none --read-only --cap-drop=ALL --security-opt=no-new-privileges`, uid != 0, tmpfs `noexec`, env restricted to `HOME=/tmp`,
   no `--privileged` or socket; argv equals 05a7's except the three documented differences (verified by the test and by reading `adapt_argv`). Watchdog and cap as specified. Resource flags `--cpus=2`, memory
   2g/3g with equal swap, pids 128, `--cpu-shares=128`, `--blkio-weight=10` only when probed. Guards exist but have gaps (findings 4, 6, 12). Originals are never written; the F19 re-hash is partial (finding 6).
2. **STATE chain and barriers.** Tamper detection works for a modified SUMMARY, an edited or removed middle log line, and a stage entry with no predecessor (tests cover each). Limits: the log head hash is not
   pinned outside the files, so a coordinated rewrite of STATE and the whole log is undetectable (acceptable for accident protection; print the head hash at each barrier for the orchestrator to compare), and
   truncation of trailing non-`stage_done` lines is not detected. Failed attempts are archived whole and never trusted; crash windows and the missing lock are findings 4 and 7.
3. **Front screen policy.** Rule matches spec §2.3: consensus needs at least 85 % of informative models (|c| >= 0.05) in agreement and agreeing references (when at least 3 exist); the flip needs the opposite sign,
   |c| >= 0.05 and no sibling with the minority sign; no consensus gives `front_unscreened` (information, admitted); more than 150 flags stops the run before any quarantine; released ("fine") ids are applied after the
   cap check, so a release can never hide an over-cap list. Quarantine and review interact consistently: a flagged item is quarantined with `front_suspect_flipped` only if it reaches the screen with a primary. The only
   defect is `minInformative` 10 in calibration (finding 1).
4. **Sampling maths (F4).** All bounds and operating figures reproduce exactly (see checks). Wording and category-hold issues are finding 13; the missing rows producer is finding 8.
5. **dHash.** Correct dHash (9 x 8 grey, EXIF-rotated, left > right), deterministic greedy clustering after sha dedupe and short-edge filter, trips only when the sha-distinct count passes but the perceptual count
   falls below 2. Calibration pair set needs the same filters (finding 2); power limits in finding 14.
6. **reason-codes.json.** Complete against the three vocabularies and against every code of the pinned `prepare.mjs` / `normalize-origin.mjs` (tests parse both). Unknown tool codes become `evidence_invalid` and are
   counted; unknown statuses are not "passed"; pre-quarantine reasons are all in the vocabularies. Fails closed. Granularity gaps are finding 11.
7. **S5 output vs the 05f1b adapter.** The end-to-end test builds a bundle from the synthetic world and runs the committed worker code (`a09-parse`, `a09-descriptors`, bulk gate): exactly the five accepted
   records are admitted, 11 are blocked, `unrecognisedReasons` is empty. Field names, the `front_screen_receipt` artifact, `basis`/`reviewer` and the always-present `numeric_gate_only` + `visual_not_checked`
   flags agree with `a09-final.ts`. Residual risks: the inspector in that test is synthetic, and the INPUTS pin set is thinner than spec §4.3 (finding 9).

## Deviations (validation doc section 5)

1 (extra files): fine. 2 (pinned-bytes import instead of `cv2_container.py`): acceptable and verified, though it relies on patching three globals of the loaded module and a thread-local; the argv-equality test is the right guard.
3 (one merged bundle): fine; it needs every shard complete and verifies the chain first. 4 (720 siblings file, 717 tripwire): consistent with the spec's family definition. 5: `minInformative` is the cause of finding 1; the
reference-agreement share is fine. 6, 7, 9, 10: fine (7 is stricter than the spec). 8: fine; the pilot control is a separate base directory. 11: accurate; add that the S1 receipt carries real `primary.glb` copies (finding 12).

## Open questions

1. **Vocabulary entries (BYTES, A-04 proof codes).** I recommend not adding `primary_bytes`: S0 already quarantines budget failures, so `BYTES` at S1 should be (near) zero, and `budget_failed` is true. For the A-04
   codes the lumping into `a04_lineage_broken` also maps item-level rejections to B status `unknown` (evidence gap) rather than a reviewable reason (`mapA09Status`). That is harmless for admission (all are blocked) but
   noisy for reporting. Cheapest fix: keep the vocabulary and add `perToolCode` to the build report (finding 11). If the owner wants `unknown` to mean only "tool or evidence fault", add one review-class reason
   (for example `a04_content_rejected` for `UNSUPPORTED_EXTENSION`, `NONSTATIC_MODEL`, `UNREACHABLE_NODES`, `EXTERNAL_RESOURCE`, `SOURCE_TOO_LARGE`) in 05f1b before `BULK_REVIEWED_PINS` is filled; three lines plus a test.
2. **Front defaults.** 85 % share: yes. `minInformative` 10: no for calibration (finding 1); fine for S5.
3. **`pilot-report` command.** Yes, small and read only, and it is the only way to apply the 05f2a go/no-go with numbers: per-stage seconds per item from `observations.jsonl` (stage_start/stage_done), S1 to S4 pass-through
   of the non-risky items, container failure count, projected wall time. For RSS use the OOM exit (137) count as the "no OOM" criterion; peak RSS is not recoverable after `--rm`, so either accept that or poll `docker stats --no-stream` from a sidecar thread.
4. **Who stages `references-v1.jsonl`.** It needs a read-only builder (from final-v1 + `selection-r3.json` + `abo-mapped.json`). The reference `category` must be the `abo-mapped` slug used for the candidates, not B's
   overridden category (31 ids differ), otherwise reference and candidate pools key differently; `images` must be limited to the distinct eligible images (finding 2).
5. **`BULK_REVIEWED_PINS` null until reviewed commits.** Fine. Record the control sha and tools-list digest next to them in the run evidence (finding 9).

## Test quality

Strong on structure: argv equality, watchdog, kill path, cap, tool-list tamper, chain tamper, archived attempts, guards, contract evidence through the pinned `contractReason`, mount table vs A's script and the role table,
reason vocabularies parsed from the TypeScript source, builder reconcile, byte-identical rerun, COMPLETED binding, and a real adapter round trip. The weaknesses are what the fake executor cannot show and the realism of fixtures:

- the calibration test uses 12 references in one category and cannot see finding 1; no test uses the real reference distribution or duplicate reference images (finding 2);
- no test for a deterministically failing item container (finding 3), a second process (finding 4), a torn SUMMARY or log line (finding 7), source mutation between stages, or sample shortfalls (finding 8);
- the fake `prepare.mjs`, `normalize-origin.mjs` and Blender are written by the same author as the runner; I checked the receipt keys against the real tools and they match, but real behaviour (peak memory, container
  start with about 250 mounts, wall-clock, `sharp` resolution from the worker module) is covered only by the pilot;
- the tools-list "is current" test is useful but will fail on every edit, which is intended: regenerate `cv2-05f-tools.sha256` and re-pin its digest after the fixes below.

## Required before the pilot

Fix 1, 2, 3, 4, 6, 7 and 8 (or record 8 as an explicit 05f2d item), correct 5 while the policy is still a template, then regenerate the tools list and its digest and re-run both suites.
Findings 9 to 16 can follow in the same edit or before 05f2b.

**Verdict: CHANGES REQUIRED.**

---

## Verification of the review fixes (2026-10-28, second pass)

Scope: section 8 of `CV2-05f1-validation.md` against the code in `tools/catalog-cv2/` (read only; nothing edited or committed, no network, Docker, DB, server or tmux).

### Checks run

| check | result |
|---|---|
| `KEYIF_A_TOOLS=<keyif-mobile-m8>/tools/catalog-assets python3 -I -B -m unittest discover` | Ran 203 tests, OK (includes `AdapterEndToEnd`) |
| `node --test test_front_features.mjs` | 7 pass, 0 fail |
| `shasum -a 256 cv2-05f-tools.sha256` | `36cffe4fae23918b53b0f28f8b78b77393fd58cf9ed29a9861b30b0c975ce1e9`, as stated |
| same suite without `KEYIF_A_TOOLS` | the three 05f modules skip; the remaining 18 errors are the pre-existing 05a7 / render tests (same as before this change) |

### Per finding

| # | status | notes |
|---|---|---|
| 1 | fixed | `calibrationMinInformative` 4 is used only by `calibrate` (`run-cv2-05f.py:1096`); S5 keeps `minInformative` 10; the new test uses the real 46-category distribution and shows 0 consensus categories at 10 and 43 at 4 |
| 2 | fixed | `eligible_distinct_images` (sha-distinct, short edge >= 800) feeds the threshold; excluded images and the closest pair are reported |
| 3 | fixed with a new problem, see V1 | retry once in a fresh `<sid>.retryN` directory (the tool refuses an existing output), then `CONTAINER_FAILED`; only `container_timeout` / `container_failed` are caught, hash and pin errors stay fatal |
| 4 | fixed | `flock(LOCK_EX|LOCK_NB)` on `$B/drive.lock`, taken in `main()` before anything is read (`drive`, `s1`..`s4`, `repair`, `calibrate`, `render-sample`), re-entrant inside one process, released on exit; `exclusive()` also refuses while `docker ps --filter name=cv2-05f- -q` is non-empty (outermost call only, so `calibrate` and `render-sample` take the lock but skip the `docker ps` check: acceptable) |
| 5 | fixed | notice now names optimisation and drops "only"; repaired sources get an `a01_repair` modification |
| 6 | fixed | `run_stage` re-hashes primaries and images of the shard's live items before and after every stage |
| 7 | fixed | SUMMARY goes through `atomic_exclusive` (temp, fsync, `link`, unlink temp); each log line is a single `O_APPEND` write; a torn tail raises `observations_torn_run_repair`; `repair` copies the torn bytes to `observations.jsonl.torn-N` (exclusive create) before truncating, adopts a complete unlisted SUMMARY after re-checking identity, chain gap and observation sha, appends the missing `stage_done` with `adopted: true`, and has no delete or overwrite path. Minor: an adopted SUMMARY with no prior observation is checked for identity only, because there is nothing earlier to compare it with; every receipt it names is sha-checked when the next stage consumes it |
| 8 | fixed | the builder writes `<bundle>.margins.jsonl`, `sample-cv2-05f.py rows` joins it with the frozen anchor and sibling lists, `draw` reports `shortfalls` |
| 9 | fixed | the eight extra `bulk_*` pins are present |
| 10 | fixed | unknown slug quarantines `category_not_canonical_leaf`; image hash mismatch at S5 still aborts, documented |
| 11 | fixed | `perToolCode`, `mobileWarnings`, flag list limited to items with a primary, `BOUNDS_DRIFT` mobile reason |
| 12 | fixed | `guard` stops after `maxPauseSeconds` 21,600 with `guard_pause_limit_<load|disk>`, logs the first pause and then every 600 s; disk estimate corrected to about 55 GB |
| 13 | fixed | `blockingSecondDrawAt` 3 / `blockingHoldAt` 4, `held_categories`, `two_stage_probabilities` (I recomputed: hold or second draw 4.7 / 21.6 / 62.3 / 86.1 %, final hold 1.2 / 11.4 / 53.2 / 83.2 %). `publish` still means "nothing global is held"; callers must exclude `held_categories` |
| 14, 15, 16 | fixed | note in the report; sibling modules pinned by bytes wherever the runner starts (`run-cv2-05f.py:134`); nits done |

Open-question answers are implemented as described: no vocabulary entries (counts via `perToolCode`), `pilot-report` (read only; go = pass-through >= 70 %, container failure rate < 1 %, no OOM suspect, projected <= 3 days), `references` (read only, exclusive write of `control-v1/references-v1.jsonl`).

### New findings

**V1. MEDIUM: a systemic container failure is turned into a completed shard of quarantines** (`run-cv2-05f.py:594-611`, `policy limits.containerRetries`).
`container_failed` is raised for any non-zero `docker run` exit, including infrastructure faults: Docker daemon down or restarting (exit 125), the pinned image missing, no space left on the device, a bad mount, the host out of memory. With the new catch, every S3 item then fails twice, is written as `quarantined / CONTAINER_FAILED`, the shard finishes, its SUMMARY is chained in STATE, and `drive` continues to the next shard. Before this change the same fault stopped the run (good); now it silently quarantines up to 250 items per shard, and recovering means editing STATE and the log by hand, which the tools deliberately make hard. `pilot-report` would show the failure rate, but only on the pilot, not on the main run.
Fix (small): keep the per-item outcome only when the failure looks item-specific, and stop the shard otherwise. For example, raise a fatal `container_failures_systemic` when more than N items (say 5, or 2 % of the shard) fail in one S3 shard, or when any failure message starts with `docker:` / `Cannot connect` / carries exit 125-127; also stop after 3 consecutive failures in the pool. Add a test where every container fails (the shard must stop, nothing chained) next to the existing one-poison-item test.

**V2. LOW (spec text, not code):** `CV2-05f-bulk-abo-pipeline.md` §5 still says "hold at >= 3" with the 4.7 / 21.6 / 62.3 / 86.1 % figures labelled false-hold. The code and the validation doc are right; amend the spec sentence to "second draw at 3, hold at >= 4 or combined >= 5 of 260; the quoted figures are P(hold or second draw)" so the owner is not shown the wrong operating characteristic.

### Final verdict: CHANGES REQUIRED (small)

All 16 findings are fixed as described and the repair, lock, atomic-write and guard mechanisms behave as intended (the repair command never deletes). One new defect (V1) was introduced by the S3 retry fix and must be closed before the server pilot; V2 is a documentation edit. After V1 is fixed, regenerate `cv2-05f-tools.sha256`, re-pin its digest and re-run both suites; I would then expect APPROVE without another full review.

### V1/V2 closure (orchestrator, 2026-10-28)

Implementer fixed V1 (infrastructure faults fatal; shard stops above max(5, 2%) CONTAINER_FAILED) with tests, and V2 (spec wording). Suites: Python 206 OK, node 7 pass; tools digest e66741c3…38fb. Per the reviewer's note no further full review was required.

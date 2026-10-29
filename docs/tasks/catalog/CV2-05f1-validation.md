# CV2-05f1 validation: local pipeline tools for the bulk ABO import

Date 2026-10-28, branch `feature/catalog-v2-next` (base `e3b0ea1`, the committed 05f1b adapter). Spec: `CV2-05f-bulk-abo-pipeline.md`
row "05f1 tools" with §2 (stages S1-S5, front screen §2.3), §3 (watchdog, caps, driver, runbook), §4 (bundle), §5 (sample), §6 (container
sharing, F17) and `CV2-05f-architect-review.md` F2-F6, F8-F10, F13, F16, F17, F19. 05f1b: `CV2-05f1b-validation.md` and `-review.md`.

Nothing ran on the ai-server. No network, no Docker (the container calls are emulated by a fake executor in the tests), no R2, no paid API,
no DB write, no dev server or tmux pane touched, nothing under `~/renoda-veri` read, no commit. `apps/api`, `packages/`, `apps/worker`,
`docs/tasks/catalog/CV2-03-assets-handoff.md` and `docs/tasks/catalog/assets/` are unchanged (the two repo asset lists were read, never written,
for the one-off count check in section 4). All test data is synthetic; the committed golden 3-record fixture of 05f1b is the shape contract.

## 1. What was built (`tools/catalog-cv2/`)

| file | purpose |
|---|---|
| `run-cv2-05f.py` | controller: `tools-list`, `discover` (R1a), `select` (S0, `--pilot N`), `calibrate` (step C), `control`, `preflight`, `s1` `s1f` `s2` `s3` `s4`, `drive`, `render-sample` (S7), `verify` |
| `front-features.mjs` | S1f, runs in the pinned worker image: area-weighted depth-centroid offsets `c`, `c_top`, `c_bottom`, 8-bin z profile (policy-free, no verdict) and a 64-bit dHash per catalogue photo (sharp) |
| `cv2-05f-screens.py` | pure S5 policy screens: scale basis, `scale_outlier`, geometry, category caps, consensus-sign front screen, shuffled-sign control, reference flag rate (Wilson), dHash near-duplicates |
| `cv2-05f-contracts.py` | S2: A-04 contract rows with the synthetic numeric evidence (reviewer pattern `numeric-gate:cv2-05f-front-features-<12 hex>`), contract validation by the pinned `normalize-origin.mjs` bytes |
| `build-cv2-05f-manifest.py` | S5: screens + `keyif.a09-final/1` additions bundle (A's `Store`/`encode`/`publish` helpers by pinned bytes, `f51e3819…556f`), build report |
| `sample-cv2-05f.py` | §5: reproducible Part A/B/C draw, second draw, flag sheet, sibling smoke, exact-binomial bounds and the pre-stated decision rules |
| `bulk-mount-defaults.json` | category to A-04 anchor to manifest mount, reviewed against A's tables and `category-roles.json`; `yatak-basligi` = FLOOR |
| `excluded-families.json` | the three non-seeded dropped families (9 sibling models); `select` re-derives and refuses a difference |
| `reason-codes.json` | export mapping A's S1/S3/S4 codes and the A-04 proof codes to catalog-manifest reasons (decision: unknown codes fail closed) |
| `cv2-05f-policy.json` | policy TEMPLATE (thresholds, caps, change notice, sampling parameters); the real one is committed after calibration step C |
| `cv2-05f-tools.sha256` | pinned tool list (A's six reviewed tools by their 05a7 pins, the pinned `run-cv2-05a7.py`, B's ten tools); list digest `e66741c34911dd8baa4e6c147213694a3416e76593712ec29e155dc9bae438fb` after the review fixes (regenerate when any listed file changes; a test fails when it is stale) |
| `fixture_cv2_05f.py`, `test_cv2_05f_{runner,builder,screens}.py`, `test_front_features.mjs`, `e2e-cv2-05f-adapter.mts` | synthetic world and fake container executor, tests, and the adapter end-to-end check |

Key behaviours:

- **Container code is shared, not copied (F17).** `run-cv2-05a7.py` is loaded by its pinned bytes (`ca016e2d…8dcf8`, interface checked); its
  `container_argv`, `run_container` and `bounded_execute` run unchanged. Three documented differences are applied by a wrapper: the `--name` prefix
  (`cv2-05f-`), the computed watchdog and the F8 flags (`--cpu-shares=128`, `--blkio-weight=10` only when `docker info` shows support). The output cap is
  8 MiB on the loaded copy. The kill path (`docker stop --time 5`, then `docker kill`, with the 05f name) is the 05a7 one. The pinned tool list is
  re-hashed before and after every container, the runner refuses to run from a copy that does not match its list entry.
- **Watchdog (F2).** `max(180, 60 x ceil(items / concurrency))` for the batch stages (250 items at concurrency 2 = 7,500 s), S3 keeps 180 s, render 900 s.
- **STATE chain (F9).** `STATE.json` holds the SUMMARY sha of every (stage, shard); `observations.jsonl` is append-only and hash-chained (`prev`).
  `drive` verifies the whole chain first and before each stage; a tampered SUMMARY, a missing predecessor or an edited log line stops it. A stage
  directory without SUMMARY is moved whole to `shard-NNN-failed-attempt-N` (never deleted, never trusted) and re-run. A quarantined item is an
  outcome: the stage still writes its SUMMARY. `import_ready` is false everywhere.
- **Guards (F8, F19).** Between items (never mid-container) the runner pauses while the 1-minute load is above 70% of the cores or free disk is under
  80 GiB, logging each pause. Candidates, shards, policy, calibration, excluded families and the sibling file are re-hashed before and after every
  stage; every candidate primary AND catalogue image of the shard after every batch stage.
- **Front screen (F3).** Consensus sign per category from the candidate pool plus references: at least 85% of the informative models (|c| >= 0.05)
  agree, at least `minInformative` of them exist and, with at least 3 references, the informative references agree by the same share. A flip needs the
  opposite sign, |c| >= 0.05 and no family sibling sharing the minority sign. No consensus gives `front_unscreened` (information, admitted). More than
  150 flags stops the run. Shuffled-sign control (10% of informative models, recall >= 90%) and the reference flag rate (<= 5%, Wilson interval) are
  computed by `calibrate` on the 212 references only; `calibrate` also picks the largest dHash threshold under which every reference pair stays distinct
  and refuses a policy threshold above it. Flag decisions ("fine") release ids at the next S5 run.
- **Sampling (F4, F18).** Part A is a plain proportional draw of 160 (rates and bounds only), Part B tops up coverage (>= 3 per category, >= 10 wall,
  >= 5 ceiling, >= 30 tablo, >= 20 hali), Part C the four edge buckets of 10, a second draw of 100, a flag sheet (<= 150) and a 30-card sibling smoke
  sheet. The seed is `sha256(bundle manifest sha256 || "cv2-05f-sample-v1")`; ranking is `sha256(seed|label|id)`. The binomial figures of the spec are
  reproduced by a test (bounds 1.9/2.9/3.9/4.8 %, 3.5 % for 4 of 260; false-hold 4.7/21.6/62.3/86.1 %; soft 1.3/30.5/84.2 %).
- **Bundle.** One record per candidate including quarantined ones; numeric evidence only (`numeric_gate_only` + `visual_not_checked` flags, front attestation
  with basis `numeric_front_screen_v1`, reviewer and a per-id `front_screen_receipt` artifact whose bytes are the S1f row); INPUTS carries the five shared
  pins copied from final-v1's INPUTS (three fixture manifests, `abo_mapped`, `abo_families`), the bulk pins once each (`bulk_profile`, `bulk_candidates`,
  `bulk_sibling_of_seeded`, optional `bulk_flag_decisions`) and every record artifact. The build report adds the reconcile line (accepted + quarantined =
  candidates, per-primary-reason totals = quarantined), per-category counts, family yield, front coverage and unmapped tool codes.

## 2. Checks (exact)

```
KEYIF_A_TOOLS=/Users/ulasctmac/projects/keyif-mobile-m8/tools/catalog-assets   (A's tools, read only)
tools/catalog-cv2  python3 -I -B -m unittest discover -p 'test_*.py'      Ran 203 tests in 11.044s  OK   (121 existing + 82 new; see "Review fixes")
tools/catalog-cv2  python3 -I -B -m unittest discover -p 'test_cv2_05f_*.py'   82 tests, all ok; without KEYIF_A_TOOLS they are skipped (3 modules skipped)
tools/catalog-cv2  node --test test_front_features.mjs                      tests 7  pass 7  fail 0
tools/catalog-cv2  node --test test_explicit_scale.mjs (existing)           tests 11 pass 10 fail 0 skipped 1   (unchanged from before)
prettier --check front-features.mjs test_front_features.mjs e2e-cv2-05f-adapter.mts     All matched files use Prettier code style!
eslint <the same three files> --max-warnings 0                              exit 0
trailing whitespace in the new files                                        none
shellcheck                                                                  not applicable: no shell script was added
```

New Python tests by area (first round, 64; the review round adds 18, listed in "Review fixes"): argv equality with 05a7, F8 flags and `--blkio-weight` dropped without support, hardening flags (no `--privileged`, no socket, `HOME`
only), watchdog 7,500 s for 250 items, kill path with the 05f name, 8 MiB cap, re-hash around each container, exact tool-list set, runner self-hash,
A-tool pins = 05a7's; select (set arithmetic, tripwires, subset assertion, partition assertion, committed excluded families, shards, pilot);
drive (full chain, stage-exit semantics, resume, tampered SUMMARY/log, gap, incomplete shard archived, load and disk pauses, control re-hash, image and
concurrency pins); contracts (reviewer pattern, no human-looking reviewer, rows accepted by the PINNED `contractReason` bytes through node, a modified copy
of `normalize-origin.mjs` refused); mount table vs A's script and the role table (conflict count zero, `yatak-basligi` FLOOR); reason codes vs the three
vocabularies parsed out of `a09-adapter.ts` and every code of the pinned `normalize-origin.mjs`/`prepare.mjs` mapped; discover/preflight/calibrate/render-sample;
builder (statuses and reasons, reconcile, byte-identical rerun, COMPLETED binding, golden shape, unknown tool code, flag decisions, base INPUTS checks,
incomplete shard, A builder pin); screens and sampling.

### End-to-end synthetic dry run (golden shapes, committed 05f1b adapter)

`AdapterEndToEnd.test_additions_bundle_is_accepted_by_the_committed_adapter` (also run by hand): the synthetic world has 16 ABO candidates (accepted, scale
outlier, front-unscreened, sibling of a seeded family, S1 triangle failure, A-04 quarantine, S4 no mobile, owner-dropped family, perde, budget failure,
missing file, repaired source, flipped front, near-duplicate images, single image, wall item translated by A-04). Steps: `tsx e2e-cv2-05f-adapter.mts
write-base` writes a synthetic strict final-v1 stand-in, `drive --through s4` over the fake executor, `build` writes the additions bundle, then the committed
worker CLI code (`runA09Mode`, synthetic bulk pins) runs:

```
a09-parse        exit 0   additions {count 16, statuses accepted 5 / quarantined 11, siblingsOfSeeded 1, policy/candidates pins}
a09-descriptors  exit 0   records 21 (merged: 17 abo + 1 fixture + 3 sam), references 123, failedReferences 0
bulk gate        admitted exactly abo:B0000000A1 A3 A4 AC B1 (the five accepted); the 11 quarantined are blocked; unrecognisedReasons {}
```

The gate step builds the processed facts from the records themselves (a synthetic inspector), so it proves the bundle's field names, pins, evidence, families
and reasons are consistent with the adapter and gate, not that real measurements agree.

## 3. Reasons exported to the adapter (`reason-codes.json`)

100 tool codes and 9 statuses map to reasons that exist in `A09_REVIEW/BUDGET/EVIDENCE_REASONS` (tested). Gaps with no exact vocabulary entry: `BYTES` and
`LOCKED_BORDER_TOPOLOGY` map to `budget_failed` (no `primary_bytes` entry); every A-04 proof code maps to `a04_lineage_broken` except the origin and
dimension ones (`origin_residual`, `dimensions_mismatch`); S4 `MOBILE_*` to `mobile_missing`; `PRIMARY_CHANGED` to `final_receipt_mismatch`. An unmapped code
is quarantined as `evidence_invalid`, counted in `unmappedToolCodes` of the build report (fail closed, never dropped).

## 4. One-off count check on the real repo lists (read only, not part of the tests)

`compute_candidates` over `docs/tasks/catalog/assets/abo-mapped.json`, `abo-families.json`, `selection-r3.json`, the four non-selected final-v1 ids and
`category-roles.json`, with the tripwires armed and every file stubbed as present:

```
candidates 7299, newFamilies 4559, newFamilySingletons 3406, excludedFamilyMembers 9, siblingsNonPerde 717 (siblingsTotal 720)
prequarantine: role_unsupported 14, owner_drop_family 9 (budget/file/hash classes need the server manifest)
derived excluded families == committed excluded-families.json: True;  30 shards (29 x 250 + 49)
default mounts over the 7,285 non-perde candidates: floor 5,977  wall 861  surface 318  ceiling 129  (yatak-basligi floor); mount_default_conflict categories: none
absolute-range scale outliers 4 (of 7,299); scale_outlier with the candidate-only pool 52 (the real pool adds the 212 references and the calibrated policy)
```

## 5. Deviations from the spec text

1. **Extra files:** `cv2-05f-screens.py` (pure screens shared by builder and calibration), `reason-codes.json`, `cv2-05f-policy.json` (template, listed in the 05f1 row),
   `fixture_cv2_05f.py` and `e2e-cv2-05f-adapter.mts` (test support; the `.mts` runs under `tsx`, is eslint/prettier clean but not type-checked by `tsc`).
2. **F17 variant:** the 05a7 runner is imported by pinned bytes and wrapped, not factored into `cv2_container.py`. The F17 argv-equality test is the guard.
3. **One merged bundle** is built straight from the verified shard summaries (all shards must be complete), without per-shard intermediate bundles.
4. **`sibling_of_seeded.json` has 720 ids** (the 717 non-perde siblings plus 3 perde), because it is family-defined; the 717 is a tripwire on the non-perde count.
   Singletons are counted as families with exactly one candidate member (3,406).
5. **Front consensus additions:** `minInformative` (default 10) so a category with 1-2 informative models is not "consensus" by arithmetic accident, and the
   references must agree by the 85% share (an `all` rule would flag the minority of the reference pool itself). Both are policy values, reviewed at step C.
6. **Mount default counts differ from the architect's** (5,756/1,099/318/130): they are recomputed here over 7,285 non-perde candidates after `yatak-basligi` = FLOOR.
7. **Second draw** excludes every card already on a sheet (A, B, C), stricter than "excluded from Part A".
8. **Subcommands beyond the spec list:** `tools-list`, `calibrate`, `control`; the pilot is `select --pilot N --risky-ids FILE --pilot-seed HEX` in a separate base directory
   (its outputs are discarded). S1f runs as its own batch container after S1 (it needs the S1 primary copy).
9. **SUMMARY of the additions bundle:** `expectedVisualNotCheckedBaseline` 0 and `observedA08aVisualNotChecked` null (A's 76-record baseline does not apply).
10. **`bulk_flag_decisions`** is an extra free-form INPUTS kind (the adapter does not know it, it only has to be pinned); `BULK_REVIEWED_PINS` is untouched.
11. **Not covered locally:** the real runtime receipt `keyif-a01-runtime.json` lives only on the server, so the tests pin a synthetic receipt in the test copy of the 05a7 pins
    (the committed tool list carries the real pin); real container behaviour, real GLBs, peak RSS and wall-clock per stage (the pilot report is derived from the timestamps in
    `observations.jsonl`; RSS is not measured by these tools); the dHash-vs-267-images acceptance (computed by `calibrate` on the references on the server).

## 6. Open questions

1. Add vocabulary entries to the adapter for `primary_bytes` and a dedicated A-04 proof reason, or keep the two documented gaps (`budget_failed`, `a04_lineage_broken`)?
2. Are the front-screen defaults `minInformative` 10 and the reference-agreement share (85%) acceptable as policy defaults to be tuned at step C?
3. Should 05f2a get a small `pilot-report` command (per-stage seconds from `observations.jsonl`, pass-through ratio, projected wall time against the 3-day bound) and an RSS probe? Not in the 05f1 row, so not built.
4. (Answered in review: the read-only `references` command builds `references-v1.jsonl`; row format `id`, `category`, `family`, `ext`, `pt`, `primary{path,sha256}`, `images[{path,sha256,width,height}]`.)
5. `BULK_REVIEWED_PINS` stays null until reviewed commits fill it (05f2a policy/candidates/sibling shas, 05f2c bundle sha and count, 05f2d r4 shas); `dist` must be rebuilt after each.

## 7. Owner runbook for the server runs (later, through the SSH pane; nothing here has been executed)

Base `B=~/catalog-assets/cv2-05f-YYYYMMDD`; tools staged read-only in `$B/tools-reviewed-v1/`. Each step is a subshell with `set -euo noclobber`, Python as `python3 -I -B`;
long stages inside `tmux new-session -s cv2-05f`. The tools-list digest (`TL`) and the control digest (`CS`) are the only typed pins besides the input digests.

1. **R0 (Mac).** Check the committed list: `python3 -I -B tools/catalog-cv2/run-cv2-05f.py tools-list --a-tools <dir with the six pinned A files>` must print exactly
   `tools/catalog-cv2/cv2-05f-tools.sha256`; `TL=$(shasum -a 256 cv2-05f-tools.sha256)` (committed value `e66741c3…e438fb`, see section 8). scp the A tools (from
   `~/catalog-assets/a03-20261023/tools-reviewed-e3`: `prepare.mjs normalize-origin.mjs decode-evidence.mjs render-evidence.py keyif-a01-runtime.json`, plus
   `build-a09-final-manifest.py`), `run-cv2-05a7.py`, B's ten tools and the list file into `$B/tools-reviewed-v1/`; `chmod -R a-w`.
2. **R1a.** `run-cv2-05f.py discover --base $B --abo-root ~/seed-abo --catalog-root ~/catalog-assets` and `preflight --base $B --tools-list-sha256 $TL`; read
   `cores`, `memory_bytes`, `free_bytes`, `blkio`, the manifest counts (7,462 ok, 53 error), the retry53 and final-v1 shas and `abo_metadata_candidates`. STOP on any mismatch.
3. **R1b.** `run-cv2-05f.py select --base $B --tools-list-sha256 $TL --abo-root ~/seed-abo --catalog-root ~/catalog-assets --mapped <abo-mapped.json> --mapped-sha256 0cfd7fb1154101e6a4500e1bae71fdafc9f657ea35c9741bd1f203b5f4492da6
   --families <abo-families.json> --families-sha256 9c937870a06b6b4514bc6a2fa18e71b3fb62a344c79cf74b2e5228de01e462ec --selection <selection-r3.json> --selection-sha256 7e78ed6c3c40a8099bcc819c6781084a37376637a0f4fd3210faaa17b05dc9fc --roles <category-roles.json> --roles-sha256 2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9`;
   the tripwires (7,299 / 4,559 / 3,406 / 9 / 717) stop the run on a difference; it prints the shas of `control-v1/{candidates-v1.jsonl,shards-v1.json,excluded-families.json,sibling_of_seeded.json}`.
4. **C (calibration).** Build `control-v1/references-v1.jsonl` with the read-only `references` command (section 8) and stage the reviewed `cv2-05f-policy.json` into `control-v1/`, then `run-cv2-05f.py calibrate --base $B
   --tools-list-sha256 $TL --references $B/control-v1/references-v1.jsonl --references-sha256 <sha> --seed <hex>`: it prints the control result, reference flag rate and dHash limit and writes
   `control-v1/calibration-v1.json`. Commit the policy with its sha locally and scp it back. Then write `control.json`: `run-cv2-05f.py control --base $B --tools-list-sha256 $TL
   --concurrency 2 [--blkio] --inputs-json <file with mapped/families/roles/baseInputs {path,sha256}>`; it prints `CS`.
5. **P (pilot, separate base).** `select --pilot 100 --risky-ids FILE --pilot-seed HEX` in its own `$B-pilot`, then `calibrate`/`control` as above and `drive --through s4`; read the
   timestamps in `observations.jsonl`; discard the outputs.
6. **D (driver).** `run-cv2-05f.py drive --base $B --tools-list-sha256 $TL --control $B/control-v1/control.json --control-sha256 $CS --through s4`; resume by re-running the same
   command. Barrier after S4: `verify --through s4` prints the reconcile line (items, passed, failed, per-reason totals); single stages: `s3 --shard 7` (repair only).
7. **B (bundle).** `python3 -I -B $B/tools-reviewed-v1/build-cv2-05f-manifest.py --base $B --tools-list-sha256 $TL --control ... --control-sha256 $CS [--flag-decisions F
   --flag-decisions-sha256 S]` writes `$B/bundle-v1/` (six files + `COMPLETED.json`) and `$B/bundle-v1.report.json`; scp both to the Mac and re-hash.
8. **After B.** Fill `BULK_REVIEWED_PINS` (reviewed commit), run the 05f1b CLI (`a09-parse`, `a09-descriptors`, inspection, `a09-dry-run --additions --profile bulk-abo-1`), then
   `sample-cv2-05f.py draw --policy ... --rows ... --bundle-manifest-sha256 ...` and `run-cv2-05f.py render-sample --sample-ids FILE --sample-ids-sha256 S`.

## 8. Review fixes (`CV2-05f1-review.md`, CHANGES REQUIRED)

Re-run after the fixes (`KEYIF_A_TOOLS` set): `python3 -I -B -m unittest discover -p 'test_*.py'` Ran 203 tests OK (121 existing + 82 new in the three 05f test modules);
`node --test test_front_features.mjs` 7 pass; prettier and eslint clean on the three `.mjs`/`.mts` files. Tools-list digest after the fixes:
`e66741c34911dd8baa4e6c147213694a3416e76593712ec29e155dc9bae438fb` (`cv2-05f-tools.sha256` regenerated; the "list is current" test guards it).
The adapter end-to-end test (`AdapterEndToEnd`) still passes against the changed bundle: parse 0, descriptors 0, gate admits exactly the five accepted records.

| finding | fix | test |
|---|---|---|
| 1 HIGH calibration unreachable | `calibrationMinInformative` 4 (policy) used only by `calibrate`; `minInformative` 10 stays for S5. `calibrate` prints the verdict coverage (`categories`, `withVerdict`) | real-shape distribution: 46 categories, 9/9/9/8/8/8/6/6 then 3-4 references (212): S5 value gives 0 consensus categories, calibration value 43, control has eligible models, reference flag rate 3/212 |
| 2 dHash calibration | `calibrate` keeps only sha-distinct images with short edge >= 800 (`eligible_distinct_images`, needs `width`/`height` in the references file), reports `excludedImages`, the pair count and the closest pair | byte-identical and 640x480 images do not abort step C |
| 3 poison item | S3 catches only `container_timeout`/`container_failed`, retries once in a fresh output directory (`containerRetries`), then the item is quarantined `CONTAINER_FAILED` (mapped to `asset_validation_failed`) with a failure file and `item_container_failed` observations; integrity errors stay fatal. S1/S1f/S4 are one container per shard, so a container failure there still stops the shard and re-runs it whole (documented, not isolated per item) | failing item ends quarantined with one retry and the shard completes; a tampered source in S3 still raises |
| 4 lock | `flock` on `$B/drive.lock` for `drive`, `s1`..`s4`, `repair`, `calibrate`, `render-sample` (taken before anything else is read), plus refusal while `docker ps --filter name=cv2-05f-` lists a container | CLI in a second process says `another_instance_running`; a listed container blocks `drive` |
| 5 change notice | policy text now "origin translation (A-04), optimisation (triangle and texture reduction), mobile derivative (A-01) and texture re-encoding; no manual edits; numeric gates only, not reviewed"; repaired sources get an `a01_repair` modification (the retry53 receipt) | notice and modification kinds asserted |
| 6 F19 | primaries AND catalogue images of the shard's live items are re-hashed before and after every stage in `run_stage` | image changed before S1f, source changed during S1f: both stop |
| 7 crash windows | SUMMARY is linked into place atomically; the log line is one `O_APPEND` write; a torn tail is detected (`observations_torn_run_repair`); new `repair` command (below) | the three windows (SUMMARY without observation, observation without STATE, torn line) each repaired, nothing deleted |
| 8 sample inputs | the builder writes `<bundle>.margins.jsonl` (one row per record that reached the screens: category, mount, family, `siblingOfSeeded`, `refCount`, `margins{front,scale,geometry}` as relative distances to the flag threshold / outlier limits / geometry limits); `sample-cv2-05f.py rows` joins it with the frozen anchor and sibling id lists; `draw` reports `shortfalls` for every unmet Part B minimum | shortfall and join tests |
| 9 INPUTS | extra pins `bulk_shards`, `bulk_excluded_families`, `bulk_calibration`, `bulk_control`, `bulk_mount_defaults`, `bulk_reason_codes`, `bulk_tools_list`, `bulk_s4_summary` (one per shard); the worker image is pinned in `control.json` | kinds asserted |
| 10 | a slug missing from the mount table is quarantined `category_not_canonical_leaf` (S2 code `CATEGORY_NOT_IN_MOUNT_TABLE` and S5); a catalogue-image hash mismatch at S5 still aborts the build on purpose (tamper signal) | quarantine test |
| 11 | build report: `perToolCode` (stage:code), `mobileWarnings`, `frontFlagged` only for items with a primary; S4 reports `BOUNDS_DRIFT` / `MOBILE_VALIDATION` / `MOBILE_DERIVATIVE_FAILED` separately and `mobileMissingReason` can be `BOUNDS_DRIFT`; `verify` prints `perToolCode` too | counts asserted |
| 12 | `guard` stops after `maxPauseSeconds` (21,600) with `guard_pause_limit_<load\|disk>`, logs the first pause and then every 600 s. Disk estimate corrected: the real `prepare.mjs` writes `primary.glb` in inspect mode too, so S1 holds a copy of every primary (about 11 GB for 7,299), total about 55 GB against 225 GB free (guard 80 GB) | guard test |
| 13 | policy keys `blockingSecondDrawAt` 3 and `blockingHoldAt` 4; `decide` returns `held_categories`; the spec's 4.7 / 21.6 / 62.3 / 86.1 % are P(hold OR second draw); `two_stage_probabilities` gives the final hold probability 1.2 / 11.4 / 53.2 / 83.2 % at 0.5 / 1 / 2 / 3 % | both series asserted |
| 14 | the build report states that `images_near_duplicate` is a re-encode/resize screen, not a crop detector | note asserted |
| 15 | `check_tools_list` also requires the imported `cv2-05f-contracts.py` / `cv2-05f-screens.py` bytes to equal their pins wherever the runner was started; run every tool as `$B/tools-reviewed-v1/<tool>` | sibling tamper test |
| 16 | nits: tests skip (not error) without `KEYIF_A_TOOLS`; the `symmetricAbsC` mention removed (no separate symmetric band); `outputCapBytes` of the policy must equal the runner cap; `second_draw` builds its exclusion set once; `discover`'s unused `base_dir` kept for the CLI signature | cap mismatch test |

Open-question answers implemented: Q1 no new vocabulary entries, `perToolCode` counts added (build report and `verify`); Q3 `pilot-report` (read only: seconds per item per stage from
`observations.jsonl`, S1 to S4 pass-through of the non-risky live items, container-failure rate, OOM suspects = failure messages mentioning 137/Killed, projected wall time for 7,299 items
against the 3-day bound, `go` flag); Q4 `references` (read only: seeded ABO models, `abo-mapped` category, final-v1 primary, sha-distinct short-edge-eligible images with sizes, writes
`control-v1/references-v1.jsonl` exclusively).

New commands and the runbook additions:

- `run-cv2-05f.py references --base $B --tools-list-sha256 $TL --abo-root ~/seed-abo --catalog-root ~/catalog-assets --mapped ... --families ... --selection ...` (with their `--*-sha256`) before step C.
- `run-cv2-05f.py pilot-report --base $B --tools-list-sha256 $TL --control ... --control-sha256 $CS [--risky-ids FILE]` after the pilot `drive`.
- `run-cv2-05f.py repair --base $B --tools-list-sha256 $TL --control ... --control-sha256 $CS`: use it only when `drive` stops with `stage_complete_not_in_state_run_repair` or
  `observations_torn_run_repair` (power loss, disk full, SIGKILL). It moves a torn last log line to `observations.jsonl.torn-N`, adopts a complete SUMMARY that STATE does not list after
  re-checking its identity, appends the missing `stage_done` observation (`adopted: true`), never deletes, and prints what it did. Then re-run `drive`.
- Sample inputs (05f2d): `sample-cv2-05f.py rows --policy P --margins <bundle>.margins.jsonl --anchors anchors.txt --sibling-ids siblings.txt --out-dir D` (the id files hold one `abo-<id>` per line from
  `selection-r4-families.json`) writes `D/rows.jsonl` and `D/siblings.jsonl`; the flagged ids for `draw --flagged` are `frontFlagged` of `<bundle>.report.json`.

Still not covered locally, unchanged: real Docker (about 250 bind mounts in one S4 container, container start time: measure at the pilot), peak RSS (not recoverable after `--rm`; the pilot report uses
OOM suspects), real `sharp` resolution from the worker module, and the 05f2d anchor lists, which only exist after run 1.

### V1/V2 (second review pass)

- **V1 systemic container failure.** `run_c` now keeps the exit code of a failed container (`container_failed ... exit=N`). In S3 a failure that looks like the platform is fatal at once, with no retry and no
  quarantine: message with `docker:`, `Cannot connect`, `Error response from daemon`, `No such image` / `Unable to find image`, `No space left`, or exit 125, 126, 127 (`container_infrastructure_fault`).
  Timeouts and other exit codes (for example 137) stay item outcomes. If more than `max(5, ceil(2% of the shard))` items of one shard end `CONTAINER_FAILED`, the shard stops with
  `container_failures_systemic N>L` before any SUMMARY is written (nothing chained; the next `drive` archives the partial directory and re-runs it). New tests: every S3 container fails (shard stops, nothing
  chained, a healthy rerun completes), exactly 5 poison items complete and 6 stop, and the 125 / 126 / 127 / `docker:` / `Cannot connect` / missing image / disk-full cases each stop after one attempt without
  an `item_container_failed` event or SUMMARY.
- **V2 spec text.** `CV2-05f-bulk-abo-pipeline.md` section 5 and the F4 table row now say: second draw at 3, hold at >= 4 or combined >= 5 of 260; 4.7 / 21.6 / 62.3 / 86.1 % is the chance of a second draw or a hold,
  1.2 / 11.4 / 53.2 / 83.2 % the final hold probability.
- Re-run: Python 206 tests OK (121 existing + 85 in the three 05f modules), node 7 pass, prettier/eslint clean. Tools-list digest `e66741c34911dd8baa4e6c147213694a3416e76593712ec29e155dc9bae438fb`.
